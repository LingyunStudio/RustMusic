/**
 * 桌面歌词窗口入口（独立 HTML：desktop-lyrics.html）
 *
 * 形态：背景全透明（桌面只见文字）；鼠标移入时浮现半透明玻璃底 + 播放控制；
 * 全窗皆为拖拽热区（含歌词上方空白），右下角缩放；字号适配窗口宽高及歌词长度。
 * 暂停时进度冻结（不做外推），卡拉OK 染色停在原地。
 * 数据链路：主窗口 store emit "dlyrics://push"（250ms/帧 + 歌词加载完成）。
 * 播放控制：emit "media://control"（主窗口 store 处理，与托盘一致）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ListMusic, LockOpen, PanelBottom, Pause, Pin, Play, SkipBack, SkipForward, Volume2, X } from "lucide-react";
import { createRoot } from "react-dom/client";
import type { LyricLine } from "../types";
import { estimateLyricWidth, findActiveLyricIndex, lyricLineProgress } from "../utils";
import { initI18n, useI18n } from "../i18n";
import { initTheme, loadDesktopLyricsSubScale } from "../theme";
import { PLATFORM } from "../platform";
import "./desktop-lyrics.css";
import { lyricLayout } from "./layout";

initI18n();
initTheme();

interface PushPayload {
  showTrans?: boolean;
  /** 歌词行；缺省 = 与上一帧相同（主窗口只在歌词变化时携带，
   *  避免 250ms 一帧全量序列化逐字歌词） */
  lines?: LyricLine[] | null;
  synced: boolean;
  pos: number;
  dur: number;
  playing: boolean;
  /** 播放速度（外推用；缺省 = 1） */
  speed?: number;
  /** 歌词时间偏移（ms；负值延后，正值提前） */
  lyricOffsetMs?: number;
  title: string;
  artist: string;
  /** 三色（缺省时用内置默认）：sung=已唱 unsung=未唱 next=下一句 */
  colors?: {
    sung: string;
    unsung: string;
    next: string;
  };
  /** 下一句相对主行字号比例（0.58..1.0） */
  subScale?: number;
}

const DEFAULT_COLORS = {
  sung: "#ffc45e",
  unsung: "rgba(255,255,255,0.9)",
  next: "rgba(230,168,82,0.8)",
};

/* 入口即强制 body 透明：index.css 的 body{background:var(--bg)} 会盖掉
   desktop-lyrics.html 里的 transparent（后注入的 style 层叠优先） */
document.documentElement.style.background = "transparent";
document.body.style.background = "transparent";

/* Linux：WebKitGTK 的窗口透明在部分显卡/驱动（虚拟机 vmwgfx 等）上不可用，
   透明背景会渲染成整块灰/黑阴影。Linux 一律用实色底（悬浮栏形态），
   显示效果在任何机器上都确定；Windows / macOS 保持纯悬浮文字形态不变 */
const IS_LINUX = PLATFORM === "linux";
// 虚拟机（后端已禁用 WebKit 合成）走透明悬浮形态：URL 带 transparent=1
const TRANSPARENT =
  !IS_LINUX || new URLSearchParams(location.search).get("transparent") === "1";

/** 置顶偏好持久化 key（歌词窗口与主窗口同源，localStorage 共享） */
const ALWAYS_TOP_KEY = "rustmusic.dlyrics.alwaysTop";
/** 调试钩子：localStorage 置 rustmusic.dlyrics.debugHover=1 时控制条常显
 *  （无头环境截屏验证布局用；正常用户不会设，无行为影响） */
const DEBUG_HOVER = (() => {
  try {
    return localStorage.getItem("rustmusic.dlyrics.debugHover") === "1";
  } catch {
    return false;
  }
})();

async function mediaControl(action: string, value?: number) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("dlyrics_media_control", { action, value });
}

