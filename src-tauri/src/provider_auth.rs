//! 在线音源账号会话与凭据制备层：集中管理网易云 / QQ（含自动续期与后台保活）/ 酷狗（含设备注册）/ B 站凭据读取。
//! 供 `main.rs` 与各 `commands/*` 共用，彻底消除 `commands/download`、`commands/lyrics`、`commands/sources`
//! 与各平台命令模块之间的横向互相引用。

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::db;
use crate::qq::{QqSession, RefreshError};
use crate::AppState;

// ---------- 网易云 ----------

pub(crate) fn netease_cookie() -> Option<String> {
    crate::credentials::get("netease_music_u").filter(|s| !s.is_empty())
}

// ---------- B 站 ----------

/// 阻塞线程内取 B 站 cookie：有 SESSDATA 用登录态；未登录也带 buvid3 指纹降风控。
/// 注：`login_buvid3()` 缓存未命中时会发同步 HTTP，必须在阻塞线程内调用。
pub(crate) fn bili_cookies_opt() -> Option<crate::bilibili::BiliCookies> {
    let sessdata = crate::credentials::get("bili_sessdata").unwrap_or_default();
    let buvid3 = crate::credentials::get("bili_buvid3").unwrap_or_default();
    if sessdata.is_empty() && buvid3.is_empty() {
        return Some(crate::bilibili::BiliCookies {
            sessdata: String::new(),
            buvid3: crate::bilibili::login_buvid3(),
        });
    }
    Some(crate::bilibili::BiliCookies { sessdata, buvid3 })
}

/// 需要登录态的 B 站调用（必须在阻塞线程内调用）：取出 SESSDATA cookie，未登录报错。
pub(crate) fn bili_cookies_req() -> Result<crate::bilibili::BiliCookies, String> {
    let c = bili_cookies_opt().unwrap_or(crate::bilibili::BiliCookies {
        sessdata: String::new(),
        buvid3: String::new(),
    });
    if c.sessdata.is_empty() {
        return Err(crate::i18n::pick(
            "请先扫码登录 B 站账号",
            "Please scan the QR code to sign in to Bilibili first",
        )
        .into());
    }
    Ok(c)
}

// ---------- 酷狗 ----------

/// 酷狗登录凭证 `(token, userid)`，未登录为空串。
pub(crate) fn kg_credential(state: &AppState) -> (String, String) {
    let conn = state.db.lock();
    (
        crate::credentials::get("kg_token").unwrap_or_default(),
        db::get_setting(&conn, "kg_userid").unwrap_or_default(),
    )
}

/// 调用酷狗接口前的统一准备：注入登录账号与持久化的注册 dfid。
/// dfid 缺失时（首次）触发设备注册并持久化——匿名随机 dfid 会被风控拦截。
pub(crate) fn kg_prepare(state: &AppState) -> (String, String) {
    let (token, userid) = kg_credential(state);
    crate::kugou::set_account(&token, &userid);
    let (mid, dfid) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "kg_mid").unwrap_or_default(),
            db::get_setting(&conn, "kg_dfid").unwrap_or_default(),
        )
    };
    if mid.is_empty() || dfid.is_empty() {
        let cached = crate::kugou::current_dfid();
        if !cached.is_empty() {
            let m = crate::kugou::current_mid();
            let conn = state.db.lock();
            db::set_setting(&conn, "kg_mid", &m);
            db::set_setting(&conn, "kg_dfid", &cached);
        } else {
            match crate::kugou::register_dev() {
                Ok(d) => {
                    let m = crate::kugou::current_mid();
                    let conn = state.db.lock();
                    db::set_setting(&conn, "kg_mid", &m);
                    db::set_setting(&conn, "kg_dfid", &d);
                }
                Err(e) => eprintln!("[kugou] register_dev 失败: {e}"),
            }
        }
    } else {
        crate::kugou::set_device(&mid, &dfid);
    }
    (token, userid)
}

// ---------- QQ 音乐会话与自动续期 ----------

static SESSION_CACHE: Mutex<Option<QqSession>> = Mutex::new(None);
static SESSION_WRITE: Mutex<()> = Mutex::new(());
static REFRESH_LOCK: Mutex<()> = Mutex::new(());
static PROACTIVE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
static QQ_SESSION_GEN: AtomicU64 = AtomicU64::new(0);

fn not_logged_in_err() -> String {
    crate::i18n::pick(
        "未登录 QQ 音乐账号，无法获取播放链接，请先扫码登录",
        "Not signed in to QQ Music. Scan QR code to sign in first.",
    )
    .into()
}

pub(crate) fn load_qq_session(state: &AppState) -> Option<QqSession> {
    session_snapshot(state).1
}

pub(crate) fn session_snapshot(state: &AppState) -> (u64, Option<QqSession>) {
    let _write = SESSION_WRITE.lock().unwrap();
    (QQ_SESSION_GEN.load(Ordering::SeqCst), load_locked(state))
}

