//! UI/应用域：视图导航、提示、主题皮肤、桌面歌词、全局初始化（事件注册）。
import { create } from "zustand";
import type { StateCreator } from "zustand";
import { api, listenEvent, type ListenerUnbind } from "../api";
import {
  ACCENTS,
  applyAccent,
  applyTheme,
  loadAccent,
  loadUiTheme,
  saveUiTheme,
  applyUiTheme,
  type UiTheme,
  loadTheme,
  saveAccent,
  saveTheme,
  loadDesktopLyricsColors,
  saveDesktopLyricsColors,
  type DesktopLyricsColors,
} from "../theme";
import { applySkin, loadSkin, pruneSkinUriCache, saveSkin } from "../skins";
import { normalizeDirPath } from "../utils/libraryFolders";
import { loadFxPref, saveFxPref } from "../fx";
import { detectSystemLang, normalizeLanguagePref, setLanguagePref, tr } from "../i18n";
import type { PlayState, QueueItem, RepeatMode, ScanState } from "../types";
import type { Store } from "./contract";
import { initMenubarLyrics, setMenubarLyricsEnabled, syncMenubarLyrics } from "./menubar";
import { initTaskbarLyrics, setTaskbarLyricsEnabled, syncTaskbarLyrics } from "./taskbar";
import {
  buildShuffleOrder,
  markColdRestoredSession,
  peekNextIdx,
  persistPlaySession,
  PLAY_SESSION_STORAGE_KEY,
} from "./playerSlice";
import { useStore } from ".";
import { pushDesktopLyrics, resetDesktopLyricsFrame, scheduleMemoryTrim } from "./util";

type SetFn = (partial: Partial<Store> | ((s: Store) => Partial<Store>)) => void;
type GetFn = () => Store;

type Fields = Pick<
  Store,
  | "ready"
  | "view"
  | "viewParam"
  | "activeFolderKey"
  | "libraryFolderKey"
  | "libraryFolderRailOpen"
  | "detailName"
  | "detailSource"
  | "viewHistory"
  | "onlineRec"
  | "onlineNav"
  | "lastKw"
  | "search"
  | "nowPlayingOpen"
  | "fullscreen"
  | "queueOpen"
  | "sidebarCollapsed"
  | "miniPlayer"
  | "scan"
  | "download"
  | "toasts"
  | "theme"
  | "uiTheme"
  | "accent"
  | "skin"
  | "fxAudio"
  | "setFxAudio"
  | "desktopLyricsOn"
  | "desktopLyricsLock"
  | "dlyricsColors"
  | "menubarLyricsOn"
  | "setMenubarLyrics"
  | "taskbarLyricsOn"
  | "setTaskbarLyrics"
  | "sourcesResult"
  | "sourcesTab"
  | "lyricsShowTrans"
  | "setLyricsShowTrans"
  | "lyricsFontScale"
  | "setLyricsFontScale"
  | "lyricOffsetMs"
  | "setLyricOffsetMs"
  | "init"
  | "toast"
  | "dismissToast"
  | "setView"
  | "openFolderView"
  | "setLibraryFolderKey"
  | "setLibraryFolderRailOpen"
  | "setOnlineRec"
  | "pushOnlineNav"
  | "popOnlineNav"
  | "clearOnlineNav"
  | "setLastKw"
  | "openDetailPage"
  | "popDetailPage"
  | "setSearch"
  | "setNowPlayingOpen"
  | "toggleFullscreen"
  | "setQueueOpen"
  | "setSidebarCollapsed"
  | "setMiniPlayer"
  | "setTheme"
  | "setUiTheme"
  | "setAccent"
  | "setSkin"
  | "openDesktopLyrics"
  | "closeDesktopLyrics"
  | "unlockDesktopLyrics"
  | "setDlyricsColors"
  | "setSourcesResult"
  | "setSourcesTab"
>;

/** 资料库选中目录持久化 key：切换页面或重启软件后恢复上次筛选的目录 */
const LIBRARY_FOLDER_KEY_STORAGE = "rustmusic.libraryFolderKey";

let toastSeq = 1;
let unbinds: ListenerUnbind[] = [];
/** 最近一次收到引擎进度帧的时间（看门狗判断引擎是否静默用） */
let lastPosEventAt = 0;
/** init 单例：React StrictMode 双挂载 / 并发调用时只注册一次事件监听 */
let initPromise: Promise<void> | null = null;
/** pos 自愈拉快照的冷却时间戳（getPlayState 持续失败时避免逐帧 IPC 放大） */
let lastSelfHealPullAt = 0;
/** 播放中的音频下载失败（player://download-failed）：紧随其后的
 *  player://ended 不再视为自然播完，而是计入连跳统计（issue#8-3） */
let pendingDownloadFail: string | null = null;
/** 音质回退提示去重：同一曲目+同一文案 20s 内只弹一次（issue#8-4） */
let lastQualityToastKey = "";
let lastQualityToastAt = 0;
/** 主窗从托盘挂起恢复时的增量同步版本号：无变更跳过全量曲库/最近播放 SQLite 查询 */
let lastLibraryRev: number | null = 0;
let lastRecentRev: number | null = 0;
let resumeDeferredTimer: ReturnType<typeof setTimeout> | null = null;

/** 应用后端播放状态：player://state 事件与挂起恢复后的主动拉取共用。
 *  posOverride：拉取快照自带进度时直接采用（事件路径由 isFreshStart 决定是否归零）。 */
