//! WASAPI 独占模式输出（可选功能，仅 Windows）
//!
//! 绕过 Windows 系统混音器直接与声卡通信：采样率按源文件直通、不经系统
//! 重采样，独占期间其它应用无法出声。格式协商由本模块完成，任何失败都
//! 返回 Err，由引擎回退到常规共享模式播放，不影响可用性。
//!
//! 采样处理链复用引擎的 EqSource（均衡器 + 播放位置统计），音量按采样
//! 乘法施加（独占模式绕过了系统音量）。采样率与设备不一致时用线性重采样
//! 对齐（与 rodio 共享模式的 Speed 节点同级别质量）。

use rodio::Source;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};

use wasapi::{
    calculate_period_100ns, initialize_mta, BufferFlags, DeviceEnumerator, Direction, SampleType,
    StreamMode, WaveFormat,
};
fn error_code(e: &wasapi::WasapiError) -> Option<u32> {
    if let wasapi::WasapiError::Windows(error) = e { Some(error.code().0 as u32) } else { None }
}

pub(crate) struct ComGuard(bool);
impl ComGuard {
    pub fn new() -> Self { Self(initialize_mta().is_ok()) }
}
impl Drop for ComGuard {
    fn drop(&mut self) {
        // 配对本线程成功的 CoInitializeEx，在所有设备对象释放后调用。
        if self.0 { unsafe { wasapi::deinitialize() }; }
    }
}

/// AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED：周期未按驱动要求对齐，
/// 触发文档规定的重算流程（失败后 GetBufferSize 返回对齐缓冲值）。
const AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED: u32 = 0x8889_0019;

/// 把 wasapi/windows 错误转成安全描述。
/// 切勿对这类错误调用 Display/message()：AUDCLNT 错误码没有系统消息模板，
/// FormatMessageW 返回空指针会触发 UB 检查直接闪退（0x01.8 之前的闪退根因）。
fn wasapi_err(what: &str, e: &wasapi::WasapiError) -> String {
    if let Some(code) = error_code(e) {
        format!("{what}（HRESULT 0x{:08X}）", code)
    } else {
        what.to_string()
    }
}

/// 会话控制句柄：引擎据此暂停 / 终止独占播放线程
#[derive(Clone)]
pub struct ExclusiveCtl {
    /// 会话存活（线程运行中）
    pub active: Arc<AtomicBool>,
    /// 用户暂停（暂停期间写静音帧，位置统计冻结）
    pub paused: Arc<AtomicBool>,
    /// 请求终止会话
    pub stop: Arc<AtomicBool>,
    /// 线程已退出（音频客户端已释放、设备已交还系统）
    pub exited: Arc<AtomicBool>,
}

