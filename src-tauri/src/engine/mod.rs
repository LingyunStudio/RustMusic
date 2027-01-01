//! 音频引擎：播放核心（共享模式播放链、seek 重建、音量/倍速、状态事件与 SMTC 同步）。
//! 输出设备管理见 output.rs，WASAPI 独占会话见 exclusive.rs，在线缓存/边下边播见 cache.rs。
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::{Mutex, RwLock};
use rodio::{Decoder, Player, Source};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::eq::{EqShared, EqSource};
use crate::fx::{self, FxShared};
use crate::smtc::SmtcMsg;
use crate::wasapi_out;

mod cache;
mod exclusive;
mod output;

pub(crate) use output::default_device_display_name;
use output::OutputHost;

/// RAII 忙碌计数守卫：用原子引用计数替代布尔标志，避免嵌套/并发重建互相覆盖
pub(super) struct BusyGuard<'a>(&'a AtomicU32);

impl<'a> BusyGuard<'a> {
    pub(super) fn new(counter: &'a AtomicU32) -> Self {
        counter.fetch_add(1, Ordering::AcqRel);
        Self(counter)
    }
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TrackInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preload_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<u64>,
    pub id: Option<i64>,
    /// "track"（本地曲目）| "url"（自定义在线音源）| "netease"（网易云在线曲库）
    pub kind: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: String,
    pub duration_ms: u64,
    #[serde(default)]
    pub nid: Option<i64>,
    #[serde(default)]
    pub qid: Option<String>,
    /// 酷狗曲目 hash（酷狗在线曲库）
    #[serde(default)]
    pub kgid: Option<String>,
    /// 播放音质描述（如 "320kbps" / "FLAC"），来自取链接响应
    #[serde(default)]
    pub quality: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayState {
    #[serde(flatten)]
    pub info: TrackInfo,
    pub playing: bool,
    /// 单调递增的"开播代次"：start() 每次 +1；前端据此区分
    /// "换曲开播"（进度归零）与"暂停/恢复"（保留进度）
    #[serde(default)]
    pub seq: u64,
}

/// 播放状态快照（含进度）：WebView 挂起恢复后前端主动拉取，
/// 作为恢复窗口期事件推送可能丢失时的权威同步手段
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayStateSnapshot {
    #[serde(flatten)]
    pub state: PlayState,
    pub pos: u64,
}

/// 输出设备信息（前端下拉用）
#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OutputDeviceInfo {
    /// cpal 设备名（唯一标识）
    pub name: String,
    /// 是否当前系统默认输出设备
    pub is_default: bool,
}

pub(crate) const SUPERSEDED: &str = "PLAY_SUPERSEDED";

#[derive(Default)]
struct PlayIntent {
    latest: u64,
    active: bool,
    pending: bool,
    streaming: bool,
    waiting: Option<String>,
}

impl PlayIntent {
    fn begin(&mut self, id: u64) -> Result<(), String> {
        if id <= self.latest {
            return Err(SUPERSEDED.into());
        }
        *self = Self {
            latest: id,
            active: true,
            pending: true,
            ..Self::default()
        };
        Ok(())
    }

    fn check(&self, id: u64) -> Result<(), String> {
        if self.active && self.latest == id {
            Ok(())
        } else {
            Err(SUPERSEDED.into())
        }
    }

    fn cancel(&mut self) {
        *self = Self {
            latest: self.latest,
            ..Self::default()
        };
    }

    fn claim(&mut self, key: &str) -> Option<u64> {
        if self.waiting.as_deref() != Some(key) {
            return None;
        }
        self.waiting = None;
        Some(self.latest)
    }
}

struct PrefetchedSource<S> {
    first: Option<f32>,
    inner: S,
}

impl<S: Iterator<Item = f32>> Iterator for PrefetchedSource<S> {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        self.first.take().or_else(|| self.inner.next())
    }
}

impl<S: Source<Item = f32>> Source for PrefetchedSource<S> {
    fn try_seek(&mut self, pos: Duration) -> Result<(), rodio::source::SeekError> {
        self.inner.try_seek(pos)?;
        self.first = None;
        Ok(())
    }

    fn current_span_len(&self) -> Option<usize> {
        self.inner
            .current_span_len()
            .map(|n| n + usize::from(self.first.is_some()))
    }

    fn channels(&self) -> rodio::ChannelCount {
        self.inner.channels()
    }

    fn sample_rate(&self) -> rodio::SampleRate {
        self.inner.sample_rate()
    }

    fn total_duration(&self) -> Option<Duration> {
        self.inner.total_duration()
    }
}

#[derive(Default)]
struct PreloadPlan {
    revision: u64,
    seq: u64,
    track: Option<TrackInfo>,
    prepared: Option<(std::time::SystemTime, u64, Box<dyn Source + Send>)>,
}

