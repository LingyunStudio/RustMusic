//! 输出设备管理：共享模式输出流构建/重建、设备偏好持久化与热切换、设备枚举。
#![allow(deprecated)] // cpal name() 已废弃但仍作展示名兜底；设备名持久化以全名匹配
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Arc;
use parking_lot::Mutex;

use rodio::cpal::traits::{DeviceTrait, HostTrait};
use rodio::{MixerDeviceSink, Player};

use super::{BusyGuard, Engine, OutputDeviceInfo};
use crate::wasapi_out;

/// WASAPI 渲染端点集合：端点 ID → 完整 FriendlyName（PKEY_Device_FriendlyName，
/// 形如「耳机 (WH-1000XM5 立体声)」）。
/// cpal 0.17 的 name() 优先取 DeviceDesc，蓝牙耳机等设备只会得到「耳机」
/// 这类短词——设备展示与匹配一律以这里的全名为准。
#[cfg(windows)]
fn wasapi_name_map() -> HashMap<String, String> {
    let mut m = HashMap::new();
    let _com = wasapi_out::ComGuard::new();
    let Ok(coll) = wasapi::DeviceEnumerator::new()
        .and_then(|e| e.get_device_collection(wasapi::Direction::Render))
    else {
        return m;
    };
    for dev in coll.into_iter().flatten() {
        if let (Ok(id), Ok(name)) = (dev.get_id(), dev.get_friendlyname()) {
            if !name.is_empty() {
                m.insert(id, name);
            }
        }
    }
    m
}

/// 非 Windows：无 WASAPI 全名可用，统一走 cpal 展示名（ALSA/PulseAudio 名）
#[cfg(not(windows))]
fn wasapi_name_map() -> HashMap<String, String> {
    HashMap::new()
}

/// 单个 cpal 设备的展示名（WASAPI 全名优先，cpal 短名兜底）
fn display_name(dev: &rodio::cpal::Device, names: &HashMap<String, String>) -> String {
    if let Ok(id) = dev.id() {
        if let Some(n) = names.get(&id.1) {
            return n.clone();
        }
    }
    dev.name().unwrap_or_default()
}

/// 设备匹配：先按 WASAPI 全名（大小写不敏感），再按 cpal 短名兜底
/// （兼容旧版本以 DeviceDesc 短名持久化的 output_device 设置）
fn device_matches(dev: &rodio::cpal::Device, names: &HashMap<String, String>, pref: &str) -> bool {
    if display_name(dev, names).eq_ignore_ascii_case(pref) {
        return true;
    }
    dev.name()
        .as_deref()
        .map(|n| n.eq_ignore_ascii_case(pref))
        .unwrap_or(false)
}

/// 系统默认输出设备的展示名（WASAPI 全名优先，cpal 短名兜底）
#[cfg(windows)]
pub(crate) fn default_device_display_name() -> String {
    let _com = wasapi_out::ComGuard::new();
    let full = wasapi::DeviceEnumerator::new()
        .and_then(|e| e.get_default_device(wasapi::Direction::Render))
        .ok()
        .and_then(|d| d.get_friendlyname().ok())
        .filter(|n| !n.is_empty());
    if let Some(n) = full {
        return n;
    }
    rodio::cpal::default_host()
        .default_output_device()
        .and_then(|d| d.name().ok())
        .unwrap_or_default()
}

/// 非 Windows：cpal 默认输出设备名（device_watcher 的轮询比较基准）
#[cfg(not(windows))]
pub(crate) fn default_device_display_name() -> String {
    rodio::cpal::default_host()
        .default_output_device()
        .and_then(|d| d.name().ok())
        .unwrap_or_default()
}

enum OutputCmd {
    Open {
        pref: Option<String>,
        force_reopen: bool,
        reply: Sender<Result<(Player, u64), String>>,
    },
    NewPlayer {
        reply: Sender<Result<Player, String>>,
    },
}

/// 独占持有 `MixerDeviceSink` 的单线程宿主：
/// `MixerDeviceSink` 非 `Send` 不能直接存入 `Engine`，由单一专属线程持有并响应
/// 开流/切设备/新建 `Player` 请求；切换或重建设备时直接替换并 `Drop` 旧流，
/// 彻底消除 `Box::leak` 导致的 cpal 音频线程与内核流句柄泄漏。
pub(super) struct OutputHost {
    tx: Mutex<Sender<OutputCmd>>,
    // 每条流有独立的错误标记，旧设备迟到的回调不会影响刚打开的新设备。
    failed: Arc<Mutex<Arc<AtomicBool>>>,
}