function DesktopLyrics() {
  const { lang, tr } = useI18n();
  const [data, setData] = useState<PushPayload>({
    lines: null,
    synced: false,
    pos: 0,
    dur: 0,
    playing: false,
    title: "",
    artist: "",
  });

  useEffect(() => {
    document.title = tr("桌面歌词", "Desktop Lyrics");
  }, [lang, tr]);
  const [locked, setLocked] = useState(false);
  const [hover, setHover] = useState(false);
  // 置顶状态：以窗口真实状态为唯一事实源（后端创建时设了置顶，但
  // WM 对"隐藏后 re-show"的窗口可能丢弃 always-on-top——猜出来的
  // 初始值会和实际相反，按钮金色"已置顶"实际却在别的窗口下面）。
  // 启动 effect 里查询真实值并回写 localStorage
  const [alwaysTop, setAlwaysTop] = useState(true);
  // 窗口内尺寸（缩放时字号等比跟随：以宽度 800 为基准）
  const [viewport, setViewport] = useState(() => ({ width: innerWidth, height: innerHeight }));
  const [localSubScale, setLocalSubScale] = useState(loadDesktopLyricsSubScale);
  const [activeIdx, setActiveIdx] = useState(-1);
  const posRef = useRef(0);
  const posAtRef = useRef(performance.now());
  const playingRef = useRef(false);
  const durRef = useRef(0);
  const speedRef = useRef(1);
  const offsetRef = useRef(0);
  const syncedRef = useRef(false);
  const syncedLinesRef = useRef<LyricLine[]>([]);
  const activeIdxRef = useRef(-1);
  const lastFillRatioRef = useRef(-1);
  const mainWrapRef = useRef<HTMLDivElement>(null);
  const mainTrackRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const subWrapRef = useRef<HTMLDivElement>(null);
  const subTrackRef = useRef<HTMLDivElement>(null);
  const scrollMetricsRef = useRef({
    mainTrackW: 0,
    mainWrapW: 0,
    subTrackW: 0,
    subWrapW: 0,
  });
  const isActiveTransRef = useRef(false);
  const [mainOverflowing, setMainOverflowing] = useState(false);
  const [subOverflowing, setSubOverflowing] = useState(false);
  const [subPingPongPx, setSubPingPongPx] = useState(0);
  const syncLyricFrameRef = useRef<(forceClip: boolean) => void>(() => {});

  useEffect(() => {
    let disposed = false;
    const unbinds: Array<() => void> = [];
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === "rustmusic.dlyrics.subScale") {
        setLocalSubScale(loadDesktopLyricsSubScale());
      }
      if (!e.key || e.key.includes("theme") || e.key.includes("ui")) {
        initTheme();
      }
    };
    window.addEventListener("storage", onStorage);

    (async () => {
      const [{ listen, emit }, { invoke }] = await Promise.all([
        import("@tauri-apps/api/event"),
        import("@tauri-apps/api/core"),
      ]);
      if (disposed) return;

      // 1. 监听后端 250ms 轻量进度帧（主窗口挂起期间仍由 Rust monitor 直接推送）：
      // 进度仅写 ref 并直接驱动卡拉OK clipPath；playing/dur/speed 未变时不触发 React 重渲染
      const unPos = await listen<{ pos: number; dur: number; playing: boolean; speed?: number }>(
        "dlyrics://pos",
        (e) => {
          posAtRef.current = performance.now();
          posRef.current = e.payload.pos;
          playingRef.current = e.payload.playing;
          durRef.current = e.payload.dur;
          if (e.payload.speed != null) speedRef.current = e.payload.speed;
          setData((prev) => {
            const nextSpeed = e.payload.speed ?? prev.speed;
            if (
              prev.dur === e.payload.dur &&
              prev.playing === e.payload.playing &&
              prev.speed === nextSpeed
            ) {
              return prev;
            }
            return {
              ...prev,
              dur: e.payload.dur,
              playing: e.payload.playing,
              speed: nextSpeed,
            };
          });
          syncLyricFrameRef.current(false);
        }
      );
      if (disposed) {
        unPos();
        return;
      }
      unbinds.push(unPos);

      // 2. 监听歌词/曲目/颜色变更包（仅切歌、歌词加载或改色时推送一次）
      const unState = await listen<Partial<PushPayload>>("dlyrics://state", (e) => {
        if (typeof e.payload.pos === "number") {
          posAtRef.current = performance.now();
          posRef.current = e.payload.pos;
        }
        setData((prev) => ({ ...prev, ...e.payload }));
      });
      if (disposed) {
        unState();
        return;
      }
      unbinds.push(unState);

      // 3. 兼容旧 push 通道
      const unPush = await listen<PushPayload>("dlyrics://push", (e) => {
        posAtRef.current = performance.now();
        posRef.current = e.payload.pos;
        playingRef.current = e.payload.playing;
        durRef.current = e.payload.dur;
        if (e.payload.speed != null) speedRef.current = e.payload.speed;
        setData((prev) => ({ ...prev, ...e.payload }));
        if (e.payload.lines === undefined) {
          syncLyricFrameRef.current(false);
        }
      });
      if (disposed) {
        unPush();
        return;
      }
      unbinds.push(unPush);

      // 4. 隐藏时停止 rAF 并释放逐字歌词。重开由 Rust 推送完整快照。
      const unClosed = await listen("dlyrics://closed", () => {
        playingRef.current = false;
        setData((prev) => ({ ...prev, playing: false, lines: null }));
      });
      if (disposed) {
        unClosed();
        return;
      }
      unbinds.push(unClosed);

      // 5. 直接向 Rust 拉取当前托管状态 + 引擎实时进度（即使主窗口已挂起也能 0ms 首帧显示）
      try {
        const snap = await invoke<Partial<PushPayload>>("dlyrics_get_state");
        if (!disposed && snap && typeof snap === "object") {
          posAtRef.current = performance.now();
          if (typeof snap.pos === "number") posRef.current = snap.pos;
          setData((prev) => ({ ...prev, ...snap }));
        }
      } catch {
        /* 兜底走主窗口握手 */
      }
      void emit("dlyrics://ready");
    })();

    return () => {
      disposed = true;
      window.removeEventListener("storage", onStorage);
      unbinds.forEach((u) => u());
    };
  }, []);

  // 主窗口按 L 解锁：后端只恢复鼠标事件，不通知本窗口——锁定后 🔒 按钮自身
  // 不可点，这条事件是恢复 locked 状态（控制条/缩放手柄）的唯一途径。
  // 本窗口 toggleLock 发出的同名事件也会到达这里，值一致，无副作用
  useEffect(() => {
    let disposed = false;
    let un: (() => void) | undefined;
    import("@tauri-apps/api/event").then(({ listen }) => {
      if (disposed) return;
      return listen<{ locked: boolean }>("dlyrics://lock", (e) => {
        if (e.payload.locked) setHover(false);
        setLocked(e.payload.locked);
      });
    }).then((u) => {
      if (disposed) u?.();
      else un = u as unknown as (() => void) | undefined;
    });
    return () => {
      disposed = true;
      un?.();
    };
  }, []);

  // CSS 像素与 DOM 排版同坐标，跨屏缩放时无需重复换算 DPI。
  useEffect(() => {
    const resize = () => setViewport({ width: innerWidth, height: innerHeight });
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  // hover 判定：仅在光标真正进入歌词内容/阴影面板（.dl-card / .dl-group）时激活，
  // 避免大尺寸透明窗口下光标在远离阴影的空白边缘就提前亮起底板。
  const hoverRef = useRef(false);
  hoverRef.current = hover;
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insideGroupRef = useRef(false);

  const scheduleHide = (delayMs: number) => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      setHover(false);
    }, delayMs);
  };

  const activateHover = () => {
    insideGroupRef.current = true;
    setHover((prev) => (prev ? prev : true));
    scheduleHide(3000);
  };

  const keepGroupHover = () => {
    if (!hoverRef.current) return;
    insideGroupRef.current = true;
    scheduleHide(3000);
  };

  const leaveGroupHover = () => {
    insideGroupRef.current = false;
    if (!hoverRef.current) return;
    scheduleHide(160);
  };

  useEffect(() => {
    const onWinLeave = () => {
      insideGroupRef.current = false;
      scheduleHide(120);
    };
    document.documentElement.addEventListener("mouseleave", onWinLeave);
    return () => {
      document.documentElement.removeEventListener("mouseleave", onWinLeave);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, []);

  // 启动：以窗口真实置顶状态为准对齐 UI 与偏好记忆。
  // 显隐语义下窗口常驻，"隐藏再显示"后 WM 可能丢弃 always-on-top：
  // 真实为真 → 再断言一次（修复丢失）；真实为假 → 撤销创建时的硬编码
  // 置顶（否则按钮显示已置顶、窗口却在别窗口下面）
  useEffect(() => {
    let disposed = false;
    import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        const w = getCurrentWindow();
        const real = await w.isAlwaysOnTop().catch(() => true);
        if (disposed) return;
        setAlwaysTop(real);
        try {
          localStorage.setItem(ALWAYS_TOP_KEY, real ? "1" : "0");
        } catch {}
        if (real) await w.setAlwaysOnTop(true).catch(() => {});
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);

  // 有时间轴的行（与播放栏一致按时间排序：个别歌词源乱序，不排会跳行）。
  const syncedLines = useMemo(
    () =>
      (data.lines ?? [])
        .filter((l) => l.timeMs != null && l.text.trim())
        .sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0)),
    [data.lines]
  );

  // 同步最新元数据到 ref，供 rAF / 事件回调零闭包开销读取
  playingRef.current = data.playing;
  durRef.current = data.dur;
  speedRef.current = data.speed ?? 1;
  offsetRef.current = data.lyricOffsetMs ?? 0;
  syncedRef.current = data.synced;
  syncedLinesRef.current = syncedLines;

  // 外推封顶在曲目时长且按倍速缩放；仅换行时触发 React 状态更新，行内直接改 overlay clipPath
  syncLyricFrameRef.current = (forceClip: boolean) => {
    const lines = syncedLinesRef.current;
    const dur = durRef.current;
    const playing = playingRef.current;
    const speed = speedRef.current;
    const rawPos = posRef.current + (playing ? (performance.now() - posAtRef.current) * speed : 0);
    const posNow = dur > 0 ? Math.min(rawPos, dur) : rawPos;
    const lyricPos = Math.max(0, posNow + offsetRef.current);

    const nextIdx = syncedRef.current && lines.length ? findActiveLyricIndex(lines, lyricPos) : -1;
    if (nextIdx !== activeIdxRef.current) {
      activeIdxRef.current = nextIdx;
      lastFillRatioRef.current = -1;
      setActiveIdx(nextIdx);
      return;
    }
    if (nextIdx < 0) return;
    const ov = overlayRef.current;
    if (!ov) return;
    const cur = lines[nextIdx];
    const nxt = nextIdx + 1 < lines.length ? lines[nextIdx + 1] : null;
    const ratio = lyricLineProgress(
      cur,
      lyricPos,
      nxt ? nxt.timeMs! : Math.max(cur.timeMs! + 8000, dur)
    );
    if (forceClip || Math.abs(ratio - lastFillRatioRef.current) >= 0.0015) {
      lastFillRatioRef.current = ratio;
      ov.style.clipPath = `inset(0 ${100 - ratio * 100}% 0 0)`;
      const { mainTrackW, mainWrapW, subTrackW, subWrapW } = scrollMetricsRef.current;
      const mainTrack = mainTrackRef.current;
      if (mainTrack) {
        const mainOverflow = mainWrapW > 0 ? Math.max(0, mainTrackW - mainWrapW) : 0;
        if (mainOverflow > 1) {
          const headX = mainTrackW * ratio;
          const scrollX = Math.min(mainOverflow, Math.max(0, headX - mainWrapW * 0.42));
          mainTrack.style.transform = `translate3d(${-scrollX.toFixed(2)}px, 0, 0)`;
        } else if (mainTrack.style.transform) {
          mainTrack.style.transform = "";
        }
      }
      if (isActiveTransRef.current) {
        const subTrack = subTrackRef.current;
        if (subTrack) {
          const subOverflow = subWrapW > 0 ? Math.max(0, subTrackW - subWrapW) : 0;
          if (subOverflow > 1) {
            const t = Math.min(1, Math.max(0, (ratio - 0.12) / 0.76));
            subTrack.style.transform = `translate3d(${-(subOverflow * t).toFixed(2)}px, 0, 0)`;
          } else if (subTrack.style.transform) {
            subTrack.style.transform = "";
          }
        }
      }
    }
  };

  // 换行/换曲/调偏移/暂停恢复时在绘制前同步校正行号与染色起点，零首帧闪烁
  useLayoutEffect(() => {
    syncLyricFrameRef.current(true);
  }, [activeIdx, syncedLines, data.pos, data.synced, data.lyricOffsetMs, data.dur, data.playing, data.speed]);

  // rAF 插值循环：仅在播放中且存在同步歌词时运行（暂停或纯音乐零空转），
  // 30fps 直接改 DOM clipPath，行内零 React 重渲染。
  useEffect(() => {
    if (!data.playing || !data.synced || !syncedLines.length) return;
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      if (t - last >= 33) {
        last = t;
        syncLyricFrameRef.current(false);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [data.playing, data.synced, syncedLines.length]);

  const active = activeIdx >= 0 && activeIdx < syncedLines.length ? syncedLines[activeIdx] : null;
  const next =
    activeIdx >= 0 && activeIdx + 1 < syncedLines.length
      ? syncedLines[activeIdx + 1]
      : null;

  const subScale = data.subScale ?? localSubScale;
  const prevSubScaleRef = useRef<number | null>(null);
  useEffect(() => {
    const prev = prevSubScaleRef.current;
    prevSubScaleRef.current = subScale;
    if (prev == null || subScale <= prev + 0.005) return;
    // 调大下一句字号比例时按需温和扩展窗口高度，确保主行不缩小、下一句真正放大至与主行一致
    const prevLayout = lyricLayout(viewport.width, viewport.height, prev);
    const neededH = Math.min(
      260,
      Math.max(96, Math.ceil(prevLayout.chrome + prevLayout.base * (1.25 + subScale * 1.224) + 6))
    );
    if (neededH > viewport.height + 1) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow, LogicalSize }) =>
          getCurrentWindow().setSize(new LogicalSize(viewport.width, neededH))
        )
        .catch(() => {});
    }
  }, [subScale, viewport.width, viewport.height]);

  // 字号随窗口宽度等比缩放（800 为基准）；超长行不再压成小字或打省略号，超出区域平滑横向滚动
  const layout = lyricLayout(viewport.width, viewport.height, subScale);
  const isActiveTrans = Boolean(data.synced && active && data.showTrans !== false && active.trans);
  isActiveTransRef.current = isActiveTrans;
  const sub = data.showTrans !== false && active?.trans ? active.trans : next?.text;
  const mainFont = layout.primary(estimateLyricWidth(active?.text ?? ""));
  const nextFont = layout.secondary(estimateLyricWidth(sub ?? ""));
  // 三色（设置页可改，随 push 载荷实时更新）
  const colors = { ...DEFAULT_COLORS, ...(data.colors ?? {}) };

  // 无当前行可显示时的兜底：曲名·艺术家（前奏、纯音乐、无时间轴歌词），
  // 什么都没推过来才显示占位文案
  const headerText =
    data.title && data.artist
      ? `${data.title} · ${data.artist}`
      : data.title || data.artist;
  const idleText = data.playing
    ? tr("纯音乐，请欣赏", "Instrumental — enjoy")
    : tr("等待播放…", "Waiting for playback…");

  // 换行或缩放窗口时在绘制前一次测量主行/副行溢出量，驱动平滑滚动且 rAF 循环零布局读取
  useLayoutEffect(() => {
    const mw = mainWrapRef.current?.clientWidth ?? 0;
    const mt = mainTrackRef.current?.scrollWidth ?? 0;
    const sw = subWrapRef.current?.clientWidth ?? 0;
    const st = subTrackRef.current?.scrollWidth ?? 0;
    scrollMetricsRef.current = {
      mainTrackW: mt,
      mainWrapW: mw,
      subTrackW: st,
      subWrapW: sw,
    };
    const mOver = mw > 0 && mt > mw + 1;
    const sOverPx = sw > 0 && st > sw + 1 ? Math.ceil(st - sw) : 0;
    setMainOverflowing(mOver);
    setSubOverflowing(sOverPx > 0);
    if (isActiveTrans) {
      setSubPingPongPx(0);
    } else {
      if (subTrackRef.current) subTrackRef.current.style.transform = "";
      setSubPingPongPx(sOverPx);
    }
    if (!mOver && mainTrackRef.current) {
      mainTrackRef.current.style.transform = "";
    }
    syncLyricFrameRef.current(true);
  }, [
    active?.text,
    sub,
    headerText,
    idleText,
    isActiveTrans,
    mainFont,
    nextFont,
    layout.title,
    layout.showSecond,
    viewport.width,
    viewport.height,
    data.synced,
  ]);

  const close = async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const { emit } = await import("@tauri-apps/api/event");
    // 通知主窗口同步“词”按钮状态（主窗口可见时即时不等查询）
    await emit("dlyrics://closed", {});
    await invoke("desktop_lyrics_close");
  };
  const toggleLock = async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const { emit } = await import("@tauri-apps/api/event");
    const next = !locked;
    await getCurrentWindow().setIgnoreCursorEvents(next);
    // 同步锁定状态给主窗口（“词”按钮提示/行为依赖）
    await emit("dlyrics://lock", { locked: next });
    // 锁定后鼠标穿透，mouseleave 不会再触发：必须同步清掉 hover，
    // 否则半透明底和控制条会永久残留
    if (next) setHover(false);
    setLocked(next);
  };
  const toggleTop = async () => {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const w = getCurrentWindow();
    const next = !alwaysTop;
    try {
      await w.setAlwaysOnTop(next);
    } catch {
      return; // 状态切换失败：保持原状态，不给假反馈
    }
    // 置顶偏好双写：localStorage 供本窗口 UI 快显，DB 供后端 re-show
    // 时断言（localStorage 在 WebKit 数据目录，DB 更可靠）
    try {
      localStorage.setItem(ALWAYS_TOP_KEY, next ? "1" : "0");
    } catch {}
    import("@tauri-apps/api/core")
      .then(({ invoke }) =>
        invoke("desktop_lyrics_set_always_top", { on: next })
      )
      .catch(() => {});
    setAlwaysTop(next);
    // 置顶切换触发 remap 后鼠标事件链可能短暂中断：3s 空闲兜底会收起
    // 灰底；光标真实移开的 mouseleave 也会正常触发
  };
  const startResize = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    void (async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().startResizeDragging("SouthEast");
    })().catch(() => {});
  };

  const startWindowDrag = (e: React.MouseEvent) => {
    if (e.button !== 0 || locked || e.detail > 1) return;
    if ((e.target as HTMLElement | null)?.closest("button, .dl-resize")) return;
    if (PLATFORM !== "windows") {
      const ox = e.screenX;
      const oy = e.screenY;
      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", cleanup);
      };
      const onMove = (ev: MouseEvent) => {
        if ((ev.buttons & 1) === 0) {
          cleanup();
          return;
        }
        if (Math.abs(ev.screenX - ox) > 3 || Math.abs(ev.screenY - oy) > 3) {
          cleanup();
          void import("@tauri-apps/api/core")
            .then(({ invoke }) => invoke("desktop_lyrics_start_drag"))
            .catch(() => {});
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", cleanup);
      return;
    }
    void import("@tauri-apps/api/core")
      .then(({ invoke }) => invoke("desktop_lyrics_start_drag"))
      .catch(() => {});
  };

  const showMainWindow = (e: React.MouseEvent) => {
    if (locked) return;
    if ((e.target as HTMLElement | null)?.closest("button, .dl-resize")) return;
    e.stopPropagation();
    void mediaControl("show");
  };

  const showChrome = !locked && (hover || DEBUG_HOVER);

  return (
    // 仅实际可见的歌词与悬停面板（.dl-card / .dl-group）响应悬停与拖拽，空白外边距不误触阴影
    <div className="dl-root">
      <div
        onDoubleClick={!TRANSPARENT ? showMainWindow : undefined}
        className={`dl-frame${!TRANSPARENT ? " is-opaque" : ""}${showChrome ? " is-hover" : ""}`}
      >
      <div className="dl-stage">
        <div
          onMouseDown={showChrome ? startWindowDrag : undefined}
          onDoubleClick={showMainWindow}
          onMouseMove={keepGroupHover}
          onMouseLeave={leaveGroupHover}
          className="dl-group"
        >
          <div
            onMouseDown={startWindowDrag}
            aria-hidden={!showChrome}
            className="dl-controls"
          >
          <button
            className="dl-btn dl-btn-lg"
            style={{ color: "rgba(255,255,255,0.88)" }}
            onClick={() => mediaControl("prev")}
            title={tr("上一首", "Previous")}
          >
            <SkipBack size={16} />
          </button>
          <button
            className="dl-btn dl-btn-lg"
            style={{ color: colors.sung }}
            onClick={() => mediaControl("toggle")}
            title={data.playing ? tr("暂停", "Pause") : tr("播放", "Play")}
          >
            {data.playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
          </button>
          <button
            className="dl-btn dl-btn-lg"
            style={{ color: "rgba(255,255,255,0.88)" }}
            onClick={() => mediaControl("next")}
            title={tr("下一首", "Next")}
          >
            <SkipForward size={16} />
          </button>
          <button className="dl-btn dl-btn-sm" onClick={() => mediaControl("compact_volume")}
            onWheel={(e) => void mediaControl("compact_step", -Math.sign(e.deltaY))}
            title={tr("音量 · 滚轮调节", "Volume · Scroll to adjust")}>
            <Volume2 size={16} />
          </button>
          <button className="dl-btn dl-btn-sm" onClick={() => mediaControl("compact_queue")}
            title={tr("播放列表", "Play queue")}>
            <ListMusic size={16} />
          </button>
          <span className="dl-sep" />
          {PLATFORM === "windows" && (
            <button className="dl-btn dl-btn-sm" onClick={() => mediaControl("dock_lyrics")}
              title={tr("切换到任务栏歌词", "Move lyrics to taskbar")}>
              <PanelBottom size={16} />
            </button>
          )}
          <button
            className="dl-btn dl-btn-sm"
            style={{ color: "rgba(255,255,255,0.88)" }}
            onClick={toggleLock}
            title={tr(
              "锁定：鼠标穿透歌词窗口（控制条随之隐藏），主窗口按 L 或托盘菜单解锁",
              "Lock: click-through lyrics window (hides controls); press L in main window or unlock from tray menu"
            )}
          >
            <LockOpen size={15} />
          </button>
          <button
            className="dl-btn dl-btn-sm"
            style={{ color: alwaysTop ? colors.sung : "rgba(255,255,255,0.88)" }}
            onClick={toggleTop}
            title={
              alwaysTop
                ? tr("已置顶（点击取消）", "Pinned on top (click to unpin)")
                : tr("置顶（点击后窗口总在最前）", "Pin always on top")
            }
          >
            <Pin size={15} fill={alwaysTop ? "currentColor" : "none"} />
          </button>
          <button
            className="dl-btn dl-btn-sm"
            style={{ color: "rgba(255,255,255,0.88)" }}
            onClick={close}
            title={tr("关闭", "Close")}
          >
            <X size={16} />
          </button>
          </div>
        <div
          onMouseDown={startWindowDrag}
          onMouseEnter={activateHover}
          onMouseMove={activateHover}
          className="dl-card"
        >
        {data.synced && active ? (
          <>
            <div
              ref={mainWrapRef}
              className={`dl-line-wrap${mainOverflowing ? " is-scrolling" : ""}`}
              style={{ textShadow: "0 1px 2px rgba(0,0,0,0.38)" }}
            >
              <div ref={mainTrackRef} className="dl-line-track">
                <div
                  className="dl-line-text"
                  style={{
                    fontSize: mainFont,
                    color: colors.unsung,
                  }}
                >
                  {active.text}
                </div>
                <div
                  ref={overlayRef}
                  className="dl-line-overlay"
                  aria-hidden
                >
                  <div
                    className="dl-line-text"
                    style={{
                      fontSize: mainFont,
                      color: colors.sung,
                    }}
                  >
                    {active.text}
                  </div>
                </div>
              </div>
            </div>
            {/* 副行：有翻译优先显示翻译（超长翻译随主行同步横滚，超长下一句自动往返平滑滚动） */}
            {layout.showSecond && sub && (
              <div
                ref={subWrapRef}
                className={`dl-sub-wrap${subOverflowing ? " is-scrolling" : ""}`}
              >
                <div
                  key={`${isActiveTrans ? "tr" : "nx"}:${sub}:${subPingPongPx}`}
                  ref={subTrackRef}
                  className={`dl-sub-track${subPingPongPx > 0 ? " is-pingpong" : ""}`}
                  style={{
                    fontSize: nextFont,
                    fontWeight: subScale >= 0.92 ? 700 : 550,
                    color: colors.next,
                    ...(subPingPongPx > 0
                      ? {
                          ["--dl-overflow" as string]: `${subPingPongPx}px`,
                          ["--dl-dur" as string]: `${Math.max(5.5, subPingPongPx / 26 + 3.4).toFixed(1)}s`,
                        }
                      : {}),
                  }}
                >
                  {sub}
                </div>
              </div>
            )}
          </>
        ) : (
          <div
            ref={subWrapRef}
            className={`dl-sub-wrap${subOverflowing ? " is-scrolling" : ""}`}
          >
            <div
              key={` fallback:${headerText || idleText}:${subPingPongPx}`}
              ref={subTrackRef}
              className={`dl-sub-track${subPingPongPx > 0 ? " is-pingpong" : ""}`}
              style={{
                fontSize: layout.title,
                fontWeight: 700,
                color: "rgba(255,255,255,0.85)",
                textShadow: "0 1px 2px rgba(0,0,0,0.38)",
                ...(subPingPongPx > 0
                  ? {
                      ["--dl-overflow" as string]: `${subPingPongPx}px`,
                      ["--dl-dur" as string]: `${Math.max(5.5, subPingPongPx / 26 + 3.4).toFixed(1)}s`,
                    }
                  : {}),
              }}
            >
              {headerText || idleText}
            </div>
          </div>
        )}
        </div>
      {/* The grip belongs to the visible lyric panel, even in a large saved window. */}
      {!locked && PLATFORM !== "macos" && (
        <div
          onMouseDown={startResize}
          className="dl-resize"
          title={tr("拖动调节歌词窗口大小", "Drag to resize lyrics window")}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden>
            <path
              d="M10.5 3.5 L3.5 10.5 M10.5 7.5 L7.5 10.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </div>
      )}
        </div>
      </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<DesktopLyrics />);
