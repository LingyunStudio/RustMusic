//! 极简独立小窗模式（Mini Player）
//! 窗口缩成桌面独立悬浮小窗（~360x118），带实时同步歌词、整窗拖拽、全置顶、还原、最小化与完整播控。
import {
  Heart,
  Maximize2,
  Minus,
  Music2,
  Pause,
  Pin,
  PinOff,
  Play,
  SkipBack,
  SkipForward,
  X,
} from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { formatQualityLabel, useI18n } from "../i18n";
import { useStore } from "../store";
import CoverImg from "./CoverImg";
import { fmtTime } from "../utils";

/** 迷你窗口动态排版尺寸表（随窗口宽高实时计算，兼容极窄/宽扁/等比放大/高屏多行歌词） */
interface MiniLayoutMetrics {
  width: number;
  height: number;
  scale: number;
  isUltraCompact: boolean;
  padX: number;
  padTop: number;
  padBottom: number;
  headerGap: number;
  coverSize: number;
  coverRadius: number;
  coverIconSize: number;
  coverPlaceholderIcon: number;
  titleFont: number;
  artistFont: number;
  metaGap: number;
  qualityFont: number;
  qualityPadX: number;
  qualityPadY: number;
  winBtnSize: number;
  winIconSize: number;
  winCloseIconSize: number;
  winGap: number;
  ctrlBtnSize: number;
  ctrlIconSize: number;
  playBtnSize: number;
  playIconSize: number;
  ctrlGap: number;
  rightStackHeight: number;
  progressHeight: number;
  progressHoverHeight: number;
  thumbSize: number;
  lyric: {
    multiLine: boolean;
    availableHeight: number;
    barHeight: number;
    marginX: number;
    marginBottom: number;
    padX: number;
    padY: number;
    radius: number;
    fontSize: number;
    activeFontSize: number;
    subFontSize: number;
    timeFontSize: number;
    iconSize: number;
    gap: number;
    marqueeGap: number;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function computeMiniLayout(width: number, height: number): MiniLayoutMetrics {
  const safeW = Math.max(240, width || 360);
  const safeH = Math.max(64, height || 118);
  const isUltraCompact = safeH < 94;

  const scale = isUltraCompact
    ? clamp(Math.min(safeW / 360, safeH / 84), 0.78, 1.25)
    : clamp(Math.min(safeW / 360, safeH / 118), 0.84, 2.2);

  // 横向单独拉宽时在垂直安全裕度内温和提升字号与留白，让宽扁小窗也更有阅读舒展感
  const extraWidthRatio = clamp(safeW / 360 - scale, 0, 0.85);
  const fontBoost = isUltraCompact ? 0 : extraWidthRatio * 1.8;

  const padX = Math.round(clamp(12 * scale + extraWidthRatio * 6, 9, 28));
  const padTop = isUltraCompact
    ? Math.round(clamp(6 * scale, 4, 12))
    : Math.round(clamp(9 * scale, 6, 20));
  const padBottom = isUltraCompact
    ? Math.round(clamp(6 * scale, 4, 12))
    : Math.round(clamp(4 * scale, 3, 12));
  const headerGap = Math.round(clamp(12 * scale + extraWidthRatio * 4, 8, 26));

  const coverSize = Math.round(clamp(48 * scale, 36, 112));
  const coverRadius = Math.round(clamp(8 * scale, 6, 16));
  const coverIconSize = Math.round(clamp(17 * scale, 14, 34));
  const coverPlaceholderIcon = Math.round(clamp(20 * scale, 16, 42));

  const titleFont = Number(clamp(12.5 * scale + fontBoost, 11, 27).toFixed(1));
  const artistFont = Number(clamp(11 * scale + fontBoost * 0.75, 10, 22).toFixed(1));
  const metaGap = Math.round(clamp(6 * scale, 4, 12));
  const qualityFont = Number(clamp(8.5 * scale + fontBoost * 0.3, 8, 15).toFixed(1));
  const qualityPadX = Math.round(clamp(4 * scale, 3, 9));
  const qualityPadY = Math.round(clamp(1.2 * scale, 1, 3));

  const winBtnSize = Math.round(clamp(20 * scale, 17, 38));
  const winIconSize = Math.round(clamp(11 * scale, 10, 21));
  const winCloseIconSize = Math.round(clamp(12 * scale, 11, 22));
  const winGap = Math.round(clamp(2 * scale, 1, 6));

  const ctrlBtnSize = Math.round(clamp(24 * scale, 20, 44));
  const ctrlIconSize = Math.round(clamp(13 * scale, 11, 24));
  const playBtnSize = Math.round(clamp(26 * scale, 22, 48));
  const playIconSize = Math.round(clamp(12 * scale, 10, 22));
  const ctrlGap = Math.round(clamp(4 * scale, 2, 10));

  const rightStackHeight = Math.max(
    coverSize,
    winBtnSize + playBtnSize + Math.round(4 * scale)
  );

  const progressHeight = Math.round(clamp(3 * scale, 3, 6));
  const progressHoverHeight = progressHeight + 2;
  const thumbSize = Math.round(clamp(8 * scale, 8, 15));

  const lyricBarHeight = Math.round(
    clamp(25 * scale + (extraWidthRatio > 0.15 ? 2 : 0), 22, 54)
  );
  const lyricMarginX = Math.round(clamp(10 * scale + extraWidthRatio * 6, 8, 28));
  const lyricMarginBottom = Math.round(clamp(6 * scale, 5, 16));
  const lyricPadX = Math.round(clamp(10 * scale, 7, 20));
  const lyricPadY = Math.round(clamp(6 * scale, 5, 14));
  const lyricRadius = Math.round(clamp(6 * scale, 5, 14));
  const lyricFont = Number(clamp(11 * scale + fontBoost * 0.75, 10, 22).toFixed(1));
  const lyricActiveFont = Number(clamp(lyricFont * 1.14, 12, 25).toFixed(1));
  const lyricSubFont = Number(clamp(lyricFont * 0.88, 10, 18).toFixed(1));
  const lyricTimeFont = Number(clamp(9.5 * scale + fontBoost * 0.4, 9, 17).toFixed(1));
  const lyricIconSize = Math.round(clamp(11 * scale, 10, 22));
  const lyricGap = Math.round(clamp(6 * scale, 4, 12));
  const marqueeGap = Math.round(clamp(48 * scale, 36, 96));

  const estimatedHeaderHeight = padTop + rightStackHeight + padBottom;
  const lyricAvailableHeight = Math.max(
    0,
    safeH - estimatedHeaderHeight - progressHeight - lyricMarginBottom
  );
  // 垂直拉高且剩余空间足够展示多行歌词时，自动升级为多行同步歌词面板
  const multiLine =
    !isUltraCompact && lyricAvailableHeight >= Math.max(76, lyricBarHeight * 2.2);

  return {
    width: safeW,
    height: safeH,
    scale,
    isUltraCompact,
    padX,
    padTop,
    padBottom,
    headerGap,
    coverSize,
    coverRadius,
    coverIconSize,
    coverPlaceholderIcon,
    titleFont,
    artistFont,
    metaGap,
    qualityFont,
    qualityPadX,
    qualityPadY,
    winBtnSize,
    winIconSize,
    winCloseIconSize,
    winGap,
    ctrlBtnSize,
    ctrlIconSize,
    playBtnSize,
    playIconSize,
    ctrlGap,
    rightStackHeight,
    progressHeight,
    progressHoverHeight,
    thumbSize,
    lyric: {
      multiLine,
      availableHeight: lyricAvailableHeight,
      barHeight: lyricBarHeight,
      marginX: lyricMarginX,
      marginBottom: lyricMarginBottom,
      padX: lyricPadX,
      padY: lyricPadY,
      radius: lyricRadius,
      fontSize: lyricFont,
      activeFontSize: lyricActiveFont,
      subFontSize: lyricSubFont,
      timeFontSize: lyricTimeFont,
      iconSize: lyricIconSize,
      gap: lyricGap,
      marqueeGap,
    },
  };
}

/** 实时滚动/跑马灯歌词栏组件（隔离 pos 高频刷新，避免小窗主体每帧重渲染） */
function MiniLyricBar({
  onRestore,
  layout,
}: {
  onRestore: () => void;
  layout: MiniLayoutMetrics["lyric"];
}) {
  const { tr } = useI18n();
  const pos = useStore((s) => s.pos);
  const lyricOffsetMs = useStore((s) => s.lyricOffsetMs);
  const dur = useStore((s) => s.dur);
  const lyrics = useStore((s) => s.lyrics);
  const current = useStore((s) => s.current);
  const lyricsShowTrans = useStore((s) => s.lyricsShowTrans);

  // 预排序时间戳歌词
  const timedLines = useMemo(
    () =>
      lyrics?.synced
        ? lyrics.lines
            .filter((l) => l.timeMs != null && l.text.trim() !== "")
            .sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
        : [],
    [lyrics]
  );

  // 二分查找定位当前行索引
  const activeIdx = useMemo(() => {
    if (!timedLines.length) return -1;
    const lyricPos = Math.max(0, pos + (lyricOffsetMs ?? 0));
    let lo = 0;
    let hi = timedLines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((timedLines[mid].timeMs ?? 0) <= lyricPos) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }, [timedLines, pos, lyricOffsetMs]);

  const activeLyric = activeIdx >= 0 ? timedLines[activeIdx] : null;
  const prevLyric = activeIdx > 0 ? timedLines[activeIdx - 1] : null;
  const nextLyric =
    activeIdx >= 0 && activeIdx + 1 < timedLines.length ? timedLines[activeIdx + 1] : null;
  const next2Lyric =
    activeIdx >= 0 && activeIdx + 2 < timedLines.length ? timedLines[activeIdx + 2] : null;

  const lyricText = activeLyric?.text?.trim();
  const lyricTrans = lyricsShowTrans && activeLyric?.trans?.trim();

  const displayText = lyricText
    ? lyricTrans
      ? `${lyricText}  (${lyricTrans})`
      : lyricText
    : current
    ? tr("♪ 纯音乐 / 暂无滚动歌词", "♪ Instrumental / No synced lyrics")
    : tr("双击此处或右上角还原主窗口", "Double-click here or top-right to restore");

  // 单行模式歌词超长跑马灯：利用独立不可见标尺精确测量当前字号下的真实物理宽度
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    if (layout.multiLine) {
      setOverflow(false);
      return;
    }
    const check = () => {
      const container = containerRef.current;
      const measure = measureRef.current;
      if (!container || !measure || !displayText) {
        setOverflow(false);
        return;
      }
      setOverflow(measure.offsetWidth > container.clientWidth + 2);
    };

    check();
    const id = requestAnimationFrame(check);
    const el = containerRef.current;
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(check) : null;
    if (ro && el) ro.observe(el);
    window.addEventListener("resize", check);
    return () => {
      cancelAnimationFrame(id);
      ro?.disconnect();
      window.removeEventListener("resize", check);
    };
  }, [displayText, layout.fontSize, layout.multiLine]);