impl OutputHost {
    pub(super) fn spawn() -> Self {
        let (tx, rx) = mpsc::channel::<OutputCmd>();
        let failed = Arc::new(Mutex::new(Arc::new(AtomicBool::new(false))));
        let active_failure = failed.clone();
        let _ = std::thread::Builder::new()
            .name("audio-output-host".into())
            .spawn(move || {
                let mut current_key: Option<String> = None;
                let mut current_sink: Option<MixerDeviceSink> = None;
                while let Ok(cmd) = rx.recv() {
                    match cmd {
                        OutputCmd::Open {
                            pref,
                            force_reopen,
                            reply,
                        } => {
                            let res = open_on_host(
                                pref.as_deref(),
                                force_reopen,
                                &mut current_key,
                                &mut current_sink,
                                &active_failure,
                            );
                            let _ = reply.send(res);
                        }
                        OutputCmd::NewPlayer { reply } => {
                            let res = match current_sink.as_ref() {
                                Some(sink) => Ok(Player::connect_new(sink.mixer())),
                                None => Err(crate::i18n::pick(
                                    "输出设备未就绪",
                                    "Audio output device not ready",
                                )
                                .into()),
                            };
                            let _ = reply.send(res);
                        }
                    }
                }
            });
        Self { tx: Mutex::new(tx), failed }
    }

    pub(super) fn failed(&self) -> bool {
        self.failed.lock().load(Ordering::Acquire)
    }

    pub(super) fn open(
        &self,
        pref: Option<&str>,
        force_reopen: bool,
    ) -> Result<(Player, u64), String> {
        let (reply, rx) = mpsc::channel();
        self.tx
            .lock()
            .send(OutputCmd::Open {
                pref: pref.map(|s| s.to_string()),
                force_reopen,
                reply,
            })
            .map_err(|_| {
                crate::i18n::pick("音频输出宿主线程已退出", "Audio output host thread exited")
                    .to_string()
            })?;
        rx.recv().map_err(|_| {
            crate::i18n::pick("等待音频输出初始化失败", "Audio output host reply failed")
                .to_string()
        })?
    }

    pub(super) fn new_player(&self) -> Result<Player, String> {
        let (reply, rx) = mpsc::channel();
        self.tx
            .lock()
            .send(OutputCmd::NewPlayer { reply })
            .map_err(|_| {
                crate::i18n::pick("音频输出宿主线程已退出", "Audio output host thread exited")
                    .to_string()
            })?;
        rx.recv().map_err(|_| {
            crate::i18n::pick("创建播放器实例失败", "Failed to create audio player").to_string()
        })?
    }
}

fn open_on_host(
    pref: Option<&str>,
    force_reopen: bool,
    current_key: &mut Option<String>,
    current_sink: &mut Option<MixerDeviceSink>,
    active_failure: &Mutex<Arc<AtomicBool>>,
) -> Result<(Player, u64), String> {
    let host = rodio::cpal::default_host();
    let names = wasapi_name_map();
    let device = match pref {
        Some(name) => host
            .output_devices()
            .map_err(|e| {
                crate::i18n::pick(
                    format!("枚举输出设备失败: {e}"),
                    format!("Failed to enumerate output devices: {e}"),
                )
            })?
            .find(|d| device_matches(d, &names, name))
            .ok_or_else(|| {
                crate::i18n::pick(
                    format!("输出设备「{name}」不存在"),
                    format!("Output device \"{name}\" not found"),
                )
            })?,
        None => host.default_output_device().ok_or_else(|| {
            crate::i18n::pick("没有可用的音频输出设备", "No audio output device available")
        })?,
    };
    let device_key = device
        .id()
        .ok()
        .map(|i| i.1)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| display_name(&device, &names));
    if !force_reopen && current_key.as_deref() == Some(device_key.as_str())
        && !active_failure.lock().load(Ordering::Acquire)
    {
        if let Some(sink) = current_sink.as_ref() {
            let player = Player::connect_new(sink.mixer());
            player.pause();
            return Ok((player, Engine::shared_output_latency_ms(sink)));
        }
    }
    let failed = Arc::new(AtomicBool::new(false));
    let signal = failed.clone();
    let new_sink = rodio::DeviceSinkBuilder::from_device(device)
        .and_then(|b| b.with_error_callback(move |_| {
            // 实时线程只发信号，由设备监听线程负责重建及续播。
            signal.store(true, Ordering::Release);
        }).open_stream())
        .map_err(|e| {
            crate::i18n::pick(
                format!("打开输出设备失败: {e}"),
                format!("Failed to open output device: {e}"),
            )
        })?;
    let latency = Engine::shared_output_latency_ms(&new_sink);
    let player = Player::connect_new(new_sink.mixer());
    player.pause();
    // 替换并立即 Drop 旧 MixerDeviceSink，干净回收旧设备的 cpal 音频线程与缓冲区
    *current_sink = Some(new_sink);
    *active_failure.lock() = failed;
    *current_key = Some(device_key);
    Ok((player, latency))
}