fn load_locked(state: &AppState) -> Option<QqSession> {
    if let Some(cached) = SESSION_CACHE.lock().unwrap().clone() {
        if cached.is_valid() {
            return Some(cached);
        }
    }
    let (db_musicid, db_euin, db_nick) = {
        let conn = state.db.lock();
        (
            db::get_setting(&conn, "qq_musicid").unwrap_or_default(),
            db::get_setting(&conn, "qq_encrypt_uin").unwrap_or_default(),
            db::get_setting(&conn, "qq_nickname").unwrap_or_default(),
        )
    };
    let mut sess = crate::credentials::get("qq_session")
        .and_then(|raw| serde_json::from_str::<QqSession>(&raw).ok())
        .unwrap_or_default();
    if sess.musicid.is_empty() {
        sess.musicid = db_musicid;
    }
    if sess.musickey.is_empty() {
        sess.musickey = crate::credentials::get("qq_musickey").unwrap_or_default();
    }
    if sess.encrypt_uin.is_empty() {
        sess.encrypt_uin = db_euin;
    }
    if sess.nickname.is_empty() {
        sess.nickname = db_nick;
    }
    if !sess.is_valid() {
        return None;
    }
    sess.login_type = QqSession::infer_login_type(sess.login_type, &sess.musickey);
    *SESSION_CACHE.lock().unwrap() = Some(sess.clone());
    Some(sess)
}

pub(crate) fn persist_qq_session(state: &AppState, sess: &QqSession) -> Result<(), String> {
    let raw = serde_json::to_string(sess).map_err(|e| e.to_string())?;
    crate::credentials::set("qq_session", &raw)?;
    crate::credentials::set("qq_musickey", &sess.musickey)?;
    {
        let conn = state.db.lock();
        db::set_setting(&conn, "qq_musicid", &sess.musicid);
        if !sess.encrypt_uin.is_empty() {
            db::set_setting(&conn, "qq_encrypt_uin", &sess.encrypt_uin);
        }
        if !sess.nickname.is_empty() {
            db::set_setting(&conn, "qq_nickname", &sess.nickname);
        }
        let _ = db::set_setting(&conn, "qq_wx_refresh_token", "");
    }
    *SESSION_CACHE.lock().unwrap() = Some(sess.clone());
    Ok(())
}

pub(crate) fn save_qq_credential(
    state: &AppState,
    r: &crate::qq::QqQrCheck,
) -> Result<(), String> {
    if r.status != "success" {
        return Ok(());
    }
    let sess = if let Some(s) = &r.session {
        let mut s = s.clone();
        if s.nickname.is_empty() {
            if let Some(nick) = &r.nickname {
                s.nickname = nick.clone();
            }
        }
        Some(s)
    } else if let (Some(musicid), Some(musickey)) = (&r.musicid, &r.musickey) {
        Some(QqSession {
            musicid: musicid.clone(),
            musickey: musickey.clone(),
            login_type: QqSession::infer_login_type(0, musickey),
            refresh_token: r.refresh_token.clone().unwrap_or_default(),
            musickey_create_time: crate::qq::now_secs(),
            key_expires_in: QqSession::DEFAULT_KEY_EXPIRES_IN,
            encrypt_uin: r.encrypt_uin.clone().unwrap_or_default(),
            nickname: r.nickname.clone().unwrap_or_default(),
            ..Default::default()
        })
    } else {
        None
    };

    if let Some(s) = sess {
        let _write = SESSION_WRITE.lock().unwrap();
        QQ_SESSION_GEN.fetch_add(1, Ordering::SeqCst);
        persist_qq_session(state, &s).map_err(|e| {
            crate::i18n::pick(
                format!("登录成功但凭据保存失败: {e}"),
                format!("Signed in, but failed to save credentials: {e}"),
            )
        })?;
    }
    Ok(())
}

pub(crate) fn clear_qq_session(
    app: Option<&AppHandle>,
    state: &AppState,
    emit_expired: bool,
) -> Result<(), String> {
    let _write = SESSION_WRITE.lock().unwrap();
    clear_locked(app, state, emit_expired)
}

pub(crate) fn clear_qq_if_current(
    app: Option<&AppHandle>,
    state: &AppState,
    generation: u64,
    emit: bool,
) -> bool {
    let _write = SESSION_WRITE.lock().unwrap();
    if QQ_SESSION_GEN.load(Ordering::SeqCst) != generation {
        return false;
    }
    clear_locked(app, state, emit).is_ok()
}

fn clear_locked(
    app: Option<&AppHandle>,
    state: &AppState,
    emit_expired: bool,
) -> Result<(), String> {
    QQ_SESSION_GEN.fetch_add(1, Ordering::SeqCst);
    *SESSION_CACHE.lock().unwrap() = None;
    let cleared =
        crate::credentials::clear("qq_session").and(crate::credentials::clear("qq_musickey"));
    {
        let conn = state.db.lock();
        db::set_setting(&conn, "qq_musicid", "");
        db::set_setting(&conn, "qq_encrypt_uin", "");
        db::set_setting(&conn, "qq_nickname", "");
        db::set_setting(&conn, "qq_wx_refresh_token", "");
    }
    if emit_expired {
        if let Some(h) = app {
            let _ = h.emit("qq://session-expired", json!({}));
        }
    }
    cleared
}