function applyPlayState(set: SetFn, get: GetFn, p: PlayState, posOverride?: number) {
  const prev = get();
  const liked =
    p.kind === "track" && p.id != null
      ? prev.tracks.find((t) => t.id === p.id)?.liked ?? false
      : false;
  // seq 增加 = 换曲开播，进度归零；seq 不变 = 暂停/恢复，保留进度
  const isFreshStart =
    p.seq != null ? p.seq > prev.playSeq : p.playing && !prev.playing;
  // 同一首歌（挂起恢复的拉取/补发常如此）保持 current 引用不变，避免播放条闪烁
  const cur = prev.current;
  const sameTrack =
    cur != null &&
    cur.kind === p.kind &&
    cur.id === (p.id ?? null) &&
    cur.path === p.path &&
    cur.title === p.title &&
    cur.artist === p.artist &&
    cur.album === p.album &&
    cur.cover === p.cover &&
    cur.durationMs === p.durationMs &&
    cur.nid === (p.nid ?? null) &&
    cur.qid === (p.qid ?? null) &&
    cur.kgid === (p.kgid ?? null) &&
    cur.quality === (p.quality ?? null) &&
    cur.liked === liked;

  // 合并单次 set()：避免一次切歌触发最多 4 轮订阅重渲染
  set((s) => {
    const patch: Partial<Store> = {
      ...(p.seq != null ? { playSeq: p.seq } : {}),
      ...(sameTrack
        ? {}
        : {
            current: {
              id: p.id ?? null,
              kind: p.kind,
              path: p.path,
              title: p.title,
              artist: p.artist,
              album: p.album,
              cover: p.cover,
              durationMs: p.durationMs,
              nid: p.nid ?? null,
              qid: p.qid ?? null,
              kgid: p.kgid ?? null,
              quality: p.quality ?? null,
              liked,
            },
          }),
      playing: p.playing,
      dur: p.durationMs,
      pos: posOverride != null ? posOverride : isFreshStart ? 0 : s.pos,
    };

    if (isFreshStart && p.id != null && p.kind === "track") {
      const curItem = s.queue[s.qIndex];
      if (!(curItem?.kind === "track" && curItem.id === p.id)) {
        const qi = s.queue.findIndex((q) => q.kind === "track" && q.id === p.id);
        if (qi >= 0 && qi !== s.qIndex) {
          patch.qIndex = qi;
          if (s.upNextCount > 0 && qi > s.qIndex && qi <= s.qIndex + s.upNextCount) {
            patch.upNextCount = Math.max(0, s.upNextCount - (qi - s.qIndex));
          }
        }
      }
      const idx = s.tracks.findIndex((t) => t.id === p.id);
      if (idx >= 0) {
        const now = Math.floor(Date.now() / 1000);
        const nextTracks = s.tracks.slice();
        const t = nextTracks[idx];
        nextTracks[idx] = { ...t, lastPlayed: now, playCount: t.playCount + 1 };
        patch.tracks = nextTracks;
      }
    } else if (isFreshStart && p.kind !== "track") {
      // 在线缓存曲目后台预载自动续播时同步队列游标 qIndex
      const oid =
        p.kind === "netease" && p.nid != null
          ? p.nid
          : p.kind === "kugou"
            ? p.kgid
            : p.qid;
      if (oid != null) {
        const curItem = s.queue[s.qIndex];
        if (!(curItem?.kind === p.kind && String(curItem.id) === String(oid))) {
          const qi = s.queue.findIndex(
            (q) => q.kind === p.kind && String(q.id) === String(oid)
          );
          if (qi >= 0 && qi !== s.qIndex) {
            patch.qIndex = qi;
            if (s.upNextCount > 0 && qi > s.qIndex && qi <= s.qIndex + s.upNextCount) {
              patch.upNextCount = Math.max(0, s.upNextCount - (qi - s.qIndex));
            }
          }
        }
      }
    }
    return patch;
  });

  // 自动加载当前曲目的歌词（播放栏滚动展示用）
  const key =
    p.kind === "track" && p.id != null
      ? `track-${p.id}`
      : p.kind === "netease" && p.nid != null
        ? `net-${p.nid}`
        : p.kind === "qq" && p.qid != null
          ? `qq-${p.qid}`
          : p.kind === "kugou" && p.kgid != null
            ? `kug-${p.kgid}`
            : p.kind === "bilibili" && p.qid != null
              ? `bili-${p.qid}`
              : p.kind === "navidrome" && p.qid != null
                ? `nd-${p.qid}`
                : null;
  if (key) get().loadLyricsByKey(key);
  // 换曲开播：在线曲目更新“最近播放”
  if (isFreshStart && p.kind !== "track") get().refreshRecentOnline();
  // 播放/暂停/停止的即时同步：暂停后 pos 事件停发，
  // 不在这里推一帧的话桌面歌词会一直按旧 playing 状态外推
  pushDesktopLyrics(get());
}

/** 主动拉取后端播放状态快照（挂起恢复 / 引擎静默看门狗共用） */
function pullPlayState(set: SetFn, get: GetFn): Promise<void> {
  return api
    .getPlayState()
    .then((p) => {
      if (p) applyPlayState(set, get, p, p.pos);
      // 快照为空 = 引擎从未开播：纠正残留的“播放中”按钮状态
      else set({ playing: false });
    })
    .catch(() => {});
}