impl Engine {
    /// 估算共享模式输出链路的总缓冲延迟（ms）：
    /// rodio/cpal 输出环缓冲（44.1/48kHz 下固定约 43~46ms）+ 系统混音器/驱动流水线开销。
    pub(super) fn shared_output_latency_ms(handle: &MixerDeviceSink) -> u64 {
        let cfg = handle.config();
        let rate = u64::from(cfg.sample_rate().get()).max(1);
        let buf_ms = match cfg.buffer_size() {
            rodio::cpal::BufferSize::Fixed(frames) => (u64::from(*frames) * 1000) / rate,
            rodio::cpal::BufferSize::Default => 50,
        };
        #[cfg(windows)]
        let engine_overhead_ms = 20;
        #[cfg(not(windows))]
        let engine_overhead_ms = 15;
        buf_ms + engine_overhead_ms
    }

    /// 重建共享模式输出流与 Sink（独占会话跑过之后共享流已失效时调用），返回是否重建成功
    pub(super) fn rebuild_shared_output(&self) -> bool {
        let pref = self.device_pref.read().clone();
        match self.out.open(pref.as_deref(), true) {
            Ok((sink, latency_ms)) => {
                let mut old = self.sink.write();
                old.stop();
                *old = sink;
                self.output_latency_ms.store(latency_ms, Ordering::Relaxed);
                eprintln!("[engine] 共享输出流已重建");
                true
            }
            Err(e) => {
                eprintln!("[engine] 重建共享输出流失败: {e}");
                false
            }
        }
    }

    /// 当前使用的输出设备名
    pub fn current_device_name(&self) -> String {
        // cpal 无"stream 绑定的设备"查询；按偏好返回，无偏好时取系统默认
        if let Some(name) = self.device_pref.read().as_deref() {
            return name.to_string();
        }
        default_device_display_name()
    }

    pub fn device_preference(&self) -> Option<String> {
        self.device_pref.read().clone()
    }

    pub fn set_device_preference(&self, name: Option<&str>) {
        *self.device_pref.write() = name.map(|s| s.to_string());
    }

    /// 切换输出设备：重建输出流与 Sink，当前曲目从进度处无缝续播
    pub fn switch_output_device(self: &Arc<Self>, name: Option<&str>) -> Result<(), String> {
        let _tx = self.transition_mu.lock();
        self.switch_output_locked(name)
    }

    /// 在无错误回调的驱动上，以同一播放序号的解码进度作为兜底。
    /// 排除网络缓冲、独占会话、暂停和手动停止，防止误重建。
    pub(crate) fn shared_progress(&self) -> Option<(u64, u64)> {
        if self.is_busy() || self.has_pending_request() || self.excl_active()
            || self.stopped.load(Ordering::Acquire) || self.user_paused.load(Ordering::Acquire)
            || self.sink.read().empty()
            || self.active_streaming.read().as_ref().is_some_and(|(_, stream)| !stream.snapshot().2)
        {
            return None;
        }
        Some((self.play_seq.load(Ordering::Acquire), self.pos_ms.load(Ordering::Acquire)))
    }

    pub(crate) fn recover_shared_output(&self, stalled: Option<(u64, u64)>) -> Result<(), String> {
        if !self.out.failed() && stalled.is_none() { return Ok(()); }
        let Some(_tx) = self.transition_mu.try_lock() else { return Ok(()) };
        if self.excl_active() || self.is_busy() || self.has_pending_request() {
            return Ok(());
        }
        // 采样后可能已经换曲、拖动或恢复播放。
        if !self.out.failed() && (stalled.is_none() || stalled != self.shared_progress()) {
            return Ok(());
        }
        let pref = self.device_preference();
        self.switch_output_locked(pref.as_deref())?;
        self.notify_smtc();
        self.emit_state(self.now_playing());
        Ok(())
    }