/// 等待会话线程退出。必须在重建共享输出流之前调用：
/// 设备被独占客户端占用期间，新的共享流打不开（表现为关独占后无声）。
pub fn wait_session_exit(ctl: &ExclusiveCtl, timeout_ms: u64) -> bool {
    ctl.stop.store(true, Ordering::Release);
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
    while !ctl.exited.load(Ordering::Acquire) {
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    true
}

/// 会话音频参数（采样源与设备无关的部分由引擎传入）
pub struct ExclusiveParams {
    pub device_pref: Option<String>,
    pub channels: usize,
    pub src_rate: u32,
    pub volume_bits: Arc<AtomicU32>,
    pub speed_bits: Arc<AtomicU32>,
    pub output_latency_ms: Arc<AtomicU64>,
}

/// 启动独占播放会话。返回控制句柄与初始化结果接收端：
/// 会话线程完成格式协商与设备初始化后回传 Ok(()) 或失败原因，
/// 调用方应等待该结果，失败时回退共享模式（采样源已被线程取走，需重新解码）。
pub fn spawn_exclusive_session<S>(
    src: S,
    params: ExclusiveParams,
    initial_paused: bool,
) -> Result<(ExclusiveCtl, mpsc::Receiver<Result<(), String>>), String>
where
    S: Source + Send + 'static,
{
    let active = Arc::new(AtomicBool::new(true));
    let paused = Arc::new(AtomicBool::new(initial_paused));
    let stop = Arc::new(AtomicBool::new(false));
    let exited = Arc::new(AtomicBool::new(false));
    let ctl = ExclusiveCtl {
        active: active.clone(),
        paused: paused.clone(),
        stop: stop.clone(),
        exited: exited.clone(),
    };
    let (tx, rx) = mpsc::channel();
    let _handle = std::thread::Builder::new()
        .name("wasapi-exclusive".into())
        .spawn(move || {
            let result = run_session(src, params, active, paused, stop, tx.clone());
            // 线程收尾：先 Release 标记退出（保证 audio_client 已 Drop 释放设备），再回传结果
            exited.store(true, Ordering::Release);
            let _ = tx.send(result);
        })
        .map_err(|e| {
            crate::i18n::pick(
                format!("启动独占播放线程失败: {e}"),
                format!("Failed to start exclusive playback thread: {e}"),
            )
        })?;
    Ok((ctl, rx))
}

/// 采样格式（由协商成功的 WaveFormat 解出）
#[derive(Clone, Copy)]
struct FmtSpec {
    kind: SampleKind,
    bytes_per_sample: usize,
}

#[derive(Clone, Copy, PartialEq)]
enum SampleKind {
    I16,
    I24,
    I24In32,
    I32,
    F32,
}

/// 线性重采样器：step = 每个输出帧消耗的输入帧数
/// 零分配线性重采样器：复用内部缓冲，避免热路径每秒 88k~384k 次堆分配。
/// `step ≈ 1.0` 时走直通快路径（位一致且不重复尾帧）。
struct LinearResampler {
    step: f64,
    pos: f64,
    has_cur: bool,
    prev: Vec<f32>,
    cur: Vec<f32>,
    out: Vec<f32>,
    done: bool,
}

impl LinearResampler {
    fn new(step: f64, ch: usize) -> Self {
        Self {
            step,
            pos: 0.0,
            has_cur: false,
            prev: vec![0.0; ch],
            cur: vec![0.0; ch],
            out: vec![0.0; ch],
            done: false,
        }
    }

    /// 从源拉取一帧（ch 个采样）到 dst；源耗尽返回 false
    fn pull_into(src: &mut dyn Iterator<Item = f32>, dst: &mut [f32]) -> bool {
        for slot in dst.iter_mut() {
            match src.next() {
                Some(v) => *slot = v,
                None => return false,
            }
        }
        true
    }

    fn next_frame(&mut self, src: &mut dyn Iterator<Item = f32>) -> Option<&[f32]> {
        if self.done {
            return None;
        }
        // 直通快路径：速率比 × 倍速 == 1.0 时直接拉取一帧，无插值、无尾帧重复
        if (self.step - 1.0).abs() < 1e-9 {
            if Self::pull_into(src, &mut self.out) {
                return Some(&self.out);
            }
            self.done = true;
            return None;
        }
        if !self.has_cur {
            if !Self::pull_into(src, &mut self.prev) {
                self.done = true;
                return None;
            }
            if !Self::pull_into(src, &mut self.cur) {
                self.cur.copy_from_slice(&self.prev);
            }
            self.has_cur = true;
        }
        while self.pos >= 1.0 {
            self.pos -= 1.0;
            self.prev.copy_from_slice(&self.cur);
            if !Self::pull_into(src, &mut self.cur) {
                self.done = true;
                return None;
            }
        }
        let frac = self.pos as f32;
        if frac > 0.0 {
            for ((o, &p), &c) in self.out.iter_mut().zip(&self.prev).zip(&self.cur) {
                *o = p + (c - p) * frac;
            }
        } else {
            self.out.copy_from_slice(&self.prev);
        }
        self.pos += self.step;
        Some(&self.out)
    }
}

/// 追加一帧采样到字节缓冲（按设备格式转换；始终清洗 NaN 并夹紧 [-1, 1] 防止 24-bit 整型溢出回绕爆音）
fn append_frame(buf: &mut Vec<u8>, frame: &[f32], fmt: &FmtSpec, volume: f32) {
    let unity = (volume - 1.0).abs() < f32::EPSILON;
    for &raw in frame {
        let s = if !raw.is_finite() {
            0.0
        } else if unity {
            raw.clamp(-1.0, 1.0)
        } else {
            (raw * volume).clamp(-1.0, 1.0)
        };
        match fmt.kind {
            SampleKind::I16 => {
                let v = (s * 32767.0) as i16;
                buf.extend_from_slice(&v.to_le_bytes());
            }
            SampleKind::I24 => {
                let v = (s * 8388607.0) as i32;
                let b = v.to_le_bytes();
                buf.extend_from_slice(&b[..3]);
            }
            SampleKind::I24In32 => {
                // 24 位有效数据左对齐存入 32 位容器
                let v = ((s * 8388607.0) as i32) << 8;
                buf.extend_from_slice(&v.to_le_bytes());
            }
            SampleKind::I32 => {
                let v = (s * 2147483647.0) as i32;
                buf.extend_from_slice(&v.to_le_bytes());
            }
            SampleKind::F32 => {
                buf.extend_from_slice(&s.to_le_bytes());
            }
        }
    }
}

fn silent_flags() -> BufferFlags {
    BufferFlags {
        data_discontinuity: false,
        silent: true,
        timestamp_error: false,
    }
}

/// 选定设备：优先用户偏好（按友好名匹配），否则系统默认
fn pick_device(pref: Option<&str>) -> Result<wasapi::Device, String> {
    if let Some(name) = pref {
        if let Ok(collection) = DeviceEnumerator::new().and_then(|e| e.get_device_collection(Direction::Render)) {
            if let Ok(dev) = collection.get_device_with_name(name) {
                return Ok(dev);
            }
        }
        eprintln!("[wasapi] 未找到输出设备「{name}」，回退系统默认");
    }
    DeviceEnumerator::new().and_then(|e| e.get_default_device(Direction::Render)).map_err(|e| {
        wasapi_err(
            crate::i18n::pick("没有可用的音频输出设备", "No audio output device available"),
            &e,
        )
    })
}

/// 关键 HRESULT 的可行动提示
fn exclusive_hint(code: u32) -> Option<&'static str> {
    match code {
        // AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED
        0x8889_000E => Some(crate::i18n::pick(
            "系统禁用了独占授权：在声音设置中打开该设备的属性，关掉「音频增强」并允许应用程序独占控制此设备",
            "Exclusive mode is disabled by system settings: open device properties in Sound settings, turn off Audio Enhancements and allow exclusive control",
        )),
        // AUDCLNT_E_INVALID_STREAM_FLAG：实测部分驱动（蓝牙/网络音箱）对独占一律返回此码
        0x8889_000A => Some(crate::i18n::pick(
            "该设备驱动不支持独占模式（常见于蓝牙/网络音箱），请切换到其它输出设备",
            "Device driver does not support exclusive mode (common on Bluetooth/network speakers); switch to another output device",
        )),
        // AUDCLNT_E_UNSUPPORTED_FORMAT
        0x8889_0008 => Some(crate::i18n::pick(
            "设备不接受以上任何候选格式",
            "Device rejected all candidate audio formats",
        )),
        // AUDCLNT_E_DEVICE_IN_USE
        0x8889_000C => Some(crate::i18n::pick(
            "设备正被其它程序以独占方式占用",
            "Device is currently in use exclusively by another application",
        )),
        // AUDCLNT_E_DEVICE_INVALIDATED
        0x8889_0004 => Some(crate::i18n::pick(
            "设备已失效（被拔出或已禁用）",
            "Device invalidated (unplugged or disabled)",
        )),
        _ => None,
    }
}