pub(crate) fn refresh_qq_session_locked(
    app: Option<&AppHandle>,
    state: &AppState,
    expected_old_key: Option<&str>,
    clear_on_unrecoverable: bool,
) -> Result<QqSession, RefreshError> {
    let _guard = REFRESH_LOCK.lock().unwrap();
    let (gen, cur) = session_snapshot(state);
    let Some(cur) = cur else {
        return Err(RefreshError::MissingRefreshToken);
    };
    let now = crate::qq::now_secs();
    if let Some(old_key) = expected_old_key {
        if cur.musickey != old_key && !cur.is_expired_at(now) {
            return Ok(cur);
        }
    }
    let result = crate::qq::refresh_session(&cur);
    let _write = SESSION_WRITE.lock().unwrap();
    if QQ_SESSION_GEN.load(Ordering::SeqCst) != gen {
        return load_locked(state).ok_or(RefreshError::MissingRefreshToken);
    }
    match result {
        Ok(fresh) => {
            QQ_SESSION_GEN.fetch_add(1, Ordering::SeqCst);
            if let Err(e) = persist_qq_session(state, &fresh) {
                eprintln!("[qq] 续期成功但保存凭据失败: {e}");
            } else {
                eprintln!(
                    "[qq] 登录凭证自动续期成功（musicid={}, login_type={}, ttl={}s）",
                    fresh.musicid, fresh.login_type, fresh.key_expires_in
                );
            }
            Ok(fresh)
        }
        Err(err) => {
            if clear_on_unrecoverable
                && matches!(
                    err,
                    RefreshError::AuthExpired(_, _) | RefreshError::MissingRefreshToken
                )
            {
                eprintln!("[qq] 登录态已过期且无法自动续期（{err:?}），需重新扫码");
                if let Err(e) = clear_locked(app, state, true) {
                    eprintln!("[qq] {e}");
                }
            } else {
                eprintln!("[qq] 登录凭证续期未通过（保留本地凭据待下次重试）：{err:?}");
            }
            Err(err)
        }
    }
}

pub(crate) fn maybe_spawn_proactive_refresh(app: AppHandle, old_musickey: String) {
    if PROACTIVE_IN_FLIGHT
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(move || {
        struct ResetGuard;
        impl Drop for ResetGuard {
            fn drop(&mut self) {
                PROACTIVE_IN_FLIGHT.store(false, Ordering::SeqCst);
            }
        }
        let _reset = ResetGuard;
        let state = app.state::<AppState>();
        let _ = refresh_qq_session_locked(Some(&app), &state, Some(&old_musickey), false);
    });
}

/// 启动常驻后台保活线程：启动延迟 8 秒首检，此后每 6 小时巡检一次。
pub fn spawn_qq_keepalive(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        loop {
            {
                let state = app.state::<AppState>();
                if let Some(sess) = load_qq_session(&state) {
                    let now = crate::qq::now_secs();
                    if sess.needs_proactive_refresh(now) {
                        let _ = refresh_qq_session_locked(
                            Some(&app),
                            &state,
                            Some(&sess.musickey),
                            false,
                        );
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(6 * 3600));
        }
    });
}

fn qq_credential_fresh(app: &AppHandle) -> Result<(String, String), String> {
    let state = app.state::<AppState>();
    let sess = load_qq_session(&state).ok_or_else(not_logged_in_err)?;
    let now = crate::qq::now_secs();
    if sess.is_expired_at(now) && sess.can_refresh() {
        if let Ok(fresh) =
            refresh_qq_session_locked(Some(app), &state, Some(&sess.musickey), false)
        {
            return Ok((fresh.musicid, fresh.musickey));
        }
    } else if sess.needs_proactive_refresh(now) {
        maybe_spawn_proactive_refresh(app.clone(), sess.musickey.clone());
    }
    Ok((sess.musicid, sess.musickey))
}

pub(crate) fn qq_with_auto_refresh<T, F>(app: &AppHandle, mut op: F) -> Result<T, String>
where
    F: FnMut(&str, &str) -> Result<T, String>,
{
    let (musicid, musickey) = qq_credential_fresh(app)?;
    match op(&musicid, &musickey) {
        Ok(v) => Ok(v),
        Err(e) if crate::qq::is_session_expired_err(&e) => {
            let state = app.state::<AppState>();
            match refresh_qq_session_locked(Some(app), &state, Some(&musickey), true) {
                Ok(fresh) => op(&fresh.musicid, &fresh.musickey),
                Err(_) => Err(e),
            }
        }
        Err(other) => Err(other),
    }
}