export const createUiSlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  ready: false,
  view: "library",
  viewParam: 0,
  activeFolderKey: "",
  libraryFolderKey: (() => {
    try {
      const raw = localStorage.getItem(LIBRARY_FOLDER_KEY_STORAGE);
      const norm = raw ? normalizeDirPath(raw) : "";
      return norm || null;
    } catch {
      return null;
    }
  })(),
  libraryFolderRailOpen: (() => {
    try {
      const v = localStorage.getItem("rustmusic.libraryFolderRailOpen");
      if (v === "1") return true;
      if (v === "0") return false;
    } catch {}
    return null;
  })(),
  detailName: "",
  // 歌手/专辑详情页的音源上下文：从哪个音源的曲目点进来，就把该源结果排在最前
  detailSource: null as "netease" | "qq" | "kugou" | null,
  viewHistory: [],
  onlineRec: { netease: null, qq: null, kugou: null },
  onlineNav: { netease: [], qq: [], kugou: [] },
  lastKw: { netease: "", qq: "", kugou: "" },
  search: "",
  nowPlayingOpen: false,
  fullscreen: false,
  queueOpen: false,
  sidebarCollapsed: (() => {
    try {
      if (typeof window !== "undefined" && window.innerWidth < 1040) return true;
      return localStorage.getItem("rustmusic.sidebarCollapsed") === "1";
    } catch {
      return false;
    }
  })(),
  miniPlayer: false,
  scan: { active: false, done: 0, total: 0 },
  download: null,
  toasts: [],
  lyrics: null,
  lyricsLoading: false,
  lyricsFor: null,
  sourcesResult: null,
  sourcesTab: "bilibili",
  desktopLyricsOn: false,
  desktopLyricsLock: false,
  menubarLyricsOn: false,
  taskbarLyricsOn: false,
  dlyricsColors: loadDesktopLyricsColors(),
  lyricsShowTrans:
    ((): boolean => {
      try {
        return localStorage.getItem("rustmusic.lyricsShowTrans") !== "0";
      } catch {
        return true;
      }
    })(),
  lyricsFontScale: (() => {
    const v = Number(localStorage.getItem("rustmusic.lyricsFontScale"));
    return Number.isFinite(v) && v >= 0.85 && v <= 1.4 ? v : 1;
  })(),
  lyricOffsetMs: (() => {
    try {
      const v = Number(localStorage.getItem("rustmusic.lyricOffsetMs"));
      return Number.isFinite(v) ? Math.max(-1000, Math.min(1000, Math.round(v))) : 0;
    } catch {
      return 0;
    }
  })(),
  theme: "light",
  uiTheme: "standard",
  accent: "amber",
  skin: "default",
  fxAudio: loadFxPref(),
  // ---------- 初始化 ----------

  async init() {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      // 菜单栏歌词开关恢复（localStorage）：开启时状态帧数据流即接入
      if (initMenubarLyrics()) set({ menubarLyricsOn: true });
      // 任务栏歌词开关恢复（Windows，localStorage）
      if (initTaskbarLyrics()) set({ taskbarLyricsOn: true });
      // 迷你模式开关恢复（localStorage）
      if (localStorage.getItem("rustmusic.miniPlayer") === "1") {
        get().setMiniPlayer(true);
      }

      // 引擎预载下一曲（仅本库曲目）：队列/模式/定时停止变化即重算并下发。
      // 自然播完由引擎直接续播（monitor 驱动），挂起期间也无缝连续；
      // 在线曲目取链需要前端，传 null 走原有唤醒编排路径
      let lastPreloadKey = "";
      let prevPreloadDeps: {
        queue: QueueItem[];
        qIndex: number;
        upNextCount: number;
        shuffleOrder: number[];
        repeat: RepeatMode;
        shuffle: boolean;
        unavailable: Record<string, string>;
        sleepStopAfterTrack: boolean;
        sleepStopAfterQueue: boolean;
        currentId: string | number | null;
        playSeq: number;
      } | null = null;
      const planPreload = () => {
        const st = get();
        const currentId = st.current ? `${st.current.kind}:${st.current.id}` : null;
        if (
          prevPreloadDeps &&
          prevPreloadDeps.queue === st.queue &&
          prevPreloadDeps.qIndex === st.qIndex &&
          prevPreloadDeps.upNextCount === st.upNextCount &&
          prevPreloadDeps.shuffleOrder === st.shuffleOrder &&
          prevPreloadDeps.repeat === st.repeat &&
          prevPreloadDeps.shuffle === st.shuffle &&
          prevPreloadDeps.unavailable === st.unavailable &&
          prevPreloadDeps.sleepStopAfterTrack === st.sleepStopAfterTrack &&
          prevPreloadDeps.sleepStopAfterQueue === st.sleepStopAfterQueue &&
          prevPreloadDeps.currentId === currentId &&
          prevPreloadDeps.playSeq === st.playSeq
        ) {
          return;
        }
        const seqChanged = prevPreloadDeps != null && prevPreloadDeps.playSeq !== st.playSeq;
        prevPreloadDeps = {
          queue: st.queue,
          qIndex: st.qIndex,
          upNextCount: st.upNextCount,
          shuffleOrder: st.shuffleOrder,
          repeat: st.repeat,
          shuffle: st.shuffle,
          unavailable: st.unavailable,
          sleepStopAfterTrack: st.sleepStopAfterTrack,
          sleepStopAfterQueue: st.sleepStopAfterQueue,
          currentId,
          playSeq: st.playSeq,
        };
        const item =
          !st.sleepStopAfterTrack && !st.sleepStopAfterQueue
            ? peekNextIdx(st, true, false)
            : null;
        const nextEntry = item != null ? st.queue[item] : null;
        let payload: Parameters<typeof api.enginePreloadNext>[0] = null;
        if (nextEntry?.kind === "track") {
          payload = { kind: "track", id: nextEntry.id as number };
        } else if (nextEntry?.kind === "netease") {
          const t = st.neteaseCache[nextEntry.id as number];
          if (t) {
            payload = {
              kind: "netease",
              onlineId: String(t.id),
              title: t.name,
              artist: t.ar.map((a) => a.name).join(" / "),
              album: t.al?.name ?? "",
              cover: t.al?.picUrl ?? "",
              durationMs: t.dt,
            };
          }
        } else if (nextEntry?.kind === "qq") {
          const t = st.qqCache[nextEntry.id as string];
          if (t) {
            payload = {
              kind: "qq",
              onlineId: t.id,
              title: t.name,
              artist: t.singer,
              album: t.album,
              cover: t.albumMid
                ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${t.albumMid}.jpg`
                : "",
              durationMs: t.durationMs,
            };
          }
        } else if (nextEntry?.kind === "kugou") {
          const t = st.kugouCache[nextEntry.id as string];
          if (t) {
            payload = {
              kind: "kugou",
              onlineId: t.id,
              title: t.name,
              artist: t.singer,
              album: t.album,
              cover: t.cover,
              durationMs: t.durationMs,
            };
          }
        } else if (nextEntry?.kind === "bilibili") {
          const t = st.biliCache[nextEntry.id as string];
          if (t) {
            payload = {
              kind: "bilibili",
              onlineId: t.rid,
              title: t.title,
              artist: t.artist,
              album: t.album,
              cover: t.cover,
              durationMs: t.durationMs,
            };
          }
        } else if (nextEntry?.kind === "navidrome") {
          const t = st.ndCache[nextEntry.id as string];
          if (t) {
            payload = {
              kind: "navidrome",
              onlineId: nextEntry.id as string,
              title: t.title,
              artist: t.artist,
              album: t.album,
              cover: t.cover,
              durationMs: t.durationMs,
            };
          }
        }
        const key = payload
          ? `${payload.kind}:${payload.id ?? payload.onlineId ?? ""}`
          : "";
        // 单曲循环下后端每次自然播完会消费一次性 preload，playSeq 递增时必须重新下发
        if (key === lastPreloadKey && !(seqChanged && st.repeat === "one" && payload != null)) return;
        lastPreloadKey = key;
        void api.enginePreloadNext(payload).catch(() => {});
      };
      planPreload();
      unbinds.push(useStore.subscribe(planPreload));
    unbinds.push(
      await listenEvent<PlayState>("player://state", (p) => applyPlayState(set, get, p))
    );

    unbinds.push(
      await listenEvent<{ pos: number; dur: number }>("player://pos", (p) => {
        lastPosEventAt = Date.now();
        // 拖动进度条期间不回写事件进度，避免位置抖动
        if (get().scrubbing) return;
        // 自愈：引擎只在播放中发 pos 事件。UI 的 playing 若与此不符
        // （在线切歌失败等路径误改），以引擎为准纠正。
        // 没有当前曲目时忽略：空引擎的 pos 帧（旧版 resync 补发）会把
        // 按钮误置为“播放中”
        if (!get().playing && get().current) set({ playing: true });
        // 有进度帧却没有当前曲目（状态事件丢失的窗口期）：拉权威快照补齐，
        // 否则表现为“在播但界面不知道在播什么”。2s 冷却：拉取持续失败时
        // 不逐帧放大 IPC
        if (!get().current && Date.now() - lastSelfHealPullAt > 2000) {
          lastSelfHealPullAt = Date.now();
          pullPlayState(set, get);
        }
        set({ pos: p.pos, dur: p.dur > 0 ? p.dur : get().dur });
        // 桌面歌词跟随（250ms 一帧，歌词窗口自行插值当前行）
        pushDesktopLyrics(get());
      })
    );

    const handlePlayerEnded = () => {
      const s = get();
      // 睡眠定时“播完当前曲停止”：一次性消费
      if (s.sleepStopAfterTrack) {
        set({ sleepStopAfterTrack: false });
        api.stop().catch(() => {});
        set({ playing: false, pos: 0 });
        get().toast(tr("定时停止：当前歌曲已播完", "Sleep timer: stopped after track"), "info");
        return;
      }
      // 睡眠定时“播完列表停止”：按已播计数判定——随机播放不按序到尾、
      // 自动续页会追加队列，按位置判定可能永不触发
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
      // 音频下载失败导致的"播完"：按播放失败处理（计入连跳与熔断），
      // 避免断网时"取链→下载失败→跳下一首"无限循环刷屏（issue#8-3）
      if (pendingDownloadFail) {
        const msg = pendingDownloadFail;
        pendingDownloadFail = null;
        get().reportPlaybackFailure(msg);
        return;
      }
      get().next(true, true);
    };

    const handleDownloadFailed = (p: { error: string; wasStreaming?: boolean }) => {
      if (p.wasStreaming) {
        pendingDownloadFail = p.error;
      } else {
        pendingDownloadFail = null;
        get().reportPlaybackFailure(p.error);
      }
    };

    const handleSleepEnded = () => {
      if (get().sleepAt != null) {
        set({ sleepAt: null, playing: false, pos: 0 });
        get().toast(tr("定时时间到，已停止播放", "Sleep timer ended, playback stopped"), "info");
      }
    };

    const replayWakeEvents = async () => {
      try {
        const queued = await api.drainWakeEvents();
        for (const [ev, payload] of queued) {
          if (ev === "player://download-failed") {
            handleDownloadFailed(payload as { error: string; wasStreaming?: boolean });
          } else if (ev === "player://ended") {
            handlePlayerEnded();
          } else if (ev === "player://sleep-ended") {
            handleSleepEnded();
          } else if (ev === "media://control") {
            const p = payload as { action: string; value?: number };
            if (p?.action) get().applyMediaControl(p.action, p.value);
          }
        }
      } catch {
        // 忽略
      }
    };

    unbinds.push(await listenEvent("player://ended", handlePlayerEnded));

    // 播放中的音频下载失败：
    // - 已开始边下边播（wasStreaming=true）：紧随其后的 ended 事件会消费 pendingDownloadFail；
    // - 尚未起播即下载失败（wasStreaming=false）：不会有 ended，立刻走失败上报，避免毒害下一首健康歌曲
    unbinds.push(
      await listenEvent<{ error: string; wasStreaming?: boolean }>(
        "player://download-failed",
        handleDownloadFailed
      )
    );

    // 后端睡眠定时到期：即使窗口隐藏挂起期间已停播，恢复/可见时同步清空定时状态
    unbinds.push(await listenEvent("player://sleep-ended", handleSleepEnded));

    // 独占模式协商失败回退共享模式时，明确告知用户（否则无声降级难以察觉）
    unbinds.push(
      await listenEvent<{ reason: string }>("player://exclusive-fallback", (p) => {
        get().toast(
          tr(
            `WASAPI 独占模式不可用，已自动回退普通模式：${p.reason}`,
            `WASAPI exclusive mode unavailable, fell back to shared mode: ${p.reason}`
          ),
          "error"
        );
      })
    );

    // 在线音质回退提示：设置档位未被账号权益满足时明确告知（否则静默降级）
    unbinds.push(
      await listenEvent<{ message: string }>("player://quality-fallback", (p) => {
        // 去重：同一曲目同一文案 20s 内只弹一次（纳入在线 ID，避免在线曲目 id 全为 null 误碰撞）
        const cur = get().current;
        const curId = cur?.nid ?? cur?.qid ?? cur?.kgid ?? cur?.id ?? "";
        const key = `${cur?.kind ?? ""}:${curId}:${p.message}`;
        const now = Date.now();
        if (key === lastQualityToastKey && now - lastQualityToastAt < 20_000) return;
        lastQualityToastKey = key;
        lastQualityToastAt = now;
        get().toast(p.message, "info");
      })
    );

    // 看门狗：UI 认为在播放但引擎 3 秒没有进度事件（托盘挂起期间状态事件
    // 丢失、恢复补发也没送达等极端情况的兜底自愈），主动拉取权威快照纠正。
    const watchdogId = window.setInterval(() => {
      if (!get().playing || Date.now() - lastPosEventAt < 3000) return;
      pullPlayState(set, get);
    }, 5000);
    unbinds.push(() => window.clearInterval(watchdogId));

    // 桌面歌词窗口就绪握手：窗口创建/重开的初期发出的瘦身帧（不带 lines）
    // 可能一条都没被收到（监听尚未注册），握手后强制补推一帧全量状态
    //（含当前歌词），保证窗口起来就一定能显示到当前歌词
    unbinds.push(
      await listenEvent("dlyrics://ready", () => {
        resetDesktopLyricsFrame();
        pushDesktopLyrics(get());
      })
    );

    // 歌词窗口开启 / ✕ 关闭 / 锁定切换：同步主窗口“词”按钮状态
    const syncDesktopLyricsOpen = () => {
      api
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
        // 托盘预热/唤醒后立刻拉取最新播放态并在首两帧合成完成时通知后端显窗
        pullPlayState(set, get);
        syncDesktopLyricsOpen();
        cancelPaintReady();
        paintReadyRaf1 = requestAnimationFrame(() => {
          paintReadyRaf1 = 0;
          paintReadyRaf2 = requestAnimationFrame(() => {
            paintReadyRaf2 = 0;
            if (!document.hidden) {
              api.mainPaintReady().catch(() => {});
            }
          });
        });
      } else {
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
        set({ desktopLyricsOn: true, desktopLyricsLock: false })
      )
    );
    unbinds.push(
      await listenEvent("dlyrics://closed", () =>
        set({ desktopLyricsOn: false, desktopLyricsLock: false })
      )
    );
    unbinds.push(
      await listenEvent<{ locked: boolean }>("dlyrics://lock", (p) =>
        set({ desktopLyricsLock: p.locked })
      )
    );

    // QQ 音乐登录态在后台续期仍被服务端判定彻底失效（如修改密码/授权吊销）时，
    // 即时同步前端登录徽标，避免界面残留虚假的“已登录”状态
    unbinds.push(
      await listenEvent("qq://session-expired", () => {
        if (get().qqLoggedIn) {
          get().qqSetLogin(false, "");
        }
      })
    );

    // 主窗口隐藏到托盘时 WebView 会被挂起（后端 TrySuspend 回收渲染内存），
    // 挂起期间发往前端的事件全部丢失：恢复后按版本号增量同步，避免无变更时全库查表/扫磁盘拖慢秒开
    unbinds.push(
      await listenEvent<{
        visible?: boolean;
        libraryRev?: number;
        recentRev?: number;
      } | null>("webview://resumed", (payload) => {
        // 仅因后台媒体键/切歌短暂不可见唤醒时，只同步播放态，不重拉全库/歌单避免内存峰值
        const visible = payload?.visible ?? !document.hidden;
        if (get().sleepAt != null && Date.now() >= get().sleepAt!) {
          set({ sleepAt: null });
        }
        // 先拉取后端最新播放快照对齐 current/playSeq，再顺序排空挂起期间累积的确定性唤醒事件
        void pullPlayState(set, get).finally(() => {
          void replayWakeEvents();
        });
        // 桌面歌词窗口在挂起期间可能被托盘开启或直接关闭：每次唤醒必校准“词”按钮
        syncDesktopLyricsOpen();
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
        // 扫描进度仅在挂起前正在扫描或曲库版本变动时校准；下载条非空才复位
        if (s.scan.active || libChanged) {
          api.getScanState().then((scan) => {
            const curScan = get().scan;
            // 快照没变化就不动引用，避免恢复时无谓重渲染
            if (
              curScan.active !== scan.active ||
              curScan.done !== scan.done ||
              curScan.total !== scan.total
            ) {
              set({ scan });
            }
          }).catch(() => {});
        }
        if (s.download != null) {
          set({ download: null });
        }
        // 低优先级校验延后到显窗稳定后执行，不与托盘打开首帧抢占主线程与磁盘 IO
        if (resumeDeferredTimer) clearTimeout(resumeDeferredTimer);
        resumeDeferredTimer = setTimeout(() => {
          resumeDeferredTimer = null;
          if (document.hidden) return;
          const cur = get();
          if (cur.qqLoggedIn) cur.qqRefreshStatus();
          if (cur.view === "settings") cur.refreshCacheBytes();
        }, 1500);
      })
    );

    unbinds.push(
      await listenEvent<{ action: string; value?: number }>("media://control", (p) =>
        get().applyMediaControl(p.action, p.value)
      )
    );

    unbinds.push(
      await listenEvent("library://changed", () => {
        get().refreshTracks();
        get().refreshFolders();
      })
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
        // 扫描启停边界立即刷新；中间进度 150ms 节流，避免大目录扫描时高频重渲染 Sidebar / LibraryView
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
        if (wasActive && !p.active) {
          get().refreshTracks();
          get().refreshFolders();
        }
      })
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
        // pct 未变化（字节级事件）不产生新引用，避免下载条无谓重渲染
        const title = p.url.split("/").pop() ?? p.url;
        const pct = p.pct ?? 0;
        const cur = get().download;
        if (!cur || cur.title !== title || cur.pct !== pct) {
          set({ download: { title, pct } });
        }
      })
    );

    try {
      // 本地数据与登录态分离：任一在线 status 失败（cookie 损坏等）不该让
      // tracks/playlists 全空——此前 Promise.all 一损俱损，应用呈现“空资料库”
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
      const [neteaseStatus, qqStatus, biliStatus, kugouStatus] = await Promise.all(
        [
          api.neteaseStatus().catch(() => ({ loggedIn: false, nickname: "" })),
          api.qqStatus().catch(() => ({ loggedIn: false, nickname: "" })),
          api.biliStatus().catch(() => ({ loggedIn: false, nickname: "" })),
          api.kugouStatus().catch(() => ({ loggedIn: false, nickname: "" })),
        ]
      );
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
        autoUpdate: settings.autoUpdate ?? true,
        wasapiExclusive: settings.wasapiExclusive ?? false,
        cacheLimit: settings.cacheLimit ?? 2 * 1024 * 1024 * 1024,
        ready: true,
      });
      get().refreshCacheBytes();
      if (neteaseStatus.loggedIn) get().neteaseSyncLikes();
      get().refreshLikedOnline();
      get().refreshRecentOnline();

      // 恢复播放现场：若后端引擎已有活跃会话（如前端热重载）直接对齐引擎快照；
      // 否则从 localStorage 恢复上次退出的循环/随机模式、播放队列、曲目及进度（暂停态就绪）
      const livePlay = await api.getPlayState().catch(() => null);
      if (livePlay) {
        applyPlayState(set, get, livePlay, livePlay.pos);
      } else {
        try {
          const rawSession = localStorage.getItem(PLAY_SESSION_STORAGE_KEY);
          if (rawSession) {
            const saved = JSON.parse(rawSession);
            if (saved && saved.v === 1) {
              const savedRepeat: RepeatMode =
                saved.repeat === "all" || saved.repeat === "one" ? saved.repeat : "off";
              const savedShuffle = Boolean(saved.shuffle);
              const trackIdSet = new Set(tracks.map((t) => t.id));
              const sourceIdSet = new Set(sources.map((x) => x.id));
              const rawQueue: QueueItem[] = Array.isArray(saved.queue) ? saved.queue : [];
              const origQIdx =
                typeof saved.qIndex === "number" && Number.isFinite(saved.qIndex)
                  ? Math.max(0, Math.floor(saved.qIndex))
                  : 0;
              const filteredQueue: QueueItem[] = [];
              let adjustedQIdx = 0;
              rawQueue.forEach((q, idx) => {
                if (!q || typeof q.kind !== "string") return;
                if (q.kind === "track" && !trackIdSet.has(q.id as number)) {
                  if (idx < origQIdx) adjustedQIdx--;
                  return;
                }
                if (q.kind === "url" && !sourceIdSet.has(q.id as number)) {
                  if (idx < origQIdx) adjustedQIdx--;
                  return;
                }
                if (idx === origQIdx) adjustedQIdx = filteredQueue.length;
                filteredQueue.push(q);
              });
              const clampedIdx =
                filteredQueue.length > 0
                  ? Math.max(0, Math.min(adjustedQIdx, filteredQueue.length - 1))
                  : 0;
              const caches = saved.caches ?? {};
              const restoredPos = Math.max(0, Number(saved.pos) || 0);
              const head = filteredQueue[clampedIdx];
              let restoredCurrent = saved.current ?? null;
              if (restoredCurrent && head) {
                const headMatches =
                  (head.kind === "track" &&
                    restoredCurrent.kind === "track" &&
                    restoredCurrent.id === head.id) ||
                  (head.kind === "netease" &&
                    restoredCurrent.kind === "netease" &&
                    restoredCurrent.nid === head.id) ||
                  (head.kind === "qq" &&
                    restoredCurrent.kind === "qq" &&
                    restoredCurrent.qid === head.id) ||
                  (head.kind === "kugou" &&
                    restoredCurrent.kind === "kugou" &&
                    restoredCurrent.kgid === head.id) ||
                  ((head.kind === "bilibili" || head.kind === "navidrome") &&
                    restoredCurrent.kind === head.kind &&
                    String(restoredCurrent.qid ?? "") === String(head.id)) ||
                  (head.kind === "url" && restoredCurrent.kind === "url");
                if (!headMatches) restoredCurrent = null;
              } else {
                restoredCurrent = null;
              }
              if (!restoredCurrent && head?.kind === "track") {
                const lt = tracks.find((t) => t.id === head.id);
                if (lt) {
                  restoredCurrent = {
                    id: lt.id,
                    kind: "track",
                    path: lt.path,
                    title: lt.title,
                    artist: lt.artist,
                    album: lt.album,
                    cover: lt.cover,
                    durationMs: Math.round(lt.duration * 1000),
                    liked: lt.liked,
                  };
                }
              } else if (restoredCurrent?.kind === "track" && restoredCurrent.id != null) {
                const lt = tracks.find((t) => t.id === restoredCurrent.id);
                if (lt) restoredCurrent = { ...restoredCurrent, liked: lt.liked, cover: lt.cover };
              }
              const restoredDur = Math.max(
                0,
                Number(saved.dur) || restoredCurrent?.durationMs || 0
              );
              set((s) => ({
                repeat: savedRepeat,
                shuffle: savedShuffle,
                neteaseCache: { ...caches.netease, ...s.neteaseCache },
                qqCache: { ...caches.qq, ...s.qqCache },
                kugouCache: { ...caches.kugou, ...s.kugouCache },
                biliCache: { ...caches.bili, ...s.biliCache },
                ndCache: { ...caches.nd, ...s.ndCache },
                queue: filteredQueue,
                qIndex: clampedIdx,
                upNextCount: Math.min(
                  Math.max(0, Number(saved.upNextCount) || 0),
                  Math.max(0, filteredQueue.length - 1 - clampedIdx)
                ),
                shuffleOrder:
                  savedShuffle && filteredQueue.length > 0
                    ? buildShuffleOrder(filteredQueue.length, clampedIdx)
                    : [],
                ...(restoredCurrent
                  ? {
                      current: restoredCurrent,
                      pos: Math.min(restoredPos, restoredDur || restoredPos),
                      dur: restoredDur,
                      playing: false,
                    }
                  : {}),
              }));
              if (restoredCurrent && filteredQueue.length > 0) {
                markColdRestoredSession(restoredPos);
                const lyricKey =
                  restoredCurrent.kind === "track" && restoredCurrent.id != null
                    ? `track-${restoredCurrent.id}`
                    : restoredCurrent.kind === "netease" && restoredCurrent.nid != null
                      ? `net-${restoredCurrent.nid}`
                      : restoredCurrent.kind === "qq" && restoredCurrent.qid != null
                        ? `qq-${restoredCurrent.qid}`
                        : restoredCurrent.kind === "kugou" && restoredCurrent.kgid != null
                          ? `kug-${restoredCurrent.kgid}`
                          : restoredCurrent.kind === "bilibili" && restoredCurrent.qid != null
                            ? `bili-${restoredCurrent.qid}`
                            : restoredCurrent.kind === "navidrome" && restoredCurrent.qid != null
                              ? `nd-${restoredCurrent.qid}`
                              : null;
                if (lyricKey) void get().loadLyricsByKey(lyricKey);
              }
            }
          }
        } catch {
          // 损坏的旧会话快照静默跳过
        }
      }

      // 订阅队列外部变更（如 onlineSlice 直接替换/续页 queue 时同步维护 shuffleOrder 与 upNextCount）
      // 以及会话状态自动落盘（队列/曲目/模式变化防抖 600ms 保存，播放进度每 8s 节流保存，关窗立即保存）
      let prevSubState = get();
      let sessionDebounceTimer: ReturnType<typeof setTimeout> | null = null;
      let lastPosPersistAt = Date.now();
      let reconcilingQueue = false;
      unbinds.push(
        useStore.subscribe((st) => {
          const prev = prevSubState;
          prevSubState = st;
          if (!reconcilingQueue && st.queue !== prev.queue) {
            const isAppend =
              prev.queue.length > 0 &&
              st.queue.length > prev.queue.length &&
              st.queue[0] === prev.queue[0] &&
              st.qIndex === prev.qIndex;
            const patch: Partial<Store> = {};
            if (
              !isAppend &&
              st.upNextCount > 0 &&
              st.upNextCount === prev.upNextCount &&
              st.history !== prev.history &&
              st.history.length === 0
            ) {
              patch.upNextCount = 0;
            }
            if (
              st.shuffle &&
              (st.shuffleOrder === prev.shuffleOrder || st.shuffleOrder.length !== st.queue.length)
            ) {
              if (isAppend && prev.shuffleOrder.length === prev.queue.length) {
                const added: number[] = [];
                for (let k = prev.queue.length; k < st.queue.length; k++) added.push(k);
                for (let i = added.length - 1; i > 0; i--) {
                  const j = Math.floor(Math.random() * (i + 1));
                  const t = added[i];
                  added[i] = added[j];
                  added[j] = t;
                }
                patch.shuffleOrder = [...prev.shuffleOrder, ...added];
              } else {
                patch.shuffleOrder = buildShuffleOrder(st.queue.length, st.qIndex);
              }
            }
            if (Object.keys(patch).length > 0) {
              reconcilingQueue = true;
              try {
                set(patch);
              } finally {
                reconcilingQueue = false;
              }
            }
          }

          const metaChanged =
            st.queue !== prev.queue ||
            st.qIndex !== prev.qIndex ||
            st.upNextCount !== prev.upNextCount ||
            st.repeat !== prev.repeat ||
            st.shuffle !== prev.shuffle ||
            st.current !== prev.current ||
            (prev.playing && !st.playing);
          if (metaChanged) {
            if (sessionDebounceTimer) clearTimeout(sessionDebounceTimer);
            sessionDebounceTimer = setTimeout(() => {
              sessionDebounceTimer = null;
              persistPlaySession(get());
              lastPosPersistAt = Date.now();
            }, 600);
          } else if (st.pos !== prev.pos && Date.now() - lastPosPersistAt >= 8000) {
            lastPosPersistAt = Date.now();
            persistPlaySession(st);
          }
        })
      );
      const onBeforeUnload = () => {
        if (sessionDebounceTimer) {
          clearTimeout(sessionDebounceTimer);
          sessionDebounceTimer = null;
        }
        persistPlaySession(get());
      };
      window.addEventListener("beforeunload", onBeforeUnload);
      unbinds.push(() => {
        if (sessionDebounceTimer) {
          clearTimeout(sessionDebounceTimer);
          sessionDebounceTimer = null;
        }
        window.removeEventListener("beforeunload", onBeforeUnload);
      });
    } catch (e) {
      set({ ready: true });
      get().toast(tr(`初始化失败：${e}`, `Initialization failed: ${e}`), "error");
    }
    })();
    return initPromise;
  },
  // ---------- 提示 ----------

  toast(msg, type = "info") {
    const id = toastSeq++;
    // 数量封顶：批量操作逐项 toast 时丢最旧的，避免短时堆叠几十条
    set((s) => {
      const next = [...s.toasts, { id, msg, type }];
      return { toasts: next.length > 5 ? next.slice(next.length - 5) : next };
    });
    setTimeout(() => get().dismissToast(id), 3600);
    return id;
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
  // ---------- 视图 ----------

  setView(v, param = 0) {
    const prev = get().view;
    set({ view: v, viewParam: param, search: "" });
    // 仅从高图墙/在线视图离开时裁剪工作集，避免在本地资料库/歌单间频繁切换反复缺页
    if (
      prev !== v &&
      (prev === "netease" ||
        prev === "qq" ||
        prev === "kugou" ||
        prev === "sources" ||
        prev === "recognize")
    ) {
      scheduleMemoryTrim(1000);
    }
  },

  openFolderView(key) {
    set({ view: "folder", viewParam: 0, activeFolderKey: key, search: "" });
  },

  setLibraryFolderKey(key) {
    const norm = key ? normalizeDirPath(key) || null : null;
    set({ libraryFolderKey: norm });
    try {
      if (norm) localStorage.setItem(LIBRARY_FOLDER_KEY_STORAGE, norm);
      else localStorage.removeItem(LIBRARY_FOLDER_KEY_STORAGE);
    } catch {}
  },

  setLibraryFolderRailOpen(open) {
    set({ libraryFolderRailOpen: open });
    try {
      localStorage.setItem("rustmusic.libraryFolderRailOpen", open ? "1" : "0");
    } catch {}
  },

  setOnlineRec(source, rec) {
    set((s) => ({ onlineRec: { ...s.onlineRec, [source]: rec } }));
  },

  pushOnlineNav(source, snap) {
    set((s) => ({
      onlineNav: {
        ...s.onlineNav,
        [source]: [...s.onlineNav[source].slice(-9), snap],
      },
    }));
  },

  popOnlineNav(source) {
    const stack = get().onlineNav[source];
    if (!stack.length) return null;
    const prev = stack[stack.length - 1];
    set((s) => ({
      onlineNav: { ...s.onlineNav, [source]: s.onlineNav[source].slice(0, -1) },
    }));
    return prev;
  },

  clearOnlineNav(source) {
    set((s) => ({ onlineNav: { ...s.onlineNav, [source]: [] } }));
  },

  setLastKw(source, kw) {
    set((s) => ({ lastKw: { ...s.lastKw, [source]: kw } }));
  },

  openDetailPage(kind, name, source) {
    const nameTrim = name.trim();
    if (
      !nameTrim ||
      nameTrim === "未知艺术家" ||
      nameTrim === "未知专辑" ||
      nameTrim === "Unknown Artist" ||
      nameTrim === "Unknown Album"
    ) {
      return;
    }
    set((s) => ({
      view: kind,
      viewParam: 0,
      detailName: nameTrim,
      // 音源上下文：显式传入（列表行/歌单行知道自身音源）优先；
      // 否则取当前播放曲目的音源（播放页/当前行点击时即为其音源）
      detailSource:
        source ??
        (() => {
          const k = useStore.getState().current?.kind;
          return k === "netease" || k === "qq" || k === "kugou" ? k : null;
        })(),
      search: "",
      viewHistory: [
        ...s.viewHistory.slice(-9),
        // 记录 detailName 与 activeFolderKey：详情页跳转返回时原样还原来源视图
        {
          view: s.view,
          viewParam: s.viewParam,
          detailName: s.detailName,
          activeFolderKey: s.activeFolderKey,
        },
      ],
    }));
  },

  popDetailPage() {
    set((s) => {
      const prev = s.viewHistory[s.viewHistory.length - 1];
      if (!prev) return {};
      return {
        view: prev.view,
        viewParam: prev.viewParam,
        detailName: prev.detailName,
        activeFolderKey: prev.activeFolderKey ?? "",
        viewHistory: s.viewHistory.slice(0, -1),
      };
    });
  },

  setSearch(s) {
    set({ search: s });
  },

  setNowPlayingOpen(v) {
    const prev = get().nowPlayingOpen;
    set({ nowPlayingOpen: v });
    if (prev && !v) scheduleMemoryTrim(700);
  },

  toggleFullscreen(v) {
    const prev = get().fullscreen;
    const next = v ?? !prev;
    set({ fullscreen: next });
    // 真全屏（占据整个显示器、隐藏任务栏）。最大化状态下 Windows 会拒绝
    // 切全屏，先还原窗口；失败回滚状态（否则 UI 进入全屏形态、窗口却不是）
    import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        try {
          if (next && await win.isMaximized()) {
            await win.unmaximize();
          }
          await win.setFullscreen(next);
        } catch (e) {
          if (get().fullscreen === next) set({ fullscreen: prev });
          get().toast(tr(`全屏切换失败：${e}`, `Failed to toggle fullscreen: ${e}`), "error");
        }
      })
      .catch((e) => {
        if (get().fullscreen === next) set({ fullscreen: prev });
        get().toast(tr(`全屏切换失败：${e}`, `Failed to toggle fullscreen: ${e}`), "error");
      });
  },

  setMiniPlayer(on) {
    const prev = get().miniPlayer;
    if (prev === on) return;
    set({
      miniPlayer: on,
      ...(on ? { nowPlayingOpen: false, queueOpen: false } : {}),
    });
    try {
      localStorage.setItem("rustmusic.miniPlayer", on ? "1" : "0");
    } catch {}

    // 优先调用 Rust 原生后端命令（已负责保存/恢复主窗尺寸位置与置顶），
    // 仅在后端调用失败时才回退前端 window API，避免双路径竞态互相覆盖窗口几何
    const backendAction = on ? api.enterMiniMode() : api.exitMiniMode();
    backendAction.catch((err) => {
      console.warn("后端切换迷你模式失败，回退前端窗口 API:", err);
      import("@tauri-apps/api/window")
        .then(async ({ getCurrentWindow }) => {
          const { LogicalSize, PhysicalSize, PhysicalPosition } = await import("@tauri-apps/api/dpi");
          const win = getCurrentWindow();

          if (on) {
            try {
              const isMax = await win.isMaximized().catch(() => false);
              if (isMax) {
                await win.unmaximize().catch(() => {});
              }
              const size = await win.outerSize().catch(() => null);
              const pos = await win.outerPosition().catch(() => null);
              if (size && pos) {
                sessionStorage.setItem(
                  "rustmusic.prevWindowState",
                  JSON.stringify({
                    width: size.width,
                    height: size.height,
                    x: pos.x,
                    y: pos.y,
                    isMax,
                  })
                );
              }
            } catch (e) {
              console.warn("保存原窗口尺寸位置失败:", e);
            }

            try {
              await win.setMinSize(new LogicalSize(300, 70)).catch(() => {});
              await win.setSize(new LogicalSize(360, 118)).catch(() => {});
              await win.setAlwaysOnTop(true).catch(() => {});
            } catch (e) {
              console.error("切换至迷你小窗失败:", e);
            }
          } else {
            try {
              await win.setAlwaysOnTop(false).catch(() => {});

              let restored = false;
              const savedRaw = sessionStorage.getItem("rustmusic.prevWindowState");
              if (savedRaw) {
                try {
                  const s = JSON.parse(savedRaw);
                  if (s && typeof s.width === "number" && typeof s.height === "number") {
                    if (s.width >= 600 && s.height >= 400) {
                      await win.setSize(new PhysicalSize(s.width, s.height)).catch(() => {});
                      if (typeof s.x === "number" && typeof s.y === "number") {
                        await win.setPosition(new PhysicalPosition(s.x, s.y)).catch(() => {});
                      }
                      await win.setMinSize(new LogicalSize(880, 600)).catch(() => {});
                      if (s.isMax) {
                        await win.maximize().catch(() => {});
                      }
                      restored = true;
                    }
                  }
                } catch {}
              }
              if (!restored) {
                await win.setSize(new LogicalSize(1280, 880)).catch(() => {});
                await win.center().catch(() => {});
                await win.setMinSize(new LogicalSize(880, 600)).catch(() => {});
              }
            } catch (e) {
              console.error("从迷你模式还原主窗口失败:", e);
            }
          }
        })
        .catch((e) => {
          console.error("导入 Tauri window 模块失败:", e);
        });
    });
    if (on) scheduleMemoryTrim(700);
  },

  setQueueOpen(v) {
    set({ queueOpen: v });
  },

  setSidebarCollapsed(v, persist = true) {
    set({ sidebarCollapsed: v });
    if (persist) {
      try {
        localStorage.setItem("rustmusic.sidebarCollapsed", v ? "1" : "0");
      } catch {}
    }
  },
  // ---------- 桌面歌词 ----------

  async openDesktopLyrics() {
    try {
      await api.desktopLyricsOpen();
      set({ desktopLyricsOn: true, desktopLyricsLock: false });
      // 窗口是全新的（没有历史帧可沿用）：强制下一帧携带完整歌词
      resetDesktopLyricsFrame();
      // 立即推一帧当前状态（窗口加载完成可能晚于这次推送，靠后续 pos 事件补）
      pushDesktopLyrics(get());
      get().toast(tr("桌面歌词已开启（L 键切换）", "Desktop lyrics enabled (press L to toggle)"), "info");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async closeDesktopLyrics() {
    try {
      await api.desktopLyricsClose();
      set({ desktopLyricsOn: false, desktopLyricsLock: false });
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async unlockDesktopLyrics() {
    try {
      await api.desktopLyricsUnlock();
      set({ desktopLyricsLock: false });
      // 后端只恢复了鼠标事件；歌词窗口的 locked 状态必须经事件同步，
      // 否则窗口收得到点击但控制条/缩放手柄永不渲染（卡死在无 UI 状态）
      const { emit } = await import("@tauri-apps/api/event");
      await emit("dlyrics://lock", { locked: false });
    } catch {
      // 窗口可能已关闭：静默
    }
  },

  setDlyricsColors(c) {
    set({ dlyricsColors: c });
    saveDesktopLyricsColors(c);
    // 即时生效：推一帧新颜色给悬浮窗（窗口没开时 push 内部自跳过）
    pushDesktopLyrics(get());
  },
  setMenubarLyrics(v) {
    set({ menubarLyricsOn: v });
    setMenubarLyricsEnabled(v);
    if (v) syncMenubarLyrics(get());
  },
  setTaskbarLyrics(v) {
    set({ taskbarLyricsOn: v });
    setTaskbarLyricsEnabled(v);
    if (v) syncTaskbarLyrics(get());
  },
  setLyricsShowTrans(v) {
    set({ lyricsShowTrans: v });
    try {
      localStorage.setItem("rustmusic.lyricsShowTrans", v ? "1" : "0");
    } catch {}
  },

  setLyricsFontScale(v) {
    const scale = Math.min(1.4, Math.max(0.85, v));
    set({ lyricsFontScale: scale });
    try {
      localStorage.setItem("rustmusic.lyricsFontScale", String(scale));
    } catch {}
  },

  setLyricOffsetMs(ms) {
    const clamped = Math.max(-1000, Math.min(1000, Math.round(ms)));
    set({ lyricOffsetMs: clamped });
    try {
      localStorage.setItem("rustmusic.lyricOffsetMs", String(clamped));
    } catch {}
    pushDesktopLyrics(get());
  },

  setTheme(t) {
    set({ theme: t });
    saveTheme(t);
    applyTheme(t);
    applyAccent(get().accent); // 强调色需按模式重算
    scheduleMemoryTrim(800);
  },

  setUiTheme(t: UiTheme) {
    set({ uiTheme: t });
    saveUiTheme(t);
    applyUiTheme(t);
    // 各风格的默认明暗不同（液态玻璃默认浅色）：未显式选过明暗时随之更新
    const th = loadTheme();
    set({ theme: th });
    applyTheme(th);
    applyAccent(get().accent);
    scheduleMemoryTrim(900);
  },

  setAccent(key) {
    set({ accent: key });
    saveAccent(key);
    applyAccent(key);
  },

  setSkin(key) {
    set({ skin: key });
    saveSkin(key);
    applySkin(key);
    pruneSkinUriCache(key);
    scheduleMemoryTrim(900);
  },

  setFxAudio(on) {
    set({ fxAudio: on });
    saveFxPref(on);
    // 皮肤背景在完整版/律动基座版之间切换由 DynamicBackdrop 的
    // effect 响应 fxAudio 变化统一驱动，这里只落状态与偏好
  },
  setSourcesResult(r) {
    if (typeof r === "function") {
      set((s) => ({ sourcesResult: r(s.sourcesResult) }));
    } else {
      set({ sourcesResult: r });
    }
  },

  setSourcesTab(t) {
    set({ sourcesTab: t });
  },
});
