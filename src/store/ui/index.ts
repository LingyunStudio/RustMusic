//! UI/应用域：视图导航、提示、主题皮肤、桌面歌词；运行时事件初始化拆至 `./bootstrap`。
import type { StateCreator } from "zustand";
import { api } from "../../api";
import {
  ACCENTS,
  applyAccent,
  applyTheme,
  applyUiFontScale,
  applyUiTheme,
  clampUiFontScale,
  DLYRICS_DEFAULT_SUB_SCALE,
  loadAccent,
  loadDesktopLyricsColors,
  loadDesktopLyricsSubScale,
  loadTheme,
  loadUiFontScale,
  loadUiTheme,
  saveAccent,
  saveDesktopLyricsColors,
  saveDesktopLyricsSubScale,
  saveTheme,
  saveUiFontScale,
  saveUiTheme,
  type DesktopLyricsColors,
  type UiTheme,
} from "../../theme";
import { applySkin, loadSkin, pruneSkinUriCache, saveSkin } from "../../skins";
import { normalizeDirPath } from "../../utils/libraryFolders";
import { loadFxPref, saveFxPref } from "../../fx";
import { tr } from "../../i18n";
import type { Store } from "../contract";
import { setMenubarLyricsEnabled, syncMenubarLyrics } from "../menubar";
import { setTaskbarLyricsEnabled } from "../taskbar";
import { pushDesktopLyrics, resetDesktopLyricsFrame, scheduleMemoryTrim } from "../util";
import { runStoreInit } from "./bootstrap";

let windowTransition = Promise.resolve();
export const waitForWindowTransition = () => windowTransition;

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
  | "uiFontScale"
  | "skin"
  | "fxAudio"
  | "setFxAudio"
  | "desktopLyricsOn"
  | "desktopLyricsLock"
  | "dlyricsColors"
  | "dlyricsSubScale"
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
  | "setUiFontScale"
  | "setSkin"
  | "openDesktopLyrics"
  | "closeDesktopLyrics"
  | "unlockDesktopLyrics"
  | "setDlyricsColors"
  | "setDlyricsSubScale"
  | "setSourcesResult"
  | "setSourcesTab"
>;

/** 资料库选中目录持久化 key：切换页面或重启软件后恢复上次筛选的目录 */
const LIBRARY_FOLDER_KEY_STORAGE = "rustmusic.libraryFolderKey";

let toastSeq = 1;

export const createUiSlice: StateCreator<Store, [], [], Fields> = (set, get, store) => ({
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
  dlyricsSubScale: loadDesktopLyricsSubScale(),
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
  uiFontScale: loadUiFontScale(),
  skin: "default",
  fxAudio: loadFxPref(),
  // ---------- 初始化 ----------

  async init() {
    return runStoreInit(set, get, store);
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
          const k = get().current?.kind;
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
    if (!v && get().fullscreen) get().toggleFullscreen(false);
    set({ nowPlayingOpen: v });
    if (prev && !v) scheduleMemoryTrim(700);
  },

  toggleFullscreen(v) {
    const prev = get().fullscreen;
    const next = v ?? !prev;
    if (prev === next || (next && get().miniPlayer)) return;
    set({ fullscreen: next });
    // 真全屏（占据整个显示器、隐藏任务栏）。优先走后端命令在主线程原子处理
    // 最大化还原、全屏切换与 Win11 直角/圆角同步，失败再回退前端 window API。
    windowTransition = windowTransition.then(() => api.setFullscreen(next))
      .catch(async () => {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        if (next && (await win.isMaximized())) {
          await win.unmaximize();
        }
        await win.setFullscreen(next);
      })
      .catch((e) => {
        if (get().fullscreen === next) set({ fullscreen: prev });
        get().toast(tr(`全屏切换失败：${e}`, `Failed to toggle fullscreen: ${e}`), "error");
      });
  },

  setMiniPlayer(on) {
    const prev = get().miniPlayer;
    if (prev === on) return;
    if (on && get().fullscreen) get().toggleFullscreen(false);
    set({
      miniPlayer: on,
      ...(on ? { nowPlayingOpen: false, queueOpen: false } : {}),
    });
    try {
      localStorage.setItem("rustmusic.miniPlayer", on ? "1" : "0");
    } catch {}

    // 优先调用 Rust 原生后端命令（已负责保存/恢复主窗尺寸位置与置顶），
    // 仅在后端调用失败时才回退前端 window API，避免双路径竞态互相覆盖窗口几何
    windowTransition = windowTransition.then(() => on ? api.enterMiniMode() : api.exitMiniMode()).catch((err) => {
      console.warn("后端切换迷你模式失败，回退前端窗口 API:", err);
      return import("@tauri-apps/api/window")
        .then(async ({ getCurrentWindow }) => {
          const { LogicalSize, PhysicalSize, PhysicalPosition } = await import("@tauri-apps/api/dpi");
          const win = getCurrentWindow();

          if (on) {
            try {
              if (await win.isFullscreen()) await win.setFullscreen(false);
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
  setDlyricsSubScale(scale) {
    const clamped =
      Math.round(Math.min(1, Math.max(DLYRICS_DEFAULT_SUB_SCALE, scale)) * 100) / 100;
    set({ dlyricsSubScale: clamped });
    saveDesktopLyricsSubScale(clamped);
    pushDesktopLyrics(get());
  },
  setMenubarLyrics(v) {
    set({ menubarLyricsOn: v });
    setMenubarLyricsEnabled(v);
    if (v) syncMenubarLyrics(get());
  },
  async setTaskbarLyrics(v, confirm = false) {
    try {
      await setTaskbarLyricsEnabled(v, confirm);
      set({ taskbarLyricsOn: v });
      return true;
    } catch (error) {
      get().toast(String(error), "error");
      return false;
    }
  },
  setLyricsShowTrans(v) {
    set({ lyricsShowTrans: v });
    void pushDesktopLyrics(get());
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

  setUiFontScale(scale) {
    const clamped = clampUiFontScale(scale);
    set({ uiFontScale: clamped });
    saveUiFontScale(clamped);
    applyUiFontScale(clamped);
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