  if (layout.multiLine) {
    const showPrev =
      !!prevLyric && layout.availableHeight >= Math.max(120, layout.activeFontSize * 6.8);
    const showNext =
      !!nextLyric && layout.availableHeight >= Math.max(92, layout.activeFontSize * 5.0);
    const showNext2 =
      !!next2Lyric && layout.availableHeight >= Math.max(175, layout.activeFontSize * 9.5);

    return (
      <div
        onDoubleClick={onRestore}
        title={tr("双击还原主窗口", "Double-click to restore main window")}
        style={{
          marginLeft: layout.marginX,
          marginRight: layout.marginX,
          marginBottom: layout.marginBottom,
          paddingLeft: layout.padX,
          paddingRight: layout.padX,
          paddingTop: layout.padY,
          paddingBottom: layout.padY,
          borderRadius: layout.radius,
        }}
        className="flex-1 min-h-0 bg-[var(--shade)] border border-[var(--line)] flex flex-col justify-between overflow-hidden pointer-events-auto cursor-pointer"
      >
        {/* 顶栏：图标 + 专辑/歌词标签 + 播放时间 */}
        <div
          className="flex items-center justify-between shrink-0"
          style={{ gap: layout.gap }}
        >
          <div className="flex items-center min-w-0" style={{ gap: layout.gap }}>
            <Music2
              size={layout.iconSize}
              className="text-[var(--accent)] shrink-0 opacity-80"
            />
            <span
              className="text-[var(--ink-3)] truncate"
              style={{ fontSize: `${layout.timeFontSize}px`, lineHeight: 1.25 }}
            >
              {current?.album || tr("实时歌词", "Synced Lyrics")}
            </span>
          </div>
          <div
            className="font-mono text-[var(--ink-3)] tabular-nums shrink-0 opacity-80"
            style={{ fontSize: `${layout.timeFontSize}px`, lineHeight: 1.25 }}
          >
            {fmtTime(pos)} / {fmtTime(dur || current?.durationMs || 0)}
          </div>
        </div>

        {/* 中部：多行同步歌词主体 */}
        <div
          className="flex-1 min-h-0 flex flex-col items-center justify-center text-center overflow-hidden px-1 select-text"
          style={{ gap: Math.max(3, Math.round(layout.gap * 0.7)) }}
        >
          {lyricText ? (
            <>
              {showPrev && (
                <div
                  className="w-full truncate text-[var(--ink-3)] opacity-65 transition-all"
                  style={{ fontSize: `${layout.subFontSize}px`, lineHeight: 1.3 }}
                >
                  {prevLyric.text.trim()}
                </div>
              )}
              <div
                className="w-full font-semibold text-[var(--accent-strong)] line-clamp-2 break-words transition-all"
                style={{ fontSize: `${layout.activeFontSize}px`, lineHeight: 1.32 }}
                title={displayText}
              >
                {lyricText}
              </div>
              {lyricTrans && (
                <div
                  className="w-full text-[var(--ink-2)] truncate opacity-90"
                  style={{ fontSize: `${layout.subFontSize}px`, lineHeight: 1.3 }}
                >
                  {lyricTrans}
                </div>
              )}
              {showNext && (
                <div
                  className="w-full truncate text-[var(--ink-3)] opacity-75 transition-all"
                  style={{ fontSize: `${layout.subFontSize}px`, lineHeight: 1.3 }}
                >
                  {nextLyric.text.trim()}
                </div>
              )}
              {showNext2 && (
                <div
                  className="w-full truncate text-[var(--ink-3)] opacity-50 transition-all"
                  style={{ fontSize: `${layout.subFontSize}px`, lineHeight: 1.3 }}
                >
                  {next2Lyric.text.trim()}
                </div>
              )}
            </>
          ) : (
            <div
              className="w-full font-medium text-[var(--ink-2)] opacity-85 line-clamp-2"
              style={{ fontSize: `${layout.fontSize}px`, lineHeight: 1.35 }}
            >
              {displayText}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      onDoubleClick={onRestore}
      title={tr("双击还原主窗口", "Double-click to restore main window")}
      style={{
        marginLeft: layout.marginX,
        marginRight: layout.marginX,
        marginBottom: layout.marginBottom,
        paddingLeft: layout.padX,
        paddingRight: layout.padX,
        height: layout.barHeight,
        borderRadius: layout.radius,
        gap: layout.gap,
      }}
      className="bg-[var(--shade)] border border-[var(--line)] flex items-center overflow-hidden pointer-events-auto cursor-pointer shrink-0"
    >
      <Music2 size={layout.iconSize} className="text-[var(--accent)] shrink-0 opacity-80" />
      {/* 离屏标尺：与实际文字拥有完全一致的动态字号字体，用于准确计算文本在当前窗口尺寸下的真实物理宽度 */}
      <span
        ref={measureRef}
        aria-hidden="true"
        style={{ fontSize: `${layout.fontSize}px` }}
        className="fixed -left-[9999px] -top-[9999px] font-medium whitespace-nowrap pointer-events-none opacity-0 select-none"
      >
        {displayText}
      </span>
      <div
        ref={containerRef}
        style={{ fontSize: `${layout.fontSize}px` }}
        className={`flex-1 min-w-0 overflow-hidden font-medium text-[var(--accent-strong)] select-text ${
          overflow ? "marquee-wrap" : ""
        }`}
        title={displayText}
      >
        {overflow ? (
          <span
            key={`${displayText}-${layout.fontSize}`}
            className="marquee-inner inline-flex items-center whitespace-nowrap"
            style={{
              ["--dur" as string]: `${Math.max(6, displayText.length * 0.38)}s`,
            }}
          >
            <span>{displayText}</span>
            <span
              className="inline-block shrink-0"
              style={{ width: layout.marqueeGap }}
            />
            <span>{displayText}</span>
            <span
              className="inline-block shrink-0"
              style={{ width: layout.marqueeGap }}
            />
          </span>
        ) : (
          <span className="truncate block leading-tight">{displayText}</span>
        )}
      </div>
      <div
        style={{ fontSize: `${layout.timeFontSize}px` }}
        className="font-mono text-[var(--ink-3)] tabular-nums shrink-0 opacity-75"
      >
        {fmtTime(pos)} / {fmtTime(dur || current?.durationMs || 0)}
      </div>
    </div>
  );
}

/** 独立底部进度条：隔离每 250ms 一次的 pos/dur 更新，避免 MiniPlayer 整树重渲染 */
function MiniProgressBar({
  height,
  hoverHeight,
  thumbSize,
}: {
  height: number;
  hoverHeight: number;
  thumbSize: number;
}) {
  const { tr } = useI18n();
  const current = useStore((s) => s.current);
  const pos = useStore((s) => s.pos);
  const dur = useStore((s) => s.dur);
  const seek = useStore((s) => s.seek);
  const setScrubbing = useStore((s) => s.setScrubbing);
  const total = dur || current?.durationMs || 0;

  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const scrubRef = useRef<number | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  const getRatio = (clientX: number) => {
    const el = barRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const ratio = getRatio(e.clientX);
    setScrubbing(true);
    scrubRef.current = ratio;
    setScrubRatio(ratio);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrubRef.current != null) {
      const ratio = getRatio(e.clientX);
      scrubRef.current = ratio;
      setScrubRatio(ratio);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = scrubRef.current;
    scrubRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (ratio != null) {
      const targetPos = Math.round(ratio * total);
      setScrubRatio(null);
      // 由 playerSlice.seek 的 finally 在后端 seek 完成后统一解除 scrubbing 锁
      seek(targetPos);
    }
  };

  const handleScrubCancel = () => {
    if (scrubRef.current != null) {
      scrubRef.current = null;
      setScrubRatio(null);
      setScrubbing(false);
    }
  };

  const displayPos = scrubRatio != null ? Math.round(scrubRatio * total) : pos;
  const progressPercent = total > 0 ? Math.min(100, Math.max(0, (displayPos / total) * 100)) : 0;
  const active = hovered || scrubRatio != null;

  return (
    <div
      ref={barRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handleScrubCancel}
      onLostPointerCapture={handleScrubCancel}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{ height: active ? hoverHeight : height }}
      className="group relative w-full bg-[var(--line)] cursor-pointer transition-[height] duration-150 shrink-0"
      title={tr(
        `进度：${fmtTime(displayPos)} / ${fmtTime(total)}`,
        `Progress: ${fmtTime(displayPos)} / ${fmtTime(total)}`
      )}
    >
      <div
        className="h-full bg-[var(--accent)] transition-[width] duration-100 ease-linear pointer-events-none"
        style={{ width: `${progressPercent}%` }}
      />
      {/* 滑动小白点 */}
      <div
        className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rounded-full bg-white shadow ring-1 ring-black/15 transition-opacity pointer-events-none"
        style={{
          left: `${progressPercent}%`,
          width: thumbSize,
          height: thumbSize,
          opacity: active ? 1 : 0,
        }}
      />
    </div>
  );
}

export default function MiniPlayer() {
  const { tr } = useI18n();
  const current = useStore((s) => s.current);
  const playing = useStore((s) => s.playing);
  const togglePlay = useStore((s) => s.togglePlay);
  const next = useStore((s) => s.next);
  const prev = useStore((s) => s.prev);
  const setMiniPlayer = useStore((s) => s.setMiniPlayer);

  // 实时监测小窗尺寸，驱动文字、封面、按钮与歌词面板连续自适应缩放
  const rootRef = useRef<HTMLDivElement>(null);
  const [winSize, setWinSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== "undefined" ? window.innerWidth || 360 : 360,
    height: typeof window !== "undefined" ? window.innerHeight || 118 : 118,
  }));