fn wasapi_err_hint(what: &str, e: &wasapi::WasapiError) -> String {
    let code = error_code(e);
    let base = wasapi_err(what, e);
    match code.and_then(exclusive_hint) {
        Some(h) => crate::i18n::pick(format!("{base}；{h}"), format!("{base}; {h}")),
        None => base,
    }
}

/// 用指定格式与周期初始化独占客户端；周期未对齐（0x88890019）时执行
/// 文档恢复流程：失败态客户端的 GetBufferSize 返回向上对齐的缓冲帧数，
/// 换算成 100ns 周期后先同客户端重试，仍失败则按文档释放旧客户端、
/// 换新客户端重试一次。两种结局都把可继续使用的客户端还给调用方。
fn try_initialize(
    device: &wasapi::Device,
    mut client: wasapi::AudioClient,
    fmt: &WaveFormat,
    period: i64,
    rate: i64,
) -> Result<(WaveFormat, wasapi::AudioClient), (wasapi::AudioClient, String)> {
    let init = |c: &mut wasapi::AudioClient, p: i64| {
        c.initialize_client(fmt, Direction::Render, StreamMode::EventsExclusive { period_hns: p }, None)
    };
    let what = |p: i64| {
        crate::i18n::pick(
            format!("独占初始化失败（{}Hz，周期 {:.2}ms）", rate, p as f64 / 10_000.0),
            format!("Exclusive init failed ({}Hz, period {:.2}ms)", rate, p as f64 / 10_000.0),
        )
    };
    match init(&mut client, period) {
        Ok(()) => Ok((fmt.clone(), client)),
        Err(e) => {
            let code = error_code(&e).unwrap_or(0);
            let first = wasapi_err_hint(&what(period), &e);
            if code != AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED {
                return Err((client, first));
            }
            let aligned = match client.get_buffer_size() {
                Ok(frames) => calculate_period_100ns(frames as i64, rate),
                Err(e2) => {
                    let msg = wasapi_err_hint(
                        &crate::i18n::pick(
                            format!("{first}；随后获取对齐缓冲也失败"),
                            format!("{first}; failed to query aligned buffer"),
                        ),
                        &e2,
                    );
                    return Err((client, msg));
                }
            };
            eprintln!(
                "[wasapi] 周期未对齐（0x88890019），文档恢复：对齐周期 {aligned}（{:.2}ms）",
                aligned as f64 / 10_000.0
            );
            match init(&mut client, aligned) {
                Ok(()) => Ok((fmt.clone(), client)),
                Err(_) => {
                    // 文档步骤：释放旧客户端（drop）、取新客户端、重新 Initialize
                    let mut fresh = match device.get_iaudioclient() {
                        Ok(c) => c,
                        Err(e3) => {
                            let msg = wasapi_err_hint(
                                &crate::i18n::pick(
                                    format!("{first}；重建客户端也失败"),
                                    format!("{first}; recreating client failed"),
                                ),
                                &e3,
                            );
                            return Err((client, msg));
                        }
                    };
                    drop(client);
                    match init(&mut fresh, aligned) {
                        Ok(()) => Ok((fmt.clone(), fresh)),
                        Err(e4) => {
                            let msg = wasapi_err_hint(
                                &crate::i18n::pick(
                                    format!("独占初始化失败（{}Hz，对齐周期 {aligned}）", rate),
                                    format!("Exclusive init failed ({}Hz, aligned period {aligned})", rate),
                                ),
                                &e4,
                            );
                            Err((fresh, msg))
                        }
                    }
                }
            }
        }
    }
}

