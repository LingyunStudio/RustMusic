//! 应用初始化与后端事件总线桥接（播放事件监听、挂起恢复增量同步、首屏数据加载）。
import type { StoreApi } from "zustand";
import { api, currentPlayRequestId, listenEvent, type ListenerUnbind } from "../../api";
import { detectSystemLang, normalizeLanguagePref, setLanguagePref, tr } from "../../i18n";
import { loadSkin } from "../../skins";
import { loadAccent, loadTheme, loadUiTheme } from "../../theme";
import type { PlayState, ScanState } from "../../types";
import type { Store } from "../contract";
import { compactBridge } from "../compact";
import { initMenubarLyrics } from "../menubar";
import { PLATFORM } from "../../platform";
import { persistPlaySession, transportMode } from "../playSession";
import { trimPlaylistEntries } from "../playlistCache";
import { initTaskbarLyrics } from "../taskbar";
import { pushDesktopLyrics, resetDesktopLyricsFrame } from "../util";
import {
  applyPlayState,
  pullPlayState,
  setupEnginePreload,
  type GetFn,
  type SetFn,
} from "./playStateSync";
import { restoreColdPlaySession, setupSessionPersistence } from "./sessionRestore";

let unbinds: ListenerUnbind[] = [];
/** 最近一次收到引擎进度帧的时间（看门狗判断引擎是否静默用） */
let lastPosEventAt = 0;
/** init 单例：React StrictMode 双挂载 / 并发调用时只注册一次事件监听 */
let initPromise: Promise<void> | null = null;
/** pos 自愈拉快照的冷却时间戳（getPlayState 持续失败时避免逐帧 IPC 放大） */
let lastSelfHealPullAt = 0;
/** 播放中的音频下载失败（player://download-failed）：紧随其后的 ended 不再视为自然播完 */
type DownloadFailure = { error: string; wasStreaming: boolean; requestId: number; seq: number };
let pendingDownloadFail: DownloadFailure | null = null;
/** 音质回退提示去重：同一曲目+同一文案 20s 内只弹一次 */
let lastQualityToastKey = "";
let lastQualityToastAt = 0;
/** 主窗从托盘挂起恢复时的增量同步版本号 */
let lastLibraryRev: number | null = 0;
let lastRecentRev: number | null = 0;
let resumeDeferredTimer: ReturnType<typeof setTimeout> | null = null;