pub struct Engine {
    /// 独占持有 `MixerDeviceSink` 的宿主线程（切设备/重建时干净 Drop 旧流，零泄漏）
    out: OutputHost,
    /// 串行化状态切换类操作（切歌 / seek 重建 / 切设备 / 独占切换），杜绝并发写坏 sink
    pub(super) transition_mu: Mutex<()>,
    sink: RwLock<Player>,
    /// 边下边播：当前由流式下载供数的曲目（.part 路径 → 共享下载状态）。
    /// seek/设备切换/重建播放链时据此走阻塞式流读取器而不是直接开文件
    active_streaming: RwLock<Option<(String, Arc<crate::streaming::StreamingDownload>)>>,
    app: AppHandle,
    pub eq: Arc<EqShared>,
    pub pos_ms: Arc<AtomicU64>,
    /// 估算的输出链路缓冲延迟（ms）；由 output / wasapi_out 在构建或切换输出流时更新
    pub(super) output_latency_ms: Arc<AtomicU64>,
    pub dur_ms: Arc<AtomicU64>,
    pub user_paused: Arc<AtomicBool>,
    pub stopped: Arc<AtomicBool>,
    /// FLAC/独占 seek 或设备切换重建播放链期间引用计数 > 0，避免 monitor 误判"播完"
    pub rebuilding: Arc<AtomicU32>,
    /// start() 换曲瞬间（clear 与 append 之间）引用计数 > 0，避免 monitor 误判"播完"
    pub switching: Arc<AtomicU32>,
    pub current: Arc<RwLock<Option<TrackInfo>>>,
    /// 自然播完后直接续播的预载下一曲（仅本库曲目可预载；前端规划，
    /// monitor 在播完判定时取出起播，无需唤醒前端做切歌决策）
    preload: Mutex<PreloadPlan>,
    volume: Arc<AtomicU32>,
    speed: Arc<AtomicU32>,
    /// 传给 rodio Player / WASAPI 线性重采样器的采样率倍速：
    /// 开启 WSOLA 保持原调时恒为 1.0（变速由 EqSource 完成）；关闭时等于 speed。
    pub(super) varispeed: Arc<AtomicU32>,
    play_seq: AtomicU64,
    seek_generation: AtomicU64,
    intent: Mutex<PlayIntent>,
    /// 正在后台下载的缓存键 → 共享流状态，防止并发写坏 .part，且切回正在缓存中的曲目时可立即流式接管
    downloading: RwLock<HashMap<String, Arc<crate::streaming::StreamingDownload>>>,
    downloads_dir: RwLock<PathBuf>,
    cache_index: Mutex<Option<cache::AudioIndex>>,
    /// 缓存上限（字节），0 = 不限制；下载完成后超限即 LRU 清理
    cache_limit: AtomicU64,
    smtc: Sender<SmtcMsg>,
    /// 用户指定的输出设备名（None = 跟随系统默认，设备热插拔时自动切换）
    device_pref: RwLock<Option<String>>,
    /// WASAPI 独占模式开关（设置项；切换后下一首生效）
    exclusive_enabled: AtomicBool,
    /// 皮肤律动采样分接（分析线程见 fx.rs；EqSource 分接、前端开关）
    pub fx: Arc<FxShared>,
    /// 独占会话建立后置位：共享模式的输出流会被系统标记失效，
    /// 回退/切回共享模式播放前需重建输出流
    shared_broken: AtomicBool,
    /// 活跃的独占播放会话（共享模式播放时为 None）
    excl: RwLock<Option<wasapi_out::ExclusiveCtl>>,
}