    pub(super) fn switch_output_locked(&self, name: Option<&str>) -> Result<(), String> {
        let _busy = BusyGuard::new(&self.rebuilding);
        // 独占模式：按新设备重建独占会话
        let switching_exclusive = self.excl_active();
        if switching_exclusive {
            self.cancel_stream_readers();
            let info = self.current.read().clone().ok_or_else(|| {
                crate::i18n::pick("当前没有正在播放的曲目", "No track currently playing")
            })?;
            let previous = self.device_preference();
            self.set_device_preference(name);
            let pos = self.pos_ms.load(Ordering::Relaxed);
            let was_paused = self.user_paused.load(Ordering::Relaxed);
            match self.rebuild_exclusive_at(&info, pos, was_paused) {
                Ok(()) => return Ok(()),
                Err(reason) => {
                    use tauri::Emitter;
                    self.set_device_preference(previous.as_deref());
                    let _ = self.app.emit(
                        "player://exclusive-fallback",
                        serde_json::json!({ "reason": reason }),
                    );
                }
            }
        }
        let info = self.current.read().clone();
        let pos = self.pos_ms.load(Ordering::Relaxed);
        let was_stopped = self.stopped.load(Ordering::Relaxed);
        let was_empty = !switching_exclusive && self.sink.read().empty();
        let volume = f32::from_bits(self.volume.load(Ordering::Relaxed));
        let varispeed = self.effective_varispeed();

        let (sink, latency_ms) = self.out.open(name, true).inspect_err(|_| {
            if switching_exclusive {
                self.stopped.store(true, Ordering::Release);
                self.notify_smtc();
                self.emit_state(false);
            }
        })?;
        {
            let mut old_sink = self.sink.write();
            old_sink.stop();
            *old_sink = sink;
        }
        self.shared_broken.store(false, Ordering::Relaxed);
        self.output_latency_ms.store(latency_ms, Ordering::Relaxed);
        self.set_device_preference(name);

        // 已停止或自然播完（sink 为空）时只换输出流，不自发重新起播
        if let Some(info) = info {
            if !was_stopped && !was_empty && !info.path.is_empty() {
                match self.open_current_source(&info.path, pos) {
                    Ok((src, pos)) => {
                        let wrapped = self.wrap_source(src, &info, pos);
                        let sink = self.sink.read();
                        // 新建的 Player 本身为空。重开设备期间用户可能已暂停或停止。
                        if self.stopped.load(Ordering::Acquire) { return Ok(()); }
                        self.pos_ms.store(pos, Ordering::Relaxed);
                        sink.append(wrapped);
                        sink.set_volume(volume);
                        sink.set_speed(varispeed);
                        if self.user_paused.load(Ordering::Acquire) {
                            sink.pause();
                        } else {
                            sink.play();
                        }
                    }
                    Err(e) => {
                        self.stopped.store(true, Ordering::Release);
                        self.notify_smtc();
                        self.emit_state(false);
                        return Err(e);
                    }
                }
            }
        }
        Ok(())
    }
    /// 走共享路径前收尾：若独占会话还在播放（上一首独占中 / 独占开关刚关），
    /// 必须先终止并等设备交还系统混音器——否则旧会话继续出声、
    /// 新共享流被独占压制无声（表现为"旧歌不停、新歌无声"）
    pub(super) fn ensure_shared_output(&self) {
        let prev_excl = self.excl.read().clone();
        if let Some(ctl) = prev_excl {
            let released = wasapi_out::wait_session_exit(&ctl, 2500);
            if !released {
                eprintln!("[engine] 切共享前独占会话未退出，设备可能仍被占用");
            }
            *self.excl.write() = None;
            self.shared_broken.store(true, Ordering::Relaxed);
        }
        if (self.shared_broken.load(Ordering::Relaxed) || self.out.failed()) && self.rebuild_shared_output() {
            self.shared_broken.store(false, Ordering::Relaxed);
        }
    }
    // ---------- 输出设备 ----------

    /// 枚举输出设备（含"当前默认"标记）。名称取 WASAPI 完整 FriendlyName
    /// （设备名只显示「耳机」这类短词时用户无法区分设备，全名带适配器信息）
    pub fn list_output_devices(&self) -> Vec<OutputDeviceInfo> {
        let host = rodio::cpal::default_host();
        let names = wasapi_name_map();
        let default_id = host
            .default_output_device()
            .and_then(|d| d.id().ok())
            .map(|i| i.1);
        let mut out = Vec::new();
        if let Ok(devices) = host.output_devices() {
            for d in devices {
                let name = display_name(&d, &names);
                if name.is_empty() {
                    continue;
                }
                let is_default = match (&default_id, d.id().ok()) {
                    (Some(a), Some(b)) => *a == b.1,
                    _ => false,
                };
                out.push(OutputDeviceInfo { is_default, name });
            }
        }
        out
    }

    /// 固定设备是否仍存在（device_watcher 用）。匹配规则与 build_output
    /// 一致：WASAPI 全名优先 + cpal 短名兜底——旧版本以短名（如「耳机」）
    /// 持久化的偏好不能被误判“已不存在”而清掉跟随系统
    pub fn is_known_device(&self, pref: &str) -> bool {
        let host = rodio::cpal::default_host();
        let names = wasapi_name_map();
        let Ok(devices) = host.output_devices() else {
            return false;
        };
        devices
            .into_iter()
            .any(|d| device_matches(&d, &names, pref))
    }
}
