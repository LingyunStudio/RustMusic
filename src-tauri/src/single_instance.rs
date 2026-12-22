//! 单实例互斥锁：保证同一用户会话内永远只运行一个 RustMusic 进程。
//!
//! 重复点击桌面快捷方式 / 开始菜单 / 可执行文件时，新进程在 `main()` 最早期
//! 检测到已有实例后，唤醒已有实例并将主窗口带回前台，随后新进程立即退出
//!（不初始化 WebView、数据库或音频引擎，零窗口闪烁）。
//!
//! 平台实现：
//! - Windows：用户会话级命名互斥体（`Local\...`）+ 命名自动复位事件，
//!   唤醒前调用 `AllowSetForegroundWindow(ASFW_ANY)` 让渡前台激活权限；
//!   内核对象随进程退出/强杀自动回收，无残留锁文件。
//! - Linux：内核抽象 Unix Domain Socket（`\0...`），原子绑定、随进程退出自动回收、
//!   无残留文件且不依赖 D-Bus 会话总线。
//! - macOS：用户临时目录 Unix Domain Socket（崩溃残留自愈 + 退出主动清理），
//!   补充系统 LaunchServices 对命令行直接多开的拦截。

const APP_INSTANCE_ID: &str = "com.rustmusic.app";

/// 主实例持有的进程级互斥守卫；存活期间阻止后续实例启动并监听唤醒信号。
pub struct InstanceGuard {
    inner: imp::Guard,
}

impl InstanceGuard {
    /// 尝试获取单实例锁。
    /// - `Some(guard)`：当前进程成为唯一主实例，应继续正常启动并持有 `guard` 直至退出；
    /// - `None`：已有实例正在运行且已发出唤醒信号，当前进程应立即退出。
    pub fn acquire() -> Option<Self> {
        Self::acquire_with_id(APP_INSTANCE_ID)
    }

    pub(crate) fn acquire_with_id(id: &str) -> Option<Self> {
        imp::acquire(id).map(|inner| Self { inner })
    }

    /// 启动后台监听线程：每当后续实例尝试启动时调用 `on_activate`。
    /// 应在 Tauri `.setup()` 完成 `AppState` 注册后调用，避免回调早于状态就绪。
    pub fn start_watcher(&self, on_activate: impl Fn() + Send + 'static) {
        self.inner.start_watcher(on_activate);
    }

    /// 主动停止监听并释放实例锁（幂等；`RunEvent::Exit` 与 `Drop` 均会调用）。
    pub fn cleanup(&self) {
        self.inner.cleanup();
    }
}

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        self.cleanup();
    }
}

#[cfg(windows)]
mod imp {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread::JoinHandle;
    use std::time::Duration;