impl Engine {
    pub fn new(
        app: AppHandle,
        app_data: &Path,
        volume: f32,
        speed: f32,
        eq: Arc<EqShared>,
        cache_limit: u64,
        smtc: Sender<SmtcMsg>,
        preferred_device: Option<String>,
    ) -> Result<Self, String> {
        // 直接按已保存的设备偏好初始化输出流，由专属 OutputHost 线程托管，零泄漏
        let out = OutputHost::spawn();
        let opened = preferred_device.as_deref()
            .and_then(|name| {
                out.open(Some(name), false)
                    .inspect_err(|e| eprintln!("[engine] cannot restore output device: {e}"))
                    .ok()
                    .map(|(s, lat)| (s, lat, Some(name.to_owned())))
            })
            .or_else(|| {
                out.open(None, false)
                    .inspect_err(|e| eprintln!("[engine] waiting for audio output: {e}"))
                    .ok()
                    .map(|(s, lat)| (s, lat, None))
            });
        let no_output = opened.is_none();
        // Disconnected placeholder only. start() always requests a real player from OutputHost.
        let (sink, latency_ms, active_pref) =
            opened.unwrap_or_else(|| (rodio::Player::new().0, 0, None));
        // 皮肤律动：分接器常驻，分析线程在开关打开前空转（每 tick 一次原子读）
        let fx_shared = Arc::new(FxShared::new());
        fx::spawn(app.clone(), fx_shared.clone());
        eq.set_speed(speed);
        let init_varispeed = if eq.is_pitch_preserve() {
            1.0f32
        } else {
            speed
        };
        let downloads_dir = app_data.join("downloads");
        let _ = std::fs::create_dir_all(&downloads_dir);
        // 只回收本版本自行创建的孤立 .part，不碰旧版目录中的文件。
        let cleanup_dir = downloads_dir.clone();
        std::thread::spawn(move || {
            let parts = crate::cache_dir::entries(&cleanup_dir, |n| crate::cache_dir::audio_name(n, true));
            for entry in parts {
                if entry.metadata().ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age.as_secs() > 3600)
                {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        });
        Ok(Self {
            out,
            transition_mu: Mutex::new(()),
            sink: RwLock::new(sink),
            active_streaming: RwLock::new(None),
            app,
            eq,
            pos_ms: Arc::new(AtomicU64::new(0)),
            output_latency_ms: Arc::new(AtomicU64::new(latency_ms)),
            dur_ms: Arc::new(AtomicU64::new(0)),
            user_paused: Arc::new(AtomicBool::new(false)),
            stopped: Arc::new(AtomicBool::new(true)),
            rebuilding: Arc::new(AtomicU32::new(0)),
            switching: Arc::new(AtomicU32::new(0)),
            current: Arc::new(RwLock::new(None)),
            preload: Mutex::new(PreloadPlan::default()),
            volume: Arc::new(AtomicU32::new(volume.to_bits())),
            speed: Arc::new(AtomicU32::new(speed.to_bits())),
            varispeed: Arc::new(AtomicU32::new(init_varispeed.to_bits())),
            play_seq: AtomicU64::new(0),
            seek_generation: AtomicU64::new(0),
            intent: Mutex::new(PlayIntent::default()),
            downloading: RwLock::new(HashMap::new()),
            cache_index: Mutex::new(None),
            downloads_dir: RwLock::new(downloads_dir),
            cache_limit: AtomicU64::new(cache_limit),
            smtc,
            device_pref: RwLock::new(active_pref),
            exclusive_enabled: AtomicBool::new(false),
            fx: fx_shared,
            shared_broken: AtomicBool::new(no_output),
            excl: RwLock::new(None),
        })
    }
    // ---------- 播放 ----------

    pub fn begin_request(&self, id: u64) -> Result<(), String> {
        self.intent.lock().begin(id)?;
        self.seek_generation.fetch_add(1, Ordering::SeqCst);
        if self.transition_mu.is_locked() || self.rebuilding.load(Ordering::Acquire) != 0 {
            self.cancel_stream_readers();
        }
        Ok(())
    }

    pub fn check_request(&self, id: u64) -> Result<(), String> {
        self.intent.lock().check(id)
    }

    pub fn finish_request(&self, id: u64) -> Result<(), String> {
        let mut intent = self.intent.lock();
        intent.check(id)?;
        intent.pending = false;
        intent.waiting = None;
        Ok(())
    }

    pub fn needs_output(&self) -> bool {
        self.shared_broken.load(Ordering::Relaxed) && !self.excl_active()
    }

    pub fn sequence(&self) -> u64 {
        self.play_seq.load(Ordering::Acquire)
    }

    pub fn has_pending_request(&self) -> bool {
        self.intent.lock().pending
    }

    fn cancel_stream_readers(&self) {
        if let Some((_, stream)) = self.active_streaming.read().as_ref() {
            stream.cancel_readers();
        }
    }

    pub fn play_requested(&self, id: u64, mut info: TrackInfo) -> Result<(), String> {
        info.request_id = Some(id);
        let _tx = self.transition_mu.lock();
        self.check_request(id)?;
        let result = self.start_file_locked(info);
        self.finish_request(id)?;
        result
    }

    pub fn play_file(&self, mut info: TrackInfo) -> Result<(), String> {
        info.preload_index = None;
        info.request_id = None;
        let _tx = self.transition_mu.lock();
        self.intent.lock().cancel();
        self.start_file_locked(info)
    }

    // 调用方持有 transition_mu，先校验播放意图再切换流和输出设备。
    fn start_file_locked(&self, info: TrackInfo) -> Result<(), String> {
        self.start_prepared_locked(info, None)
    }

    fn start_prepared_locked(
        &self,
        info: TrackInfo,
        mut prepared: Option<Box<dyn Source + Send>>,
    ) -> Result<(), String> {
        // 本地/完整缓存播放：清除流式下载关联（若有）。
        // 边下边播起播也走本函数——此时流式关联正是这首，保留供读取器使用
        let keep_streaming = self
            .active_streaming
            .read()
            .as_ref()
            .is_some_and(|(p, s)| *p == info.path && !s.dest.exists());
        if !keep_streaming {
            if let Some((_, old)) = self.active_streaming.write().take() {
                old.cancel_readers();
            }
        }
        // B 站无论缓存是否完整都实时均衡，避免叠加标签增益。
        let rg_db = if keep_streaming || info.kind == "bilibili" {
            0.0
        } else {
            crate::library::probe_replay_gain(Path::new(&info.path))
        };
        self.eq.set_track_replay_gain(rg_db);
        if self.exclusive_enabled.load(Ordering::Relaxed) {
            match self.start_exclusive(&info, 0, prepared.take()) {
                Ok(()) => return Ok(()),
                Err(e) => {
                    eprintln!("[engine] WASAPI 独占模式不可用，本次回退共享模式: {e}");
                    // 前端 toast 提示用户独占未生效（音量混音器仍在工作）
                    let _ = self.app.emit(
                        "player://exclusive-fallback",
                        serde_json::json!({ "reason": e }),
                    );
                }
            }
        }
        self.ensure_shared_output();
        let src = match prepared {
            Some(src) => src,
            None => self.open_current_source(&info.path, 0)?.0,
        };
        self.start(src, info)
    }
    /// 按当前曲目打开采样源：若该曲目正由流式下载供数（边下边播），
    /// 走阻塞式流读取器（读到下载前沿等待新数据），否则直接打开本地文件。
    fn open_current_source(
        &self,
        path: &str,
        skip_ms: u64,
    ) -> Result<(Box<dyn Source + Send>, u64), String> {
        let streaming = self.active_streaming.read().clone();
        if let Some((spath, shared)) = streaming {
            if spath == path {
                return Self::open_stream_source(shared, skip_ms);
            }
        }
        open_playable_source(path, skip_ms)
    }

    fn open_stream_source(
        shared: Arc<crate::streaming::StreamingDownload>,
        skip_ms: u64,
    ) -> Result<(Box<dyn Source + Send>, u64), String> {
        if shared.is_mp4() {
            return crate::symdec::SymphoniaSource::open_streaming(shared, skip_ms).map(|s| {
                let actual = s.start_ms();
                (Box::new(s) as Box<dyn Source + Send>, actual)
            });
        }
        // 非 MP4 容器的流式文件（mp3/flac 等）走 rodio，同样喂流读取器
        let (ready, total, done, _) = shared.snapshot();
        let mut builder = Decoder::builder().with_seekable(done);
        if total > 0 {
            builder = builder.with_byte_len(total);
        }
        let file = (if done {
            crate::streaming::StreamingFile::open(shared)
        } else {
            crate::streaming::StreamingFile::open_unseekable(shared)
        })
        .map_err(|e| {
            crate::i18n::pick(
                format!("打开下载缓存失败: {e}"),
                format!("Failed to open download cache: {e}"),
            )
        })?;
        let mut decoder = builder.with_data(file).build().map_err(|e| {
            crate::i18n::pick(
                format!("无法解码该音频文件: {e}"),
                format!("Unable to decode audio file: {e}"),
            )
        })?;
        if skip_ms > 0 {
            // 缓存已完整落盘时直接走 Symphonia O(1) 帧索引跳转，免去全量软解码丢弃
            if (done || (total > 0 && ready >= total))
                && decoder.try_seek(Duration::from_millis(skip_ms)).is_ok()
            {
                return Ok((Box::new(decoder), skip_ms));
            }
            let mut skipped = decoder.skip_duration(Duration::from_millis(skip_ms));
            let Some(first) = skipped.next() else {
                return Err(crate::i18n::pick("没有有效音频帧", "No valid audio frames").into());
            };
            return Ok((
                Box::new(PrefetchedSource {
                    first: Some(first),
                    inner: skipped,
                }),
                skip_ms,
            ));
        }
        Ok((Box::new(decoder), skip_ms))
    }

    fn wrap_source<S: Source>(&self, src: S, info: &TrackInfo, ms: u64) -> EqSource<S> {
        EqSource::with_base(
            src,
            self.eq.clone(),
            self.pos_ms.clone(),
            ms as f64,
            info.kind == "bilibili",
        )
        .with_fx(self.fx.clone())
    }

    fn start<S>(&self, src: S, info: TrackInfo) -> Result<(), String>
    where
        S: Source<Item = f32> + Send + 'static,
    {
        let wrapped = self.wrap_source(src, &info, 0);
        let diag_dur = wrapped.total_duration();
        // 仅调试构建打印诊断，release 下这两个值没有任何读者
        #[cfg(debug_assertions)]
        let (diag_sr, diag_ch) = (wrapped.sample_rate(), wrapped.channels());
        // 边下边播起播时元数据可能未带时长：用解码器上报的总时长兜底
        let dur_ms = if info.duration_ms > 0 {
            info.duration_ms
        } else {
            diag_dur.map(|d| d.as_millis() as u64).unwrap_or(0)
        };
        self.dur_ms.store(dur_ms, Ordering::Relaxed);
        // 换曲瞬间重新连接 Player 到 mixer，彻底隔离不同曲目/音质（如全景声 44.1k/48k 下混切到超清/母带 96k/192k）
        // 的采样率与声道上下文，避免 rodio 重采样器锁死在旧采样率；
        // 先 pause 并预置音量/倍速再 append & swap，避免新歌以 100% 音量/1.0x 与旧歌瞬间重叠
        let _sw = BusyGuard::new(&self.switching);
        let new_sink = self.out.new_player()?;
        new_sink.pause();
        new_sink.set_volume(f32::from_bits(self.volume.load(Ordering::Relaxed)));
        new_sink.set_speed(self.effective_varispeed());
        new_sink.append(wrapped);
        {
            let mut sink = self.sink.write();
            sink.stop();
            *sink = new_sink;
        }
        // 旧 sink 已停后再清零 pos_ms，避免旧 EqSource 最后一帧把 pos_ms 写回旧位置
        self.pos_ms.store(0, Ordering::Relaxed);
        self.user_paused.store(false, Ordering::Relaxed);
        self.stopped.store(false, Ordering::Relaxed);
        *self.current.write() = Some(info.clone());
        self.sink.read().play();
        drop(_sw);
        #[cfg(debug_assertions)]
        eprintln!(
            "[engine] started: kind={} path={} total_duration={:?} sr={} ch={}",
            info.kind, info.path, diag_dur, diag_sr, diag_ch,
        );
        self.notify_smtc();
        let seq = self.advance_sequence();
        let _ = self.app.emit(
            "player://state",
            PlayState {
                playing: true,
                info,
                seq,
            },
        );
        Ok(())
    }

    // 预载解析可能乱序返回，且同一首歌能在队列中出现多次。
    fn advance_sequence(&self) -> u64 {
        let mut plan = self.preload.lock();
        plan.track = None;
        plan.prepared = None;
        self.play_seq.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn register_monitor(&self) {
        let _ = self.eq.monitor.set(std::thread::current());
    }

    pub fn set_preload(self: &Arc<Self>, revision: u64, seq: u64, track: Option<TrackInfo>) {
        let path = track.as_ref().map(|t| t.path.clone());
        {
            let mut plan = self.preload.lock();
            if revision <= plan.revision || seq != self.sequence() {
                return;
            }
            *plan = PreloadPlan {
                revision,
                seq,
                track,
                prepared: None,
            };
        }
        let Some(path) = path else {
            return;
        };
        // Probe and decode off the UI, monitor and mixer threads. Keep the normal
        // open-at-play path for slow drives, missing files and superseded plans.
        let engine = Arc::clone(self);
        tauri::async_runtime::spawn_blocking(move || {
            if engine.preload.lock().revision != revision {
                return;
            }
            let Ok(meta) = std::fs::metadata(&path) else {
                return;
            };
            let Ok(modified) = meta.modified() else {
                return;
            };
            let Ok((mut src, _)) = open_playable_source(&path, 0) else {
                return;
            };
            let Some(first) = src.next() else {
                return;
            };
            let mut plan = engine.preload.lock();
            if plan.revision == revision && plan.track.is_some() && seq == engine.sequence() {
                plan.prepared = Some((
                    modified,
                    meta.len(),
                    Box::new(PrefetchedSource {
                        first: Some(first),
                        inner: src,
                    }),
                ));
            }
        });
    }

    pub fn take_preload(&self) -> Option<(u64, TrackInfo)> {
        let mut plan = self.preload.lock();
        let track = plan.track.take()?;
        (plan.seq == self.play_seq.load(Ordering::Acquire)).then_some((plan.revision, track))
    }

    pub fn play_preloaded(&self, revision: u64, info: TrackInfo) -> Result<(), String> {
        let _tx = self.transition_mu.lock();
        let prepared = {
            let mut plan = self.preload.lock();
            let mut intent = self.intent.lock();
            if intent.pending
                || self.stopped.load(Ordering::Relaxed)
                || plan.seq != self.play_seq.load(Ordering::Relaxed)
            {
                return Err(SUPERSEDED.into());
            }
            if plan.revision != revision {
                return Err("preload changed".into());
            }
            intent.cancel();
            plan.prepared.take()
        };
        let source = prepared.and_then(|(mtime, size, source)| {
            let m = std::fs::metadata(&info.path).ok()?;
            (m.len() == size && m.modified().ok()? == mtime).then_some(source)
        });
        self.start_prepared_locked(info, source)
    }

    pub fn pause(&self) {
        if self.excl_active() {
            if let Some(ctl) = self.excl.read().as_ref() {
                ctl.paused.store(true, Ordering::Relaxed);
            }
            self.user_paused.store(true, Ordering::Relaxed);
            self.notify_smtc();
            self.emit_state(false);
            return;
        }
        let sink = self.sink.read();
        if sink.empty() {
            return;
        }
        sink.pause();
        drop(sink);
        self.user_paused.store(true, Ordering::Relaxed);
        self.notify_smtc();
        self.emit_state(false);
    }

    pub fn resume(&self) {
        // 曲目已自然播完（托盘隐藏期间"播完"事件可能丢失）：重启当前曲目，
        // 否则播放按钮会永远无响应（早期 return 既不播放也不发状态）
        if self.excl_active() {
            if let Some(ctl) = self.excl.read().as_ref() {
                ctl.paused.store(false, Ordering::Relaxed);
            }
            self.user_paused.store(false, Ordering::Relaxed);
            self.stopped.store(false, Ordering::Relaxed);
            self.notify_smtc();
            self.emit_state(true);
            return;
        }
        if self.sink.read().empty() {
            let info = self.current.read().clone();
            if let Some(info) = info {
                let _ = self.play_file(info);
            }
            return;
        }
        let sink = self.sink.read();
        sink.play();
        drop(sink);
        self.user_paused.store(false, Ordering::Relaxed);
        self.stopped.store(false, Ordering::Relaxed);
        self.notify_smtc();
        self.emit_state(true);
    }

    pub fn toggle(&self) {
        // sink 已空（停止/自然播完）时"播放"应重启当前曲目而不是走 pause 早退
        if self.excl_active() {
            if self.user_paused.load(Ordering::Relaxed) {
                self.resume();
            } else {
                self.pause();
            }
            return;
        }
        if self.user_paused.load(Ordering::Relaxed) || self.sink.read().empty() {
            self.resume();
        } else {
            self.pause();
        }
    }

    pub fn stop(&self) {
        self.stop_request(None, false);
    }

    pub fn stop_request(&self, request: Option<u64>, pending_only: bool) {
        {
            let mut intent = self.intent.lock();
            if let Some(id) = request {
                if id <= intent.latest {
                    return;
                }
                intent.latest = id;
            }
            if pending_only {
                if intent.pending {
                    intent.cancel();
                }
                return;
            }
            intent.cancel();
        }
        self.seek_generation.fetch_add(1, Ordering::SeqCst);
        {
            let mut plan = self.preload.lock();
            plan.track = None;
            plan.prepared = None;
        }
        // 先置 stopped 并取消流式阻塞读取器，确保即便 play_file 正在等待流式缓冲也能立刻退出
        self.stopped.store(true, Ordering::Relaxed);
        self.user_paused.store(false, Ordering::Relaxed);
        if let Some((_, old)) = self.active_streaming.write().take() {
            old.cancel_readers();
        }
        let _tx = self.transition_mu.lock();
        if request.is_some_and(|id| self.intent.lock().latest > id) {
            return;
        }
        self.stopped.store(true, Ordering::Relaxed);
        self.user_paused.store(false, Ordering::Relaxed);
        self.pos_ms.store(0, Ordering::Relaxed);
        if self.excl_active() {
            if let Some(ctl) = self.excl.read().as_ref() {
                ctl.stop.store(true, Ordering::Release);
                ctl.active.store(false, Ordering::Relaxed);
            }
            self.notify_smtc();
            self.emit_state(false);
            return;
        }
        let sink = self.sink.read();
        sink.stop();
        drop(sink);
        self.notify_smtc();
        self.emit_state(false);
    }

    pub fn reserve_seek(&self) -> (u64, u64) {
        let generation = self.seek_generation.fetch_add(1, Ordering::SeqCst) + 1;
        (generation, self.play_seq.load(Ordering::Acquire))
    }

    pub fn seek(&self, ms: u64, ticket: (u64, u64)) -> Result<(), String> {
        let valid = || {
            !self.stopped.load(Ordering::Acquire)
                && self.seek_generation.load(Ordering::SeqCst) == ticket.0
                && self.play_seq.load(Ordering::Acquire) == ticket.1
        };
        if !valid() {
            return Ok(());
        }
        let _busy = BusyGuard::new(&self.rebuilding);
        let _tx = self.transition_mu.lock();
        if !valid() {
            return Ok(());
        }
        // 网络定位可能一直等到远端发来目标数据，等待期间不得占用切换锁。
        // 旧读取器被取消后 sink 可能已空，连续定位仍按当前流重建。
        let stream = self.active_streaming.read().clone();
        if let Some((path, stream)) = stream {
            let info = self.current.read().clone().filter(|t| t.path == path);
            if let Some(info) = info {
                let exclusive = self.excl_active() || self.excl.read().is_some();
                stream.cancel_readers();
                drop(_tx);
                let prepared = Self::open_stream_source(stream.clone(), ms);
                let _commit = self.transition_mu.lock();
                if !valid()
                    || !self
                        .active_streaming
                        .read()
                        .as_ref()
                        .is_some_and(|(_, current)| Arc::ptr_eq(current, &stream))
                {
                    return Ok(());
                }
                let (src, actual) = match prepared {
                    Ok(v) => v,
                    Err(e) => {
                        self.stopped.store(true, Ordering::Release);
                        self.notify_smtc();
                        self.emit_state(false);
                        return Err(e);
                    }
                };
                if exclusive && self.exclusive_enabled.load(Ordering::Acquire) {
                    let was_paused = self.user_paused.load(Ordering::Acquire);
                    match self.start_exclusive_inner(&info, actual, was_paused, false, Some(src)) {
                        Ok(()) => return Ok(()),
                        Err(reason) => {
                            let _ = self.app.emit(
                                "player://exclusive-fallback",
                                serde_json::json!({ "reason": reason }),
                            );
                            self.ensure_shared_output();
                            match Self::open_stream_source(stream, actual) {
                                Ok((fallback_src, fallback_pos)) => {
                                    return self.replace_shared_source(
                                        &info,
                                        fallback_src,
                                        fallback_pos,
                                    );
                                }
                                Err(err) => {
                                    self.stopped.store(true, Ordering::Release);
                                    self.notify_smtc();
                                    self.emit_state(false);
                                    return Err(err);
                                }
                            }
                        }
                    }
                }
                if exclusive {
                    self.ensure_shared_output();
                }
                return self.replace_shared_source(&info, src, actual);
            }
        }
        // 独占模式：解码器在会话线程内，seek 走会话重建（同 FLAC 策略）
        if self.excl_active() {
            self.cancel_stream_readers();
            let info = self.current.read().clone().ok_or_else(|| {
                crate::i18n::pick("当前没有正在播放的曲目", "No track currently playing")
            })?;
            let was_paused = self.user_paused.load(Ordering::Relaxed);
            match self.rebuild_exclusive_at(&info, ms, was_paused) {
                Ok(()) => return Ok(()),
                Err(reason) => {
                    let _ = self.app.emit(
                        "player://exclusive-fallback",
                        serde_json::json!({ "reason": reason }),
                    );
                    self.ensure_shared_output();
                    if let Err(err) = self.rebuild_at(&info, ms, ticket) {
                        self.stopped.store(true, Ordering::Release);
                        self.notify_smtc();
                        self.emit_state(false);
                        return Err(err);
                    }
                    return Ok(());
                }
            }
        }
        let sink = self.sink.read();
        if sink.empty() {
            return Err(
                crate::i18n::pick("当前没有正在播放的曲目", "No track currently playing").into(),
            );
        }
        // MP4 容器（symdec 源）与边下边播流走重建定位；
        // 本地/完整缓存的 FLAC、MP3、WAV、OGG 等优先走 rodio 0.22 (Symphonia) 原地 O(1) try_seek，
        // 仅当无索引流原地定位失败时自动回退 O(1) 重建路径，彻底消除旧版 skip_duration 线性解码数百 ms 卡顿
        let info_opt = self.current.read().clone();
        if info_opt.as_ref().is_some_and(|i| is_mp4_container(&i.path)) {
            drop(sink);
            if let Some(info) = info_opt {
                return self.rebuild_at(&info, ms, ticket);
            }
            return Ok(());
        }
        // 原地 O(1) 帧索引定位；边界包偶发失败回退 300ms 重试，仍失败则回退重建定位
        match sink.try_seek(Duration::from_millis(ms)) {
            Ok(()) => Ok(()),
            Err(first) => {
                let back = ms.saturating_sub(300);
                match sink.try_seek(Duration::from_millis(back)) {
                    Ok(()) => Ok(()),
                    Err(_) => {
                        drop(sink);
                        if let Some(info) = info_opt {
                            if self.rebuild_at(&info, ms, ticket).is_ok() {
                                return Ok(());
                            }
                        }
                        Err(crate::i18n::pick(
                            format!("定位失败: {first}"),
                            format!("Seek failed: {first}"),
                        ))
                    }
                }
            }
        }
    }

    /// FLAC / MP4 容器（m4a、B 站 DASH 缓存等）专用：重开文件并丢弃到目标时长，重建播放链。
    /// 边下边播中的曲目同样适用（流读取器按包跳转到目标位置，缺失数据阻塞等待）。
    fn rebuild_at(&self, info: &TrackInfo, ms: u64, ticket: (u64, u64)) -> Result<(), String> {
        let (src, ms) = self.open_current_source(&info.path, ms)?;
        if self.stopped.load(Ordering::Acquire)
            || self.seek_generation.load(Ordering::SeqCst) != ticket.0
        {
            return Ok(());
        }
        self.replace_shared_source(info, src, ms)
    }

    fn replace_shared_source(
        &self,
        info: &TrackInfo,
        src: Box<dyn Source + Send>,
        ms: u64,
    ) -> Result<(), String> {
        let src_dur = src
            .total_duration()
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let wrapped = self.wrap_source(src, info, ms);
        let dur = if info.duration_ms > 0 {
            info.duration_ms
        } else if src_dur > 0 {
            src_dur
        } else {
            self.dur_ms.load(Ordering::Relaxed)
        };
        self.dur_ms.store(dur, Ordering::Relaxed);
        let sink = self.sink.read();
        sink.clear();
        if self.stopped.load(Ordering::Acquire) {
            return Ok(());
        }
        self.pos_ms.store(ms, Ordering::Relaxed);
        sink.append(wrapped);
        sink.set_volume(f32::from_bits(self.volume.load(Ordering::Relaxed)));
        sink.set_speed(self.effective_varispeed());
        let was_paused = self.user_paused.load(Ordering::Relaxed);
        if was_paused {
            sink.pause();
        } else {
            sink.play();
        }
        drop(sink);
        Ok(())
    }

    // ---------- 音量 / 速度 / 均衡器 ----------

    pub fn set_volume(&self, v: f32) {
        if !v.is_finite() {
            return;
        }
        let v = v.clamp(0.0, 1.0);
        self.volume.store(v.to_bits(), Ordering::Relaxed);
        self.sink.read().set_volume(v);
    }

    pub fn volume(&self) -> f32 {
        f32::from_bits(self.volume.load(Ordering::Relaxed))
    }

    pub(super) fn effective_varispeed(&self) -> f32 {
        if self.eq.is_pitch_preserve() {
            1.0
        } else {
            self.speed()
        }
    }

    pub fn set_speed(&self, v: f32) {
        if !v.is_finite() {
            return;
        }
        let v = v.clamp(0.5, 2.0);
        self.speed.store(v.to_bits(), Ordering::Relaxed);
        self.eq.set_speed(v);
        let vs = self.effective_varispeed();
        self.varispeed.store(vs.to_bits(), Ordering::Relaxed);
        // 无论共享模式还是 WASAPI 独占模式（动态读取 varispeed 或由 EqSource WSOLA 处理），均即时生效无需打断音频流
        self.sink.read().set_speed(vs);
    }

    pub fn set_pitch_preserve(&self, enabled: bool) {
        self.eq.set_pitch_preserve(enabled);
        let vs = self.effective_varispeed();
        self.varispeed.store(vs.to_bits(), Ordering::Relaxed);
        self.sink.read().set_speed(vs);
    }

    pub fn speed(&self) -> f32 {
        f32::from_bits(self.speed.load(Ordering::Relaxed))
    }

    // ---------- 状态查询 ----------

    /// 扣除输出缓冲延迟后的实际听感播放位置（ms）。
    /// `pos_ms` 在 EqSource（缓冲上游）统计，会领先实际声卡出声约一个缓冲+混音周期；
    /// 用于前端进度/歌词同步与 SMTC 展示（seek/设备重建仍以流位置 `pos_ms` 为准）。
    pub fn played_pos_ms(&self) -> u64 {
        subtract_output_latency(
            self.pos_ms.load(Ordering::Relaxed),
            self.output_latency_ms.load(Ordering::Relaxed),
            self.speed(),
        )
    }

    pub fn is_busy(&self) -> bool {
        self.rebuilding.load(Ordering::Acquire) > 0 || self.switching.load(Ordering::Acquire) > 0
    }

    pub fn is_active(&self) -> bool {
        self.excl_active() || !self.sink.read().empty()
    }

    /// 当前是否处于"正在播放"（供状态事件 / SMTC / 快照统一取用）
    fn now_playing(&self) -> bool {
        !self.user_paused.load(Ordering::Relaxed)
            && (self.excl_active() || !self.sink.read().empty())
    }
    fn emit_state(&self, playing: bool) {
        let cur_info = self.current.read().clone();
        if let Some(info) = cur_info {
            let seq = self.play_seq.load(Ordering::Relaxed);
            let _ = self
                .app
                .emit("player://state", PlayState { playing, info, seq });
        }
    }

    /// WebView 挂起恢复后补发当前播放状态与进度（挂起期间发往前端的事件被丢弃）
    pub fn resync_ui(&self) {
        let playing = self.now_playing();
        self.emit_state(playing);
        // 进度帧只在真实播放中补发：引擎空闲时补发 pos(0,0) 会触发前端
        // pos 事件的“playing 自愈”，托盘往返后按钮凭空变成“播放中”
        if playing {
            let _ = self.app.emit(
                "player://pos",
                serde_json::json!({
                    "pos": self.played_pos_ms(),
                    "dur": self.dur_ms.load(Ordering::Relaxed),
                }),
            );
        }
    }

    /// 播放状态快照（引擎空闲但播过歌时也返回，playing=false）
    pub fn snapshot(&self) -> Option<PlayStateSnapshot> {
        let info = self.current.read().clone()?;
        let playing = self.now_playing();
        Some(PlayStateSnapshot {
            state: PlayState {
                info,
                playing,
                seq: self.play_seq.load(Ordering::Relaxed),
            },
            pos: self.played_pos_ms(),
        })
    }

    fn notify_smtc(&self) {
        let info = self.current.read().clone();
        let playing = self.now_playing();
        let _ = self.smtc.send(SmtcMsg::Update {
            info,
            playing,
            pos_ms: self.played_pos_ms(),
        });
    }

    /// 仅刷新系统媒体浮窗进度（播放中由 monitor 周期调用，不重复设置元数据）
    pub fn notify_smtc_pos(&self) {
        if self.current.read().is_none() {
            return;
        }
        let playing = self.now_playing();
        let _ = self.smtc.send(SmtcMsg::Position {
            playing,
            pos_ms: self.played_pos_ms(),
        });
    }
}

/// 嗅探文件是否为 MP4 容器（mp4/m4a/m4b、B 站 DASH 缓存均属此族）。
/// MP4 族一律走 symphonia 直连源（symdec）：rodio 的包装层对多轨 MP4
/// 会把视频轨帧数混进音轨时基算出错误总时长（0.22.2），且历史版本对
/// MP4 初始化直接 panic；symdec 选轨/时长/seek 均正确。
/// 不按扩展名预筛（缓存键扩展名取自 URL，可能任意）——直接看文件头，
/// MP4 规范要求首 box 即 ftyp（偏移 4..8）。
fn is_mp4_container(path: &str) -> bool {
    let Ok(mut f) = File::open(path) else {
        return false;
    };
    let mut head = [0u8; 8];
    let n = f.read(&mut head).unwrap_or(0);
    n == 8 && head[4..8] == *b"ftyp"
}

pub(crate) fn has_audio_frame(path: &Path) -> bool {
    open_playable_source(&path.to_string_lossy(), 0)
        .is_ok_and(|(mut source, _)| source.next().is_some())
}

fn open_playable_source(
    path: &str,
    skip_ms: u64,
) -> Result<(Box<dyn rodio::Source + Send>, u64), String> {
    if is_mp4_container(path) {
        let src = crate::symdec::SymphoniaSource::open_at(path, skip_ms)?;
        let actual = src.start_ms();
        return Ok((Box::new(src), actual));
    }
    let file = File::open(path).map_err(|e| {
        crate::i18n::pick(
            format!("打开文件失败: {e}"),
            format!("Failed to open file: {e}"),
        )
    })?;
    // 常规格式（FLAC/MP3/WAV/OGG）本地文件皆可寻址，开启 seekable 与 byte_len 供 Symphonia 帧索引跳转
    let mut builder = Decoder::builder().with_seekable(true);
    if let Ok(md) = file.metadata() {
        builder = builder.with_byte_len(md.len());
    }
    let mut decoder = builder
        .with_data(BufReader::new(file))
        .build()
        .map_err(|e| {
            crate::i18n::pick(
                format!("无法解码该音频文件: {e}"),
                format!("Unable to decode audio file: {e}"),
            )
        })?;
    if skip_ms > 0 {
        // 优先走 Symphonia FormatReader::seek（FLAC SEEKTABLE / 二分帧同步、MP3 Xing/VBRI，耗时 ~1ms），
        // 仅在极端畸形无索引流报错时回退 skip_duration 线性解码跳过
        if decoder.try_seek(Duration::from_millis(skip_ms)).is_ok() {
            return Ok((Box::new(decoder), skip_ms));
        }
        return Ok((
            Box::new(decoder.skip_duration(Duration::from_millis(skip_ms))),
            skip_ms,
        ));
    }
    Ok((Box::new(decoder), 0))
}

fn subtract_output_latency(pos_ms: u64, latency_ms: u64, speed: f32) -> u64 {
    let lead = (latency_ms as f64 * f64::from(speed.max(0.5))).round() as u64;
    pos_ms.saturating_sub(lead)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn played_pos_subtracts_scaled_latency() {
        assert_eq!(subtract_output_latency(0, 65, 1.0), 0);
        assert_eq!(subtract_output_latency(40, 65, 1.0), 0);
        assert_eq!(subtract_output_latency(1000, 65, 1.0), 935);
        assert_eq!(subtract_output_latency(1000, 65, 2.0), 870);
        assert_eq!(subtract_output_latency(1000, 65, 0.5), 967);
    }

    #[test]
    fn ogg_vorbis_decodes_frames_and_seeks() {
        use base64::Engine as _;
        const GZ_OGG_B64: &str = "\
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\
twoAAA==";
        let gz = base64::engine::general_purpose::STANDARD
            .decode(GZ_OGG_B64)
            .expect("decode base64");
        let mut ogg_bytes = Vec::new();
        flate2::read::GzDecoder::new(&gz[..])
            .read_to_end(&mut ogg_bytes)
            .expect("gunzip ogg sample");

        let tmp =
            std::env::temp_dir().join(format!("rustmusic_test_vorbis_{}.ogg", std::process::id()));
        std::fs::write(&tmp, &ogg_bytes).expect("write temp ogg");
        let path_str = tmp.to_string_lossy().into_owned();

        assert!(
            has_audio_frame(&tmp),
            "OGG Vorbis should decode audio frames"
        );
        crate::library::write::replace(&tmp, true, true, |copy| {
            assert_eq!(copy.extension(), tmp.extension());
            crate::library::read_from_path(copy).map_err(|e| e.to_string())?;
            Ok(())
        })
        .expect("audio temp file preserves original format");
        let (mut src, start_ms) =
            open_playable_source(&path_str, 20).expect("open_playable_source with seek on OGG");
        assert_eq!(start_ms, 20);
        assert_eq!(src.sample_rate().get(), 8000);
        assert!(
            src.next().is_some(),
            "seeked OGG Vorbis should yield samples"
        );
        let _ = std::fs::remove_file(&tmp);
    }
}

#[cfg(test)]
mod intent_tests {
    use super::PlayIntent;

    #[test]
    fn stale_resolution_and_stop_cannot_claim_playback() {
        let mut intent = PlayIntent::default();
        intent.begin(10).unwrap();
        intent.waiting = Some("a".into());
        intent.streaming = true;
        intent.begin(11).unwrap();
        assert!(!intent.streaming);
        assert!(intent.check(10).is_err());
        assert!(intent.begin(10).is_err());
        assert_eq!(intent.claim("a"), None);
        intent.waiting = Some("b".into());
        intent.cancel();
        assert_eq!(intent.claim("b"), None);
        assert!(intent.check(11).is_err());
        assert!(intent.begin(11).is_err());
    }

    #[test]
    fn download_reused_by_latest_request_starts_once() {
        let mut intent = PlayIntent::default();
        for id in 1..=2 {
            intent.begin(id).unwrap();
            intent.waiting = Some("same".into());
        }
        assert_eq!(intent.claim("same"), Some(2));
        assert_eq!(intent.claim("same"), None);
    }
}