  useEffect(() => {
    const el = rootRef.current;
    const syncSize = () => {
      const rect = el?.getBoundingClientRect();
      const width = Math.round(rect?.width || window.innerWidth || 360);
      const height = Math.round(rect?.height || window.innerHeight || 118);
      if (width <= 0 || height <= 0) return;
      setWinSize((prevSize) =>
        prevSize.width === width && prevSize.height === height
          ? prevSize
          : { width, height }
      );
    };

    syncSize();
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(syncSize) : null;
    if (ro && el) ro.observe(el);
    window.addEventListener("resize", syncSize);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", syncSize);
    };
  }, []);

  const layout = useMemo(
    () => computeMiniLayout(winSize.width, winSize.height),
    [winSize.width, winSize.height]
  );

  // 置顶状态
  const [pinned, setPinned] = useState(true);

  useEffect(() => {
    let disposed = false;
    import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        const top = await win.isAlwaysOnTop().catch(() => true);
        if (!disposed) setPinned(top);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);

  const handleTogglePin = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextPin = !pinned;
    setPinned(nextPin);
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setAlwaysOnTop(nextPin);
    } catch {}
  };

  const handleRestore = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setMiniPlayer(false);
  };

  const handleMinimize = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().minimize();
    } catch {}
  };

  const handleClose = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {}
  };

  // 收藏/喜欢状态
  const neteaseLiked = useStore((s) => s.neteaseLiked);
  const neteaseToggleLike = useStore((s) => s.neteaseToggleLike);
  const savedOnline = useStore((s) => s.savedOnline);
  const likedOnline = useStore((s) => s.likedOnline);
  const recentOnline = useStore((s) => s.recentOnline);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const toggleLike = useStore((s) => s.toggleLike);

  const isLiked = useMemo(() => {
    if (!current) return false;
    if (current.kind === "track") return !!current.liked;
    if (current.kind === "netease" && current.nid) {
      return !!(savedOnline[`netease-${current.nid}`] || neteaseLiked[current.nid]);
    }
    if (current.kind === "qq" && current.qid) {
      return (
        !!savedOnline[`qq-${current.qid}`] ||
        likedOnline.some((e) => e.kind === "qq" && e.onlineId === current.qid)
      );
    }
    if (current.kind === "kugou" && current.kgid) {
      return (
        !!savedOnline[`kugou-${current.kgid}`] ||
        likedOnline.some((e) => e.kind === "kugou" && e.onlineId === current.kgid)
      );
    }
    if (current.kind === "bilibili" && current.qid) {
      return (
        !!savedOnline[`bilibili-${current.qid}`] ||
        likedOnline.some((e) => e.kind === "bilibili" && e.onlineId === current.qid)
      );
    }
    if (current.kind === "navidrome" && current.qid) {
      return (
        !!savedOnline[`navidrome-${current.qid}`] ||
        likedOnline.some((e) => e.kind === "navidrome" && e.onlineId === current.qid)
      );
    }
    return false;
  }, [current, neteaseLiked, savedOnline, likedOnline]);

  const handleToggleLike = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!current) return;
    if (current.kind === "track" && current.id != null) {
      toggleLike(current.id);
    } else if (current.kind === "netease" && current.nid != null) {
      const nid = current.nid;
      if (!savedOnline[`netease-${nid}`] && neteaseLiked[nid]) {
        neteaseToggleLike(nid);
      } else {
        toggleLikeOnline({
          kind: "netease",
          id: nid,
          name: current.title,
          artist: current.artist,
          album: current.album,
          cover: current.cover,
          durationMs: current.durationMs,
          mediaMid: "",
          vip: false,
        });
      }
    } else if (current.kind === "qq" && current.qid != null) {
      const entry = [...likedOnline, ...recentOnline].find(
        (it) => it.kind === "qq" && it.onlineId === current.qid
      );
      toggleLikeOnline({
        kind: "qq",
        id: current.qid,
        name: current.title,
        artist: current.artist,
        album: current.album,
        cover: current.cover,
        durationMs: current.durationMs,
        mediaMid: entry?.mediaMid ?? "",
        vip: entry?.vip ?? false,
      });
    } else if (current.kind === "kugou" && current.kgid != null) {
      const entry = [...likedOnline, ...recentOnline].find(
        (it) => it.kind === "kugou" && it.onlineId === current.kgid
      );
      toggleLikeOnline({
        kind: "kugou",
        id: current.kgid,
        name: current.title,
        artist: current.artist,
        album: current.album,
        cover: current.cover,
        durationMs: current.durationMs,
        mediaMid: entry?.mediaMid ?? "",
        vip: entry?.vip ?? false,
      });
    } else if (current.kind === "bilibili" && current.qid != null) {
      toggleLikeOnline({
        kind: "bilibili",
        id: current.qid,
        name: current.title,
        artist: current.artist,
        album: current.album,
        cover: current.cover,
        durationMs: current.durationMs,
      });
    } else if (current.kind === "navidrome" && current.qid != null) {
      toggleLikeOnline({
        kind: "navidrome",
        id: current.qid,
        name: current.title,
        artist: current.artist,
        album: current.album,
        cover: current.cover,
        durationMs: current.durationMs,
      });
    }
  };

  return (
    <div
      ref={rootRef}
      data-tauri-drag-region
      onDoubleClick={handleRestore}
      title={tr("双击还原主窗口 · 拖拽移动", "Double-click to restore · Drag to move")}
      className="mini-player w-full h-full relative select-none flex flex-col overflow-hidden cursor-move"
    >
      {/* 上半部：封面 + 歌曲信息 + 播控/窗口按钮 */}
      <div
        className={`flex items-center pointer-events-none ${
          layout.lyric.multiLine ? "shrink-0" : "flex-1 min-h-0"
        }`}
        style={{
          gap: layout.headerGap,
          paddingLeft: layout.padX,
          paddingRight: layout.padX,
          paddingTop: layout.padTop,
          paddingBottom: layout.padBottom,
        }}
      >
        {/* 左侧封面 */}
        <div
          className="mini-cover relative shrink-0 overflow-hidden group cursor-pointer shadow-md pointer-events-auto"
          style={{
            width: layout.coverSize,
            height: layout.coverSize,
            borderRadius: layout.coverRadius,
          }}
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          onDoubleClick={handleRestore}
          title={
            playing
              ? tr("点击暂停 (双击还原主窗口)", "Click to pause (double-click to restore)")
              : tr("点击播放 (双击还原主窗口)", "Click to play (double-click to restore)")
          }
        >
          <CoverImg
            src={current?.cover}
            seed={current?.title ?? ""}
            className="w-full h-full object-cover"
            iconSize={layout.coverPlaceholderIcon}
          />
          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            {playing ? (
              <Pause size={layout.coverIconSize} className="text-white fill-current" />
            ) : (
              <Play size={layout.coverIconSize} className="text-white fill-current ml-0.5" />
            )}
          </div>
        </div>

        {/* 中间曲目信息 */}
        <div
          className="flex-1 min-w-0 pr-1 flex flex-col justify-center pointer-events-auto cursor-default"
          onDoubleClick={handleRestore}
        >
          <div
            className="font-semibold text-[var(--ink)] truncate leading-tight select-text"
            style={{ fontSize: `${layout.titleFont}px` }}
            title={current?.title ?? "RustMusic"}
          >
            {current?.title ?? tr("暂无播放曲目", "No Track Playing")}
          </div>

          <div
            className="flex items-center min-w-0"
            style={{ gap: layout.metaGap, marginTop: Math.max(3, Math.round(4 * layout.scale)) }}
          >
            <span
              className="text-[var(--ink-2)] truncate min-w-0 leading-snug select-text"
              style={{ fontSize: `${layout.artistFont}px` }}
              title={current?.artist ?? ""}
            >
              {current?.artist || tr("双击还原完整窗口", "Double-click to restore")}
            </span>
            {current?.quality && (
              <span
                className="mini-quality shrink-0 font-bold text-[var(--accent-strong)] rounded leading-none"
                style={{
                  fontSize: `${layout.qualityFont}px`,
                  paddingLeft: layout.qualityPadX,
                  paddingRight: layout.qualityPadX,
                  paddingTop: layout.qualityPadY,
                  paddingBottom: layout.qualityPadY,
                }}
              >
                {formatQualityLabel(current.quality)}
              </span>
            )}
          </div>
        </div>

        {/* 右侧：顶层窗口动作 + 底层播控 */}
        <div
          className="shrink-0 flex flex-col justify-between items-end pointer-events-auto"
          style={{ height: layout.rightStackHeight }}
        >
          {/* 顶排窗口控制按钮 */}
          <div className="flex items-center -mt-0.5" style={{ gap: layout.winGap }}>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] transition-colors"
              onClick={handleTogglePin}
              title={pinned ? tr("取消置顶", "Unpin") : tr("固定在最前", "Pin on Top")}
            >
              {pinned ? (
                <Pin size={layout.winIconSize} className="text-[var(--accent)] fill-current" />
              ) : (
                <PinOff size={layout.winIconSize} className="text-[var(--ink-3)]" />
              )}
            </button>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] text-[var(--ink-2)] hover:text-[var(--accent)] transition-colors"
              onClick={handleRestore}
              title={tr("还原完整主窗口", "Restore Main Window")}
            >
              <Maximize2 size={layout.winIconSize} />
            </button>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
              onClick={handleMinimize}
              title={tr("最小化", "Minimize")}
            >
              <Minus size={layout.winIconSize} />
            </button>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="flex items-center justify-center rounded hover:bg-red-500 hover:text-white text-[var(--ink-3)] transition-colors"
              onClick={handleClose}
              title={tr("关闭", "Close")}
            >
              <X size={layout.winCloseIconSize} />
            </button>
          </div>

          {/* 底排播控按钮 */}
          <div className="flex items-center" style={{ gap: layout.ctrlGap }}>
            <button
              style={{ width: layout.ctrlBtnSize, height: layout.ctrlBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] transition-colors"
              onClick={handleToggleLike}
              title={isLiked ? tr("取消喜欢", "Unlike") : tr("喜欢", "Like")}
            >
              <Heart
                size={layout.ctrlIconSize}
                className={
                  isLiked
                    ? "fill-[#e0533f] text-[#e0533f]"
                    : "text-[var(--ink-3)] hover:text-[var(--ink)]"
                }
              />
            </button>
            <button
              style={{ width: layout.ctrlBtnSize, height: layout.ctrlBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] text-[var(--ink-2)] hover:text-[var(--ink)] transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                prev();
              }}
              title={tr("上一首", "Previous")}
            >
              <SkipBack size={layout.ctrlIconSize} className="fill-current" />
            </button>
            <button
              style={{ width: layout.playBtnSize, height: layout.playBtnSize }}
              className="mini-play rounded-full flex items-center justify-center shrink-0 cursor-pointer shadow-sm"
              onClick={(e) => {
                e.stopPropagation();
                togglePlay();
              }}
              title={tr("播放/暂停 (空格)", "Play/Pause (Space)")}
            >
              {playing ? (
                <Pause size={layout.playIconSize} className="fill-current" />
              ) : (
                <Play size={layout.playIconSize} className="fill-current ml-0.5" />
              )}
            </button>
            <button
              style={{ width: layout.ctrlBtnSize, height: layout.ctrlBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] text-[var(--ink-2)] hover:text-[var(--ink)] transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                next();
              }}
              title={tr("下一首", "Next")}
            >
              <SkipForward size={layout.ctrlIconSize} className="fill-current" />
            </button>
          </div>
        </div>
      </div>

      {/* 中部：实时滚动歌词栏（极矮窗口自动隐藏避免挤压，高窗口自动扩展为多行歌词面板） */}
      {!layout.isUltraCompact && (
        <MiniLyricBar onRestore={handleRestore} layout={layout.lyric} />
      )}

      {/* 底部交互式进度条 */}
      <MiniProgressBar
        height={layout.progressHeight}
        hoverHeight={layout.progressHoverHeight}
        thumbSize={layout.thumbSize}
      />
    </div>
  );
}