    use parking_lot::Mutex;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, HANDLE,
        WAIT_OBJECT_0,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, CreateMutexW, OpenEventW, SetEvent, WaitForSingleObject,
        EVENT_MODIFY_STATE, INFINITE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};

    struct Active {
        mutex_raw: isize,
        event_raw: isize,
        shutdown: Arc<AtomicBool>,
        watcher: Option<JoinHandle<()>>,
    }

    pub struct Guard {
        active: Mutex<Option<Active>>,
    }

    impl Guard {
        fn noop() -> Self {
            Self {
                active: Mutex::new(None),
            }
        }

        pub fn start_watcher(&self, on_activate: impl Fn() + Send + 'static) {
            let mut lock = self.active.lock();
            let Some(active) = lock.as_mut() else {
                return;
            };
            if active.watcher.is_some() || active.event_raw == 0 {
                return;
            }
            let event_raw = active.event_raw;
            let shutdown = Arc::clone(&active.shutdown);
            let handle = std::thread::Builder::new()
                .name("single-instance-watcher".into())
                .spawn(move || loop {
                    let wait = unsafe { WaitForSingleObject(HANDLE(event_raw as *mut _), INFINITE) };
                    if shutdown.load(Ordering::SeqCst) {
                        break;
                    }
                    if wait == WAIT_OBJECT_0 {
                        on_activate();
                    } else {
                        break;
                    }
                })
                .ok();
            active.watcher = handle;
        }

        pub fn cleanup(&self) {
            let Some(mut active) = self.active.lock().take() else {
                return;
            };
            active.shutdown.store(true, Ordering::SeqCst);
            if let Some(jh) = active.watcher.take() {
                if active.event_raw != 0 {
                    let _ = unsafe { SetEvent(HANDLE(active.event_raw as *mut _)) };
                }
                let _ = jh.join();
            }
            if active.event_raw != 0 {
                let _ = unsafe { CloseHandle(HANDLE(active.event_raw as *mut _)) };
            }
            if active.mutex_raw != 0 {
                let _ = unsafe { CloseHandle(HANDLE(active.mutex_raw as *mut _)) };
            }
        }
    }

    fn encode_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn signal_primary(event_name: &[u16]) {
        unsafe {
            // 新启动的进程拥有 Windows 前台激活权，让渡给已运行实例以便
            // SetForegroundWindow 能直接将主窗口置前而非仅在任务栏闪烁
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        // 双击/并发启动竞态：主实例拿到互斥体后、创建事件对象前存在极短窗口，
        // 最多重试 1 秒（40 × 25ms）避免丢弃唤醒信号
        for _ in 0..40 {
            match unsafe { OpenEventW(EVENT_MODIFY_STATE, false, PCWSTR(event_name.as_ptr())) } {
                Ok(hevent) => {
                    let _ = unsafe { SetEvent(hevent) };
                    let _ = unsafe { CloseHandle(hevent) };
                    return;
                }
                Err(e) if e.code() == ERROR_ACCESS_DENIED.to_hresult() => {
                    // 例如主实例以管理员权限运行而新实例为普通权限：无法跨权触发事件，
                    // 但互斥体已确认主实例存在，直接退出即可
                    return;
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
        }
    }

    pub fn acquire(id: &str) -> Option<Guard> {
        let mutex_name = encode_wide(&format!("Local\\{id}.single-instance.mutex"));
        let event_name = encode_wide(&format!("Local\\{id}.single-instance.activate"));

        match unsafe { CreateMutexW(None, false, PCWSTR(mutex_name.as_ptr())) } {
            Ok(hmutex) => {
                if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
                    let _ = unsafe { CloseHandle(hmutex) };
                    signal_primary(&event_name);
                    return None;
                }
                let event_raw =
                    match unsafe { CreateEventW(None, false, false, PCWSTR(event_name.as_ptr())) } {
                        Ok(hevent) => hevent.0 as isize,
                        Err(e) => {
                            eprintln!("[single-instance] 创建唤醒事件失败（仅保留互斥）: {e}");
                            0
                        }
                    };
                Some(Guard {
                    active: Mutex::new(Some(Active {
                        mutex_raw: hmutex.0 as isize,
                        event_raw,
                        shutdown: Arc::new(AtomicBool::new(false)),
                        watcher: None,
                    })),
                })
            }
            Err(e) if e.code() == ERROR_ACCESS_DENIED.to_hresult() => {
                // 互斥体已被更高权限的同应用实例持有
                signal_primary(&event_name);
                None
            }
            Err(e) => {
                eprintln!("[single-instance] 创建互斥体失败（放行启动）: {e}");
                Some(Guard::noop())
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use std::io::ErrorKind;
    use std::os::linux::net::SocketAddrExt;
    use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread::JoinHandle;

    use parking_lot::Mutex;

    struct Active {
        listener: Option<UnixListener>,
        shutdown: Arc<AtomicBool>,
        watcher: Option<JoinHandle<()>>,
    }

    pub struct Guard {
        active: Mutex<Option<Active>>,
    }

    impl Guard {
        fn noop() -> Self {
            Self {
                active: Mutex::new(None),
            }
        }

        pub fn start_watcher(&self, on_activate: impl Fn() + Send + 'static) {
            let mut lock = self.active.lock();
            let Some(active) = lock.as_mut() else {
                return;
            };
            if active.watcher.is_some() {
                return;
            }
            let Some(listener) = active.listener.as_ref() else {
                return;
            };
            if listener.set_nonblocking(true).is_err() {
                return;
            }
            let Some(listener) = active.listener.take() else {
                return;
            };
            let shutdown = Arc::clone(&active.shutdown);
            let handle = std::thread::Builder::new()
                .name("single-instance-watcher".into())
                .spawn(move || {
                    while !shutdown.load(Ordering::SeqCst) {
                        match listener.accept() {
                            Ok((_stream, _)) => {
                                if shutdown.load(Ordering::SeqCst) {
                                    break;
                                }
                                on_activate();
                            }
                            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                                std::thread::park_timeout(std::time::Duration::from_millis(150));
                            }
                            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                            Err(_) => break,
                        }
                    }
                })
                .ok();
            active.watcher = handle;
        }

        pub fn cleanup(&self) {
            let Some(mut active) = self.active.lock().take() else {
                return;
            };
            active.shutdown.store(true, Ordering::SeqCst);
            if let Some(jh) = active.watcher.take() {
                jh.thread().unpark();
                let _ = jh.join();
            }
            drop(active.listener);
        }
    }

    fn abstract_socket_addr(id: &str) -> std::io::Result<SocketAddr> {
        let scope = std::env::var("XDG_RUNTIME_DIR")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(|| std::env::var("USER").ok().filter(|s| !s.is_empty()))
            .unwrap_or_else(|| "default".into());
        let scope_clean: String = scope
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        let mut name = format!("{id}.si.{scope_clean}");
        // Linux sun_path 上限 108 字节，抽象名首字节为 NUL，保留充足余量
        name.truncate(100);
        SocketAddr::from_abstract_name(name)
    }

    pub fn acquire(id: &str) -> Option<Guard> {
        let addr = match abstract_socket_addr(id) {
            Ok(a) => a,
            Err(e) => {
                eprintln!("[single-instance] 构造抽象 socket 地址失败（放行启动）: {e}");
                return Some(Guard::noop());
            }
        };
        match UnixListener::bind_addr(&addr) {
            Ok(listener) => Some(Guard {
                active: Mutex::new(Some(Active {
                    listener: Some(listener),
                    shutdown: Arc::new(AtomicBool::new(false)),
                    watcher: None,
                })),
            }),
            Err(e) if e.kind() == ErrorKind::AddrInUse => {
                let _ = UnixStream::connect_addr(&addr);
                None
            }
            Err(e) => {
                eprintln!("[single-instance] 绑定单实例 socket 失败（放行启动）: {e}");
                Some(Guard::noop())
            }
        }
    }
}

#[cfg(all(unix, not(target_os = "linux")))]
mod imp {
    use std::io::ErrorKind;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread::JoinHandle;

    use parking_lot::Mutex;

    struct Active {
        listener: Option<UnixListener>,
        path: PathBuf,
        shutdown: Arc<AtomicBool>,
        watcher: Option<JoinHandle<()>>,
    }

    pub struct Guard {
        active: Mutex<Option<Active>>,
    }

    impl Guard {
        fn noop() -> Self {
            Self {
                active: Mutex::new(None),
            }
        }

        pub fn start_watcher(&self, on_activate: impl Fn() + Send + 'static) {
            let mut lock = self.active.lock();
            let Some(active) = lock.as_mut() else {
                return;
            };
            if active.watcher.is_some() {
                return;
            }
            let Some(listener) = active.listener.as_ref() else {
                return;
            };
            if listener.set_nonblocking(true).is_err() {
                return;
            }
            let Some(listener) = active.listener.take() else {
                return;
            };
            let shutdown = Arc::clone(&active.shutdown);
            let handle = std::thread::Builder::new()
                .name("single-instance-watcher".into())
                .spawn(move || {
                    while !shutdown.load(Ordering::SeqCst) {
                        match listener.accept() {
                            Ok((_stream, _)) => {
                                if shutdown.load(Ordering::SeqCst) {
                                    break;
                                }
                                on_activate();
                            }
                            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                                std::thread::park_timeout(std::time::Duration::from_millis(150));
                            }
                            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                            Err(_) => break,
                        }
                    }
                })
                .ok();
            active.watcher = handle;
        }

        pub fn cleanup(&self) {
            let Some(mut active) = self.active.lock().take() else {
                return;
            };
            active.shutdown.store(true, Ordering::SeqCst);
            if let Some(jh) = active.watcher.take() {
                jh.thread().unpark();
                let _ = jh.join();
            }
            drop(active.listener);
            let _ = std::fs::remove_file(&active.path);
        }
    }

    fn socket_path(id: &str) -> PathBuf {
        let safe: String = id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let candidate = std::env::temp_dir().join(format!("{safe}.si.sock"));
        // macOS sockaddr_un.sun_path 上限 104 字节，超长时回落到 /tmp
        if candidate.as_os_str().len() < 96 {
            return candidate;
        }
        let user = std::env::var("USER").unwrap_or_else(|_| "u".into());
        let user_safe: String = user
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect();
        PathBuf::from(format!("/tmp/{safe}.{user_safe}.si.sock"))
    }

    pub fn acquire(id: &str) -> Option<Guard> {
        let path = socket_path(id);
        for _ in 0..3 {
            match UnixListener::bind(&path) {
                Ok(listener) => {
                    return Some(Guard {
                        active: Mutex::new(Some(Active {
                            listener: Some(listener),
                            path,
                            shutdown: Arc::new(AtomicBool::new(false)),
                            watcher: None,
                        })),
                    });
                }
                Err(e) if e.kind() == ErrorKind::AddrInUse => match UnixStream::connect(&path) {
                    Ok(_) => return None,
                    Err(ce)
                        if matches!(
                            ce.kind(),
                            ErrorKind::ConnectionRefused | ErrorKind::NotFound
                        ) =>
                    {
                        // 上次异常崩溃遗留的孤立 socket 文件，清理后重试绑定
                        let _ = std::fs::remove_file(&path);
                    }
                    Err(ce) => {
                        eprintln!("[single-instance] 连接已有实例失败: {ce}");
                        return None;
                    }
                },
                Err(e) => {
                    eprintln!("[single-instance] 绑定单实例 socket 失败（放行启动）: {e}");
                    return Some(Guard::noop());
                }
            }
        }
        Some(Guard::noop())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    #[test]
    fn blocks_second_instance_and_signals_primary() {
        let id = format!("com.rustmusic.test.si.{}", std::process::id());
        let guard = InstanceGuard::acquire_with_id(&id).expect("首个实例应获取锁成功");

        let hits = Arc::new(AtomicUsize::new(0));
        let hits2 = Arc::clone(&hits);
        guard.start_watcher(move || {
            hits2.fetch_add(1, Ordering::SeqCst);
        });

        // 第二个实例应被拦截并返回 None，同时唤醒主实例回调
        assert!(
            InstanceGuard::acquire_with_id(&id).is_none(),
            "已有实例运行时不应允许第二个实例获取锁"
        );

        let deadline = Instant::now() + Duration::from_secs(2);
        while hits.load(Ordering::SeqCst) == 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(hits.load(Ordering::SeqCst), 1, "主实例应收到唤醒信号");

        // 连续再次点击也应继续拦截并再次唤醒
        assert!(InstanceGuard::acquire_with_id(&id).is_none());
        let deadline = Instant::now() + Duration::from_secs(2);
        while hits.load(Ordering::SeqCst) < 2 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(hits.load(Ordering::SeqCst), 2, "主实例应收到第二次唤醒信号");

        // 主实例释放后，新实例应能正常重新获取锁
        drop(guard);
        let guard2 =
            InstanceGuard::acquire_with_id(&id).expect("主实例退出释放锁后应允许重新启动");
        drop(guard2);
    }
}