/// 会话主流程：设备/格式协商 → 回传初始化结果 → 事件驱动喂采样 → 源耗尽退出
fn run_session<S>(
    mut src: S,
    params: ExclusiveParams,
    active: Arc<AtomicBool>,
    paused: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    tx: mpsc::Sender<Result<(), String>>,
) -> Result<(), String>
where
    S: Source,
{
    let _com = ComGuard::new();
    let init_result = (|| -> Result<(), String> {
        // IAudioClient::SetEventHandle 契约要求事件句柄必须晚于 IAudioClient 释放：
        // 在 audio_client 之前声明槽位，使 Rust 逆序 Drop 先 Release IAudioClient 再 CloseHandle。
        let mut h_event_slot: Option<wasapi::Handle> = None;
        let device = pick_device(params.device_pref.as_deref())?;
        let mut audio_client = device.get_iaudioclient().map_err(|e| {
            wasapi_err(
                crate::i18n::pick("获取音频客户端失败", "Failed to get audio client"),
                &e,
            )
        })?;

        // 格式协商：同一客户端实例上依次尝试「格式 × 周期」。
        // 实测要点（用原生 COM 调用逐设备实测得出）：
        // 1. Initialize 必须使用 quirks 探测返回的格式——驱动接受普通
        //    WAVEFORMATEX 变体时，用原 EXTENSIBLE 结构初始化会被拒；
        // 2. 周期未按驱动要求对齐时返回 0x88890019，按文档流程恢复：
        //    对该客户端调 GetBufferSize 拿「向上对齐」的缓冲帧数，
        //    换算成 100ns 周期后重新 Initialize（必要时换新客户端）；
        // 3. 每轮候选之间检查 stop，避免引擎超时放弃后线程仍继续抢设备。
        let ch = params.channels;
        let candidates: Vec<(usize, usize, SampleType)> = vec![
            (32, 24, SampleType::Int),
            (32, 32, SampleType::Int),
            (24, 24, SampleType::Int),
            (16, 16, SampleType::Int),
            (32, 32, SampleType::Float),
        ];
        let mix_rate = audio_client
            .get_mixformat()
            .map(|f| f.get_samplespersec())
            .unwrap_or(48_000);
        let (def_period, min_period) = audio_client.get_device_period().map_err(|e| {
            wasapi_err(
                crate::i18n::pick("独占模式获取周期失败", "Failed to get exclusive device period"),
                &e,
            )
        })?;

        let mut fmt_cands: Vec<(usize, usize, SampleType, u32)> = Vec::new();
        for &(store, valid, kind) in &candidates {
            fmt_cands.push((store, valid, kind, params.src_rate));
        }
        if mix_rate != params.src_rate {
            for &(store, valid, kind) in &candidates {
                fmt_cands.push((store, valid, kind, mix_rate));
            }
        }

        let mut last_err: Option<String> = None;
        let mut probe_rejected = 0usize;
        let mut inited: Option<(WaveFormat, FmtSpec, f64)> = None;

        'formats: for (store, valid, kind, rate) in fmt_cands {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            let wf = WaveFormat::new(store, valid, kind, rate as usize, ch, None);
            let accepted = match audio_client.is_supported_exclusive_with_quirks(&wf) {
                Ok(f) => f,
                Err(_) => {
                    probe_rejected += 1;
                    continue;
                }
            };
            let blockalign = accepted.get_blockalign() as usize;
            let valid_bits = accepted.get_validbitspersample();
            let store_bits = accepted.get_bitspersample();
            let fmt_spec = FmtSpec {
                kind: if accepted.get_subformat().unwrap_or(SampleType::Int) == SampleType::Float {
                    SampleKind::F32
                } else if store_bits == 16 {
                    // 普通 WAVEFORMATEX 变体的 wValidBitsPerSample 为 0，
                    // 必须按存储位深判断（按 valid 判断会错落到 I32 造成乱码）
                    SampleKind::I16
                } else if store_bits == 32 && valid_bits == 24 {
                    SampleKind::I24In32
                } else if store_bits == 24 {
                    SampleKind::I24
                } else {
                    SampleKind::I32
                },
                bytes_per_sample: blockalign / ch.max(1),
            };
            let ratio = (params.src_rate as f64) / (rate as f64);

            for &period in &[def_period, min_period] {
                match try_initialize(&device, audio_client, &accepted, period, rate as i64) {
                    Ok((final_fmt, client)) => {
                        audio_client = client;
                        inited = Some((final_fmt, fmt_spec, ratio));
                        eprintln!(
                            "[wasapi] 独占格式就绪：源 {}Hz → 设备 {}Hz × {}ch，{} 字节/帧，有效 {} 位",
                            params.src_rate, rate, ch, blockalign, valid_bits
                        );
                        break 'formats;
                    }
                    Err((client, err)) => {
                        audio_client = client;
                        last_err = Some(err);
                    }
                }
            }
        }

        let (wave_fmt, fmt, rate_ratio) = inited.ok_or_else(|| {
            // 所有候选都在探测阶段被拒：驱动不给独占任何格式，给出可行动提示
            if probe_rejected > 0 && last_err.is_none() {
                return crate::i18n::pick(
                    format!(
                        "设备拒绝了独占模式的全部候选格式（{ch} 声道）；该设备驱动不支持独占模式（常见于蓝牙/网络音箱），或系统禁用了独占授权，可切换到其它输出设备再试"
                    ),
                    format!(
                        "Device rejected all exclusive mode candidate formats ({ch} ch); the driver may not support exclusive mode (common on Bluetooth/network speakers), or system settings disallow exclusive access"
                    ),
                );
            }
            let detail = last_err
                .unwrap_or_else(|| crate::i18n::pick("未知", "Unknown").into());
            crate::i18n::pick(
                format!("设备不接受独占模式的任何格式/周期组合（{ch} 声道）。{detail}"),
                format!("Device rejected all exclusive format/period combinations ({ch} ch). {detail}"),
            )
        })?;
        let dev_rate = wave_fmt.get_samplespersec();
        let blockalign = fmt.bytes_per_sample * ch.max(1);

        // 引擎可能在长时间协商期间已放弃（超时/切歌/关开关）：
        // 此时不再占用设备，立即释放并退出
        if stop.load(Ordering::Relaxed) {
            return Ok(());
        }

        let h_event = h_event_slot.insert(audio_client.set_get_eventhandle().map_err(|e| {
            wasapi_err(
                crate::i18n::pick("独占模式创建事件失败", "Failed to create exclusive event handle"),
                &e,
            )
        })?);
        let render = audio_client.get_audiorenderclient().map_err(|e| {
            wasapi_err(
                crate::i18n::pick("独占模式获取渲染端失败", "Failed to get exclusive render client"),
                &e,
            )
        })?;
        // 独占事件驱动模式的标准喂采样循环：每次事件写满整个缓冲区，
        // 不查询 padding（部分驱动的独占 padding 语义不可靠，按空间写会
        // 超量喂入，表现为进度条倍速 + 采样乱码）。
        // 在 start_stream 之前查询缓冲帧数，避免出错时音频流仍在运行却提前关闭事件句柄。
        let buffer_frames = audio_client
            .get_buffer_size()
            .map_err(|e| {
                wasapi_err(
                    crate::i18n::pick("独占模式获取缓冲大小失败", "Failed to get exclusive buffer size"),
                    &e,
                )
            })? as usize;
        audio_client.start_stream().map_err(|e| {
            wasapi_err(
                crate::i18n::pick("独占模式启动流失败", "Failed to start exclusive stream"),
                &e,
            )
        })?;
        // 全部初始化（含 get_buffer_size）完成后再回报 Ok(())
        let _ = tx.send(Ok(()));
        eprintln!(
            "[wasapi] 独占播放：{}Hz × {}ch，{} 字节/帧，重采样比 {:.3}",
            dev_rate, ch, blockalign, rate_ratio,
        );

        // step：每个输出帧消耗的输入帧数（速率比 × 采样率变调倍速；WSOLA 开启时 speed_bits 为 1.0）
        let init_speed = f32::from_bits(params.speed_bits.load(Ordering::Relaxed)).clamp(0.5, 2.0);
        let mut resampler = LinearResampler::new(rate_ratio * init_speed as f64, ch);
        let excl_ms = ((buffer_frames as u64) * 1000) / u64::from(dev_rate).max(1);
        params.output_latency_ms.store(excl_ms, Ordering::Relaxed);
        eprintln!("[wasapi] 独占缓冲 = {buffer_frames} 帧/周期（约 {excl_ms}ms）");
        let buf_bytes = buffer_frames * blockalign;
        let silence = vec![0u8; buf_bytes];
        let mut bytes = Vec::with_capacity(buf_bytes);
        loop {
            if stop.load(Ordering::Acquire) {
                break;
            }
            if h_event.wait_for_event(1000).is_err() {
                break;
            }
            if stop.load(Ordering::Acquire) {
                break;
            }
            if paused.load(Ordering::Relaxed) {
                // 暂停：写静音帧，不消耗采样源（进度冻结）
                if render
                    .write_to_device(&silence, Some(silent_flags()))
                    .is_err()
                {
                    break;
                }
                continue;
            }
            let volume = f32::from_bits(params.volume_bits.load(Ordering::Relaxed));
            let cur_speed = f32::from_bits(params.speed_bits.load(Ordering::Relaxed)).clamp(0.5, 2.0);
            resampler.step = rate_ratio * cur_speed as f64;
            bytes.clear();
            let mut written = 0usize;
            let mut ended = false;
            for _ in 0..buffer_frames {
                match resampler.next_frame(&mut src) {
                    Some(frame) => {
                        append_frame(&mut bytes, frame, &fmt, volume);
                        written += 1;
                    }
                    None => {
                        ended = true;
                        break;
                    }
                }
            }
            // 源耗尽后余下缓冲填静音（保持缓冲完整），随后等最后硬件缓冲播完再停流
            if written < buffer_frames {
                bytes.resize(buf_bytes, 0);
            }
            if render
                .write_to_device(&bytes, None)
                .is_err()
            {
                break;
            }
            if ended {
                let _ = h_event.wait_for_event(200);
                audio_client.stop_stream().ok();
                active.store(false, Ordering::Relaxed);
                return Ok(());
            }
        }
        audio_client.stop_stream().ok();
        active.store(false, Ordering::Relaxed);
        Ok(())
    })();

    // 无论成败，线程退出即会话结束
    active.store(false, Ordering::Relaxed);
    init_result
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 无限静音源（测试手动停止，不依赖自然播完）
    struct Silence {
        rate: u32,
        ch: u16,
    }
    impl Iterator for Silence {
        type Item = f32;
        fn next(&mut self) -> Option<f32> {
            Some(0.0)
        }
    }
    impl Source for Silence {
        fn sample_rate(&self) -> rodio::SampleRate {
            rodio::SampleRate::new(self.rate).expect("rate > 0")
        }
        fn channels(&self) -> rodio::ChannelCount {
            rodio::ChannelCount::new(self.ch).expect("ch > 0")
        }
        fn current_span_len(&self) -> Option<usize> {
            None
        }
        fn total_duration(&self) -> Option<std::time::Duration> {
            None
        }
    }

    use rodio::cpal::traits::{DeviceTrait, HostTrait};

    fn try_start(device_name: &str, rate: u32) -> Result<ExclusiveCtl, String> {
        let (ctl, rx) = spawn_exclusive_session(
            Silence { rate, ch: 2 },
            ExclusiveParams {
                device_pref: Some(device_name.to_string()),
                channels: 2,
                src_rate: rate,
                volume_bits: Arc::new(AtomicU32::new(1.0f32.to_bits())),
                speed_bits: Arc::new(AtomicU32::new(1.0f32.to_bits())),
                output_latency_ms: Arc::new(AtomicU64::new(0)),
            },
            false,
        )?;
        match rx.recv_timeout(std::time::Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(ctl),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("初始化超时".into()),
        }
    }

    /// 端到端验证（需要真实音频设备，默认忽略）：
    /// cargo test --bin rustmusic exclusive_lifecycle_and_release -- --ignored --nocapture
    ///
    /// 1. 独占会话能在支持的设备上建立；
    /// 2. 停止 + 等待线程退出后设备立刻交还系统（共享流能重新打开，
    ///    对应"关闭独占后其它软件恢复出声"）；
    /// 3. 释放后立即再开第二个独占会话不撞 DEVICE_IN_USE（切歌/重建场景）。
    #[test]
    #[ignore]
    fn exclusive_lifecycle_and_release() {
        let _com = ComGuard::new();
        let collection = DeviceEnumerator::new().and_then(|e| e.get_device_collection(Direction::Render)).unwrap();
        let mut tested = false;
        for dev in collection.into_iter().flatten() {
            let name = dev.get_friendlyname().unwrap_or_default();
            let ctl = match try_start(&name, 48_000) {
                Ok(c) => c,
                Err(e) => {
                    println!("[跳过] {name}：{e}");
                    continue;
                }
            };
            println!("[独占建立] {name}");
            tested = true;

            // 播一小段后停止，等待线程退出并释放设备
            std::thread::sleep(std::time::Duration::from_millis(300));
            assert!(wait_session_exit(&ctl, 2500), "会话线程未在 2.5s 内退出");
            println!("[设备已释放]");

            // 设备交还后共享流必须能打开（其它软件恢复出声的等价条件）
            let host = rodio::cpal::default_host();
            let cpal_dev = host
                .output_devices()
                .unwrap()
                .find(|d| d.description().is_ok_and(|desc| desc.name() == name.as_str()))
                .expect("cpal 侧找不到同名设备");
            rodio::DeviceSinkBuilder::from_device(cpal_dev)
                .and_then(|b| b.open_stream())
                .expect("释放独占后共享输出流应能打开");
            println!("[共享流可打开]");

            // 释放后立即重建独占会话（切歌/倍速重建场景，不撞 DEVICE_IN_USE）
            let ctl2 = try_start(&name, 48_000).expect("释放后重建独占会话失败");
            std::thread::sleep(std::time::Duration::from_millis(200));
            assert!(wait_session_exit(&ctl2, 2500));
            println!("[重建独占 OK]");

            // 44100Hz 内容：多数设备默认 48kHz，独占下常触发
            // BUFFER_SIZE_NOT_ALIGNED（0x88890019），验证文档恢复流程可用
            let ctl3 = try_start(&name, 44_100);
            match ctl3 {
                Ok(c) => {
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    assert!(wait_session_exit(&c, 2500));
                    println!("[44100Hz 独占 OK]");
                }
                Err(e) => println!("[44100Hz 不支持] {e}"),
            }
            println!();
        }
        assert!(tested, "没有找到支持独占模式的设备（本机可能都不支持）");
    }

    #[test]
    fn linear_resampler_monotonic_ramp() {
        let mut r = LinearResampler::new(0.5, 1);
        let mut src = [0.0f32, 10.0, 20.0, 30.0].into_iter();
        let mut out = Vec::new();
        while let Some(frame) = r.next_frame(&mut src) {
            out.push(frame[0]);
        }
        assert_eq!(out, vec![0.0, 5.0, 10.0, 15.0, 20.0, 25.0]);
    }
}