export function runStoreInit(set: SetFn, get: GetFn, store: StoreApi<Store>): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (initMenubarLyrics()) set({ menubarLyricsOn: true });
    if (PLATFORM === "windows") {
      if (initTaskbarLyrics()) set({ taskbarLyricsOn: true });
      const publish = (s: Store) => void api.taskbarTransport(transportMode(s)).catch(() => {});
      publish(get());
      unbinds.push(store.subscribe((s, prev) => {
        if (transportMode(s) !== transportMode(prev)) publish(s);
      }));
    }
    if (localStorage.getItem("rustmusic.miniPlayer") === "1") {
      get().setMiniPlayer(true);
    }

    unbinds.push(setupEnginePreload(get, store));
    unbinds.push(store.subscribe((s, prev) => {
      if (prev.view !== "playlist" || (s.view === "playlist" && s.viewParam === prev.viewParam)) return;
      const playlists = trimPlaylistEntries(s.playlists, s.view === "playlist" ? s.viewParam : null);
      if (playlists !== s.playlists) set({ playlists });
    }));

    unbinds.push(
      await listenEvent<PlayState>("player://state", (p) => applyPlayState(set, get, p)),
    );

    unbinds.push(
      await listenEvent<{ pos: number; dur: number }>("player://pos", (p) => {
        lastPosEventAt = Date.now();
        if (get().scrubbing) return;
        if (!get().playing && get().current) set({ playing: true });
        if (!get().current && Date.now() - lastSelfHealPullAt > 2000) {
          lastSelfHealPullAt = Date.now();
          pullPlayState(set, get);
        }
        set({ pos: p.pos, dur: p.dur > 0 ? p.dur : get().dur });
        pushDesktopLyrics(get());
      }),
    );

    const handlePlayerEnded = (event?: { seq?: number }) => {
      const s = get();
      if (s.loadingTrack || (event?.seq != null && event.seq !== s.playSeq)) return;
      if (s.sleepStopAfterTrack) {
        set({ sleepStopAfterTrack: false });
        api.stop().catch(() => {});
        set({ playing: false, pos: 0 });
        get().toast(tr("定时停止：当前歌曲已播完", "Sleep timer: stopped after track"), "info");
        return;
      }
      if (s.sleepStopAfterQueue) {
        s.bumpSleepQueueCount();
        const reached =
          s.sleepQueueReached() ||
          s.repeat === "one" ||
          (!s.shuffle && s.qIndex >= s.queue.length - 1);
        if (reached) {
          set({ sleepStopAfterQueue: false });
          api.stop().catch(() => {});
          set({ playing: false, pos: 0 });
          get().toast(tr("定时停止：列表已播完", "Sleep timer: stopped after queue"), "info");
          return;
        }
      }
      const failure = pendingDownloadFail;
      pendingDownloadFail = null;
      if (failure && failure.seq === s.playSeq && failure.requestId === currentPlayRequestId()) {
        get().reportPlaybackFailure(failure.error);
        return;
      }
      get().next(true, true);
    };

    const handleDownloadFailed = (p: DownloadFailure) => {
      if (p.requestId !== currentPlayRequestId() || p.seq < get().playSeq) return;
      pendingDownloadFail = p.wasStreaming ? p : null;
      if (!p.wasStreaming) get().reportPlaybackFailure(p.error);
    };
    const handleSleepEnded = () => {
      pendingDownloadFail = null;
      if (get().sleepAt != null) {
        set({ sleepAt: null, playing: false, pos: 0 });
        get().toast(tr("定时时间到，已停止播放", "Sleep timer ended, playback stopped"), "info");
      }
    };

    const compact = compactBridge(store);
    unbinds.push(compact.close);
    unbinds.push(await listenEvent("compact://closed", compact.close));
    unbinds.push(await listenEvent<string>("compact://error", (error) => get().toast(error, "error")));

    const replayWakeEvents = async () => {
      try {
        const queued = await api.drainWakeEvents();
        for (const [ev, payload] of queued) {
          if (ev === "player://download-failed") {
            handleDownloadFailed(payload as DownloadFailure);
          } else if (ev === "player://ended") {
            handlePlayerEnded(payload as { seq?: number });
          } else if (ev === "player://sleep-ended") {
            handleSleepEnded();
          } else if (ev === "media://control") {
            const p = payload as { action: string; value?: number };
            if (p?.action) compact.control(p.action, p.value);
          }
        }
      } catch {
        // 忽略
      }
    };

    unbinds.push(await listenEvent("player://ended", handlePlayerEnded));
    unbinds.push(
      await listenEvent<DownloadFailure>(
        "player://download-failed",
        handleDownloadFailed,
      ),
    );
    unbinds.push(await listenEvent("player://sleep-ended", handleSleepEnded));

    unbinds.push(
      await listenEvent<{ reason: string }>("player://exclusive-fallback", (p) => {
        get().toast(
          tr(
            `WASAPI 独占模式不可用，已自动回退普通模式：${p.reason}`,
            `WASAPI exclusive mode unavailable, fell back to shared mode: ${p.reason}`,
          ),
          "error",
        );
      }),
    );

    unbinds.push(
      await listenEvent<{ message: string }>("player://quality-fallback", (p) => {
        const cur = get().current;
        const curId = cur?.nid ?? cur?.qid ?? cur?.kgid ?? cur?.id ?? "";
        const key = `${cur?.kind ?? ""}:${curId}:${p.message}`;
        const now = Date.now();
        if (key === lastQualityToastKey && now - lastQualityToastAt < 20_000) return;
        lastQualityToastKey = key;
        lastQualityToastAt = now;
        get().toast(p.message, "info");
      }),
    );

    const watchdogId = window.setInterval(() => {
      if (!get().playing || Date.now() - lastPosEventAt < 3000) return;
      pullPlayState(set, get);
    }, 5000);
    unbinds.push(() => window.clearInterval(watchdogId));

    unbinds.push(
      await listenEvent("dlyrics://ready", () => {
        resetDesktopLyricsFrame();
        pushDesktopLyrics(get());
      }),
    );

    const syncDesktopLyricsOpen = () => {
      return api
        .desktopLyricsIsOpen()
        .then((open) => {
          const cur = get().desktopLyricsOn;
          if (!open && cur) {
            set({ desktopLyricsOn: false, desktopLyricsLock: false });
          } else if (open && !cur) {
            set({ desktopLyricsOn: true });
          }
        })
        .catch(() => {});
    };
    syncDesktopLyricsOpen();

    // 可见性变化和挂起恢复可能在同一次显示中先后触发，合并尚未完成的 IPC。
    let wakeSync: Promise<void> | null = null;
    const syncOnWake = () => {
      if (wakeSync) return wakeSync;
      const request = pullPlayState(set, get);
      wakeSync = request;
      void syncDesktopLyricsOpen();
      void request.finally(() => {
        if (wakeSync === request) wakeSync = null;
      });
      return request;
    };
    let paintReadyRaf1 = 0;
    let paintReadyRaf2 = 0;
    const cancelPaintReady = () => {
      if (paintReadyRaf1) cancelAnimationFrame(paintReadyRaf1);
      if (paintReadyRaf2) cancelAnimationFrame(paintReadyRaf2);
      paintReadyRaf1 = 0;
      paintReadyRaf2 = 0;
    };
    const onDocVis = () => {
      if (!document.hidden) {
        void syncOnWake().then(replayWakeEvents);
        cancelPaintReady();
        paintReadyRaf1 = requestAnimationFrame(() => {
          paintReadyRaf1 = 0;
          paintReadyRaf2 = requestAnimationFrame(() => {
            paintReadyRaf2 = 0;
            if (!document.hidden) api.mainPaintReady().catch(() => {});
          });
        });
      } else {
        wakeSync = null;
        if (get().ready) persistPlaySession(get());
        cancelPaintReady();
        if (resumeDeferredTimer) {
          clearTimeout(resumeDeferredTimer);
          resumeDeferredTimer = null;
        }
      }
    };
    document.addEventListener("visibilitychange", onDocVis);
    unbinds.push(() => {
      cancelPaintReady();
      if (resumeDeferredTimer) {
        clearTimeout(resumeDeferredTimer);
        resumeDeferredTimer = null;
      }
      document.removeEventListener("visibilitychange", onDocVis);
    });

    unbinds.push(
      await listenEvent("dlyrics://opened", () =>
        set({ desktopLyricsOn: true, desktopLyricsLock: false }),
      ),
    );
    unbinds.push(
      await listenEvent("dlyrics://closed", () =>
        set({ desktopLyricsOn: false, desktopLyricsLock: false }),
      ),
    );
    unbinds.push(
      await listenEvent<{ locked: boolean }>("dlyrics://lock", (p) =>
        set({ desktopLyricsLock: p.locked }),
      ),
    );

    unbinds.push(
      await listenEvent("qq://session-expired", () => {
        if (get().qqLoggedIn) get().qqSetLogin(false, "");
      }),
    );

    unbinds.push(
      await listenEvent<{
        visible?: boolean;
        volume?: number;
        locked?: boolean;
        libraryRev?: number;
        recentRev?: number;
      } | null>("webview://resumed", (payload) => {
        if (payload?.volume != null) get().applyMediaControl("volume_sync", payload.volume);
        if (payload?.locked != null) set({ desktopLyricsLock: payload.locked });
        const visible = payload?.visible ?? !document.hidden;
        if (get().sleepAt != null && Date.now() >= get().sleepAt!) {
          set({ sleepAt: null });
        }
        void syncOnWake().then(replayWakeEvents);
        if (!visible) return;
        const s = get();
        const libRev = payload?.libraryRev;
        const recRev = payload?.recentRev;
        const libChanged = libRev == null || libRev !== lastLibraryRev;
        if (libChanged) {
          if (libRev != null) lastLibraryRev = libRev;
          s.refreshTracks();
          s.refreshFolders();
        }
        if (recRev == null || recRev !== lastRecentRev) {
          if (recRev != null) lastRecentRev = recRev;
          s.refreshRecentOnline();
        }
        if (s.scan.active || libChanged) {
          api
            .getScanState()
            .then((scan) => {
              const curScan = get().scan;
              if (
                curScan.active !== scan.active ||
                curScan.done !== scan.done ||
                curScan.total !== scan.total
              ) {
                set({ scan });
              }
            })
            .catch(() => {});
        }
        if (s.download != null) set({ download: null });
        if (resumeDeferredTimer) clearTimeout(resumeDeferredTimer);
        resumeDeferredTimer = setTimeout(() => {
          resumeDeferredTimer = null;
          if (document.hidden) return;
          const cur = get();
          if (cur.qqLoggedIn) cur.qqRefreshStatus();
          if (cur.view === "settings") cur.refreshCacheBytes();
        }, 1500);
      }),
    );

    unbinds.push(
      await listenEvent<{ action: string; value?: number }>("media://control", (p) =>
        compact.control(p.action, p.value),
      ),
    );

    unbinds.push(
      await listenEvent("library://changed", () => {
        get().refreshTracks();
        get().refreshFolders();
      }),
    );

    let lastScanKey = "";
    let lastScanAt = 0;
    let scanTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingScan: ScanState | null = null;
    const commitScan = (p: ScanState) => {
      const key = `${p.active ? 1 : 0}:${p.done}/${p.total}`;
      if (key !== lastScanKey) {
        lastScanKey = key;
        lastScanAt = performance.now();
        set({ scan: p });
      }
    };
    unbinds.push(
      await listenEvent<ScanState>("scan://progress", (p) => {
        const wasActive = get().scan.active;
        const flipped = wasActive !== p.active;
        if (flipped) {
          if (scanTimer) {
            clearTimeout(scanTimer);
            scanTimer = null;
          }
          pendingScan = null;
          commitScan(p);
        } else if (p.active) {
          const elapsed = performance.now() - lastScanAt;
          if (elapsed >= 150) {
            if (scanTimer) {
              clearTimeout(scanTimer);
              scanTimer = null;
            }
            pendingScan = null;
            commitScan(p);
          } else {
            pendingScan = p;
            if (!scanTimer) {
              scanTimer = setTimeout(() => {
                scanTimer = null;
                if (pendingScan) {
                  const next = pendingScan;
                  pendingScan = null;
                  commitScan(next);
                }
              }, 150 - elapsed);
            }
          }
        }
        // library://changed is emitted after the final commit and owns the refresh.
      }),
    );
    unbinds.push(() => {
      if (scanTimer) {
        clearTimeout(scanTimer);
        scanTimer = null;
      }
    });

    unbinds.push(
      await listenEvent<{
        url: string;
        title?: string;
        pct?: number;
        done?: boolean;
        error?: string;
        received?: number;
        total?: number;
      }>("download://progress", (p) => {
        if (p.error) {
          set({ download: null });
          get().toast(tr(`音源下载失败：${p.error}`, `Stream download failed: ${p.error}`), "error");
          return;
        }
        if (p.done) {
          set({ download: null });
          return;
        }
        const title = p.title || p.url.split("/").pop() || p.url;
        const pct = p.pct ?? 0;
        const cur = get().download;
        if (!cur || cur.title !== title || cur.pct !== pct) {
          set({ download: { title, pct } });
        }
      }),
    );

    try {
      const [
        settings,
        tracks,
        folders,
        playlists,
        sources,
        manualLibrary,
        manualLiked,
      ] = await Promise.all([
        api.getSettings(),
        api.listTracks(),
        api.listFolders(),
        api.listPlaylists(),
        api.listSources(),
        api.getManualOrder("library").catch(() => ({} as Record<string, number>)),
        api.getManualOrder("liked").catch(() => ({} as Record<string, number>)),
      ]);
      const langPref = normalizeLanguagePref(settings.language);
      setLanguagePref(langPref);
      if (langPref === "auto") {
        api.syncSystemLang(detectSystemLang()).catch(() => {});
      }
      const [neteaseStatus, qqStatus, biliStatus, kugouStatus] = await Promise.all([
        api.neteaseStatus().catch(() => ({ loggedIn: false, nickname: "" })),
        api.qqStatus().catch(() => ({ loggedIn: false, nickname: "" })),
        api.biliStatus().catch(() => ({ loggedIn: false, nickname: "" })),
        api.kugouStatus().catch(() => ({ loggedIn: false, nickname: "" })),
      ]);
      set({
        theme: loadTheme(),
        uiTheme: loadUiTheme(),
        accent: loadAccent(),
        skin: loadSkin(),
        volume: settings.volume,
        speed: settings.speed,
        eqGains: settings.eqGains,
        eqEnabled: settings.eqEnabled,
        eqPreamp: settings.eqPreamp ?? 0,
        eqAntiClip: settings.eqAntiClip ?? true,
        replayGain: settings.replayGain ?? false,
        pitchPreserve: settings.pitchPreserve ?? true,
        tracks,
        folders,
        playlists,
        sources,
        manualOrder: { library: manualLibrary, liked: manualLiked },
        manualOrderLoaded: { library: true, liked: true },
        neteaseLoggedIn: neteaseStatus.loggedIn,
        neteaseNickname: neteaseStatus.nickname,
        qqLoggedIn: qqStatus.loggedIn,
        qqNickname: qqStatus.nickname,
        biliLoggedIn: biliStatus.loggedIn,
        biliNickname: biliStatus.nickname,
        kugouLoggedIn: kugouStatus.loggedIn,
        kugouNickname: kugouStatus.nickname,
        quality: settings.quality,
        qualities: {
          netease: settings.qualityNetease,
          qq: settings.qualityQq,
          kugou: settings.qualityKugou,
        },
        closeAction: settings.closeAction ?? "tray",
        language: langPref,
        proxyMode:
          settings.proxyMode === "custom" || settings.proxyMode === "direct"
            ? settings.proxyMode
            : "auto",
        proxyUrl: settings.proxyUrl ?? "",
        autoUpdate: settings.autoUpdate ?? true,
        wasapiExclusive: settings.wasapiExclusive ?? false,
        cacheLimit: settings.cacheLimit ?? 2 * 1024 * 1024 * 1024,
      });
      get().refreshCacheBytes();
      if (neteaseStatus.loggedIn) get().neteaseSyncLikes();
      get().refreshLikedOnline();
      get().refreshRecentOnline();

      const livePlay = await api.getPlayState().catch(() => null);
      if (livePlay) {
        applyPlayState(set, get, livePlay, livePlay.pos);
      } else if (!get().current && !get().queue.length) {
        restoreColdPlaySession(set, get, tracks, sources);
      }
      if (PLATFORM === "windows") void pushDesktopLyrics(get());

      unbinds.push(...setupSessionPersistence(set, get, store));
      set({ ready: true });
    } catch (e) {
      set({ ready: true });
      get().toast(tr(`初始化失败：${e}`, `Initialization failed: ${e}`), "error");
    }
  })();
  return initPromise;
}
