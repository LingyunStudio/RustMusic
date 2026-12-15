//! 极简独立小窗模式（Mini Player）
//! 窗口缩成桌面独立悬浮小窗（~360x118），带实时同步歌词、整窗拖拽、全置顶、还原、最小化与完整播控。
//! 拉高窗口后自动升级为全高平滑滚动同步歌词舞台：独立按歌词区尺寸放大排版、逐字染色、点击跳转与悬停微调。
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
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatQualityLabel, useI18n } from "../i18n";
import { useStore } from "../store";
import CoverImg from "./CoverImg";
import { applyLyricFill, clearLyricFill, fmtTime, lyricLineProgress } from "../utils";

const MINI_LYRIC_SCALE_KEY = "rustmusic.miniLyricFontScale";

function loadMiniLyricScale(): number {
  try {
    const v = Number(localStorage.getItem(MINI_LYRIC_SCALE_KEY));
    return Number.isFinite(v) && v >= 0.8 && v <= 1.35 ? v : 1;
  } catch {
    return 1;
  }
}

function saveMiniLyricScale(scale: number): void {
  try {
    localStorage.setItem(MINI_LYRIC_SCALE_KEY, String(scale));
  } catch {}
}

/** 迷你窗口动态排版尺寸表（随窗口宽高实时计算，顶栏与多行歌词舞台解耦缩放） */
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
    transFontSize: number;
    linePadY: number;
    linePadX: number;
    timeFontSize: number;
    iconSize: number;
    gap: number;
    marqueeGap: number;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function computeMiniLayout(
  width: number,
  height: number,
  userLyricScale: number
): MiniLayoutMetrics {
  const safeW = Math.max(240, width || 360);
  const safeH = Math.max(64, height || 118);
  const isUltraCompact = safeH < 94;

  const rawScale = isUltraCompact
    ? clamp(Math.min(safeW / 360, safeH / 84), 0.78, 1.25)
    : clamp(Math.min(safeW / 360, safeH / 118), 0.84, 1.68);

  // 拉高成歌词卡片窗时，顶栏在 1.12x 以上温和收敛，避免大窗顶栏臃肿挤压歌词舞台，且保持全程连续无跳变
  const heightExcess = isUltraCompact ? 0 : clamp((safeH - 150) / 140, 0, 1);
  const scale =
    rawScale <= 1.12
      ? rawScale
      : 1.12 + (rawScale - 1.12) * (1 - 0.56 * heightExcess);

  // 横向单独拉宽时在垂直安全裕度内温和提升字号与留白，让宽扁小窗也更有阅读舒展感
  const extraWidthRatio = clamp(safeW / 360 - scale, 0, 0.85);
  const fontBoost = isUltraCompact ? 0 : extraWidthRatio * 1.6;

  const padX = Math.round(clamp(12 * scale + extraWidthRatio * 5, 9, 24));
  const padTop = isUltraCompact
    ? Math.round(clamp(6 * scale, 4, 11))
    : Math.round(clamp(9 * scale, 6, 16));
  const padBottom = isUltraCompact
    ? Math.round(clamp(6 * scale, 4, 11))
    : Math.round(clamp((5.5 + heightExcess * 2.5) * scale, 4, 13));
  const headerGap = Math.round(clamp(11 * scale + extraWidthRatio * 3.5, 8, 22));

  const coverSize = Math.round(clamp(48 * scale, 36, 76));
  const coverRadius = Math.round(clamp(8 * scale, 6, 13));
  const coverIconSize = Math.round(clamp(17 * scale, 14, 28));
  const coverPlaceholderIcon = Math.round(clamp(20 * scale, 16, 32));

  const titleFont = Number(clamp(13 * scale + fontBoost, 11.5, 21).toFixed(1));
  const artistFont = Number(clamp(11.2 * scale + fontBoost * 0.65, 10, 17).toFixed(1));
  const metaGap = Math.round(clamp(6 * scale, 4, 10));
  const qualityFont = Number(clamp(8.5 * scale + fontBoost * 0.25, 8, 12.5).toFixed(1));
  const qualityPadX = Math.round(clamp(4.5 * scale, 3, 8));
  const qualityPadY = Math.round(clamp(1.4 * scale, 1, 3));

  const winBtnSize = Math.round(clamp(20 * scale, 17, 30));
  const winIconSize = Math.round(clamp(11.5 * scale, 10, 17));
  const winCloseIconSize = Math.round(clamp(12.5 * scale, 11, 18));
  const winGap = Math.round(clamp(2 * scale, 1, 5));

  const ctrlBtnSize = Math.round(clamp(24 * scale, 20, 36));
  const ctrlIconSize = Math.round(clamp(13 * scale, 11, 20));
  const playBtnSize = Math.round(clamp(26 * scale, 22, 40));
  const playIconSize = Math.round(clamp(12 * scale, 10, 18));
  const ctrlGap = Math.round(clamp(4 * scale, 2, 8));

  const rightStackHeight = Math.max(
    coverSize,
    winBtnSize + playBtnSize + Math.round(4 * scale)
  );

  const progressHeight = Math.round(clamp(3 * scale, 3, 5));
  const progressHoverHeight = progressHeight + 2;
  const thumbSize = Math.round(clamp(8 * scale, 8, 13));

  const lyricBarHeight = Math.round(
    clamp(27 * scale + (extraWidthRatio > 0.15 ? 2 : 0), 24, 46)
  );
  // 歌词卡片与顶栏左右严格对齐，保证视觉边界整洁统一
  const lyricMarginX = padX;
  const lyricMarginBottom = Math.round(clamp((6 + heightExcess * 2.5) * scale, 5, 14));

  const estimatedHeaderHeight = padTop + rightStackHeight + padBottom;
  const lyricAvailableHeight = Math.max(
    0,
    safeH - estimatedHeaderHeight - progressHeight - lyricMarginBottom
  );
  // 垂直拉高且剩余空间足够展示多行歌词时，自动升级为多行滚动歌词舞台
  const multiLine =
    !isUltraCompact && lyricAvailableHeight >= Math.max(76, lyricBarHeight * 2.2);

  // 多行歌词舞台按自身可用宽高独立计算字号，彻底摆脱窄顶栏 scale 的束缚
  const stageW = Math.max(220, safeW - lyricMarginX * 2);
  const stageH = lyricAvailableHeight;
  const wFactor = clamp(stageW / 320, 0.82, 2.6);
  const hFactor = clamp(stageH / 190, 0.72, 2.8);
  const rawStage = Math.pow(wFactor, 0.58) * Math.pow(hFactor, 0.42);
  const stageScale = clamp(
    rawStage <= 1.25 ? rawStage : 1.25 + (rawStage - 1.25) * 0.55,
    0.8,
    Math.min(wFactor * 1.25, hFactor * 1.35, 1.85)
  );
  const effectiveStageScale = stageScale * clamp(userLyricScale || 1, 0.8, 1.35);

  const lyricPadX = multiLine
    ? Math.round(clamp(12 * scale, 10, 20))
    : Math.round(clamp(10 * scale, 7, 18));
  const lyricPadY = multiLine
    ? Math.round(clamp(8 * scale, 6, 14))
    : Math.round(clamp(6 * scale, 5, 12));
  const lyricRadius = multiLine
    ? Math.round(clamp(10 * scale, 8, 16))
    : Math.round(clamp(7 * scale, 5, 12));

  const lyricFont = Number(clamp(12 * scale + fontBoost * 0.7, 11, 20).toFixed(1));
  const lyricActiveFont = Number(clamp(18.2 * effectiveStageScale, 15, 34).toFixed(1));
  const lyricSubFont = Number(clamp(13.0 * effectiveStageScale, 11.5, 22).toFixed(1));
  const lyricTransFont = Number(clamp(11.8 * effectiveStageScale, 10.5, 19).toFixed(1));
  const lyricLinePadY = Math.round(clamp(7.5 * stageScale, 5, 15));
  const lyricLinePadX = Math.round(clamp(10 * stageScale, 6, 24));
  const lyricTimeFont = Number(clamp(10.5 * scale + fontBoost * 0.3, 9.5, 14).toFixed(1));
  const lyricIconSize = Math.round(clamp(12 * scale, 10, 17));
  const lyricGap = Math.round(clamp(6 * scale, 4, 10));
  const marqueeGap = Math.round(clamp(48 * scale, 36, 96));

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
      transFontSize: lyricTransFont,
      linePadY: lyricLinePadY,
      linePadX: lyricLinePadX,
      timeFontSize: lyricTimeFont,
      iconSize: lyricIconSize,
      gap: lyricGap,
      marqueeGap,
    },
  };
}

/** 独立时间读数：隔离每 250ms 的 pos 刷新，避免歌词列表随时间跳动重渲染 */
function MiniTimeReadout({ fontSize }: { fontSize: number }) {
  const pos = useStore((s) => s.pos);
  const dur = useStore((s) => s.dur);
  const durationMs = useStore((s) => s.current?.durationMs ?? 0);
  return (
    <div
      className="font-mono text-[var(--ink-3)] tabular-nums shrink-0 opacity-80"
      style={{ fontSize: `${fontSize}px`, lineHeight: 1.25 }}
    >
      {fmtTime(pos)} / {fmtTime(dur || durationMs || 0)}
    </div>
  );
}

/** 根据时间戳列表二分定位当前播放行索引 */
function findActiveLyricIndex(
  timedLines: { timeMs: number | null }[],
  lyricPos: number
): number {
  if (!timedLines.length) return -1;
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
}

/** 多行平滑滚动同步歌词舞台：全高渐变遮罩、居中滚动、60fps 逐字染色、点击跳转与悬停微调 */
function MiniMultiLineLyrics({
  onRestore,
  layout,
  miniLyricScale,
  onAdjustScale,
  onResetScale,
}: {
  onRestore: () => void;
  layout: MiniLayoutMetrics["lyric"];
  miniLyricScale: number;
  onAdjustScale: (delta: number) => void;
  onResetScale: () => void;
}) {
  const { tr } = useI18n();
  const lyrics = useStore((s) => s.lyrics);
  const lyricsLoading = useStore((s) => s.lyricsLoading);
  const current = useStore((s) => s.current);
  const playing = useStore((s) => s.playing);
  const lyricsShowTrans = useStore((s) => s.lyricsShowTrans);
  const setLyricsShowTrans = useStore((s) => s.setLyricsShowTrans);
  const seek = useStore((s) => s.seek);

  const timedLines = useMemo(
    () =>
      lyrics?.synced
        ? lyrics.lines
            .filter((l) => l.timeMs != null && l.text.trim() !== "")
            .sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
        : [],
    [lyrics]
  );

  const plainLines = useMemo(
    () =>
      !lyrics?.synced && lyrics?.lines?.length
        ? lyrics.lines.map((l) => l.text.trim()).filter(Boolean)
        : [],
    [lyrics]
  );

  const hasTrans = useMemo(
    () => timedLines.some((l) => l.trans != null && l.trans.trim() !== ""),
    [timedLines]
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const fillRefs = useRef<(HTMLDivElement | null)[]>([]);
  const anchorRef = useRef({ pos: 0, at: performance.now() });
  const lastActiveRef = useRef(-1);
  const userScrollUntilRef = useRef(0);
  const resumeTimerRef = useRef<number | null>(null);
  const renderFrameRef = useRef<() => void>(() => {});
  const [activeIdx, setActiveIdx] = useState(-1);
  const [viewportH, setViewportH] = useState(() => Math.max(96, layout.availableHeight - 30));

  const scrollToLine = useCallback((idx: number, instant: boolean) => {
    const container = scrollRef.current;
    if (!container) return;
    if (idx < 0) {
      container.scrollTo({ top: 0, behavior: "auto" });
      return;
    }
    const cur = lineRefs.current[idx];
    if (!cur) return;
    const targetTop = Math.max(
      0,
      cur.offsetTop - container.clientHeight / 2 + cur.clientHeight / 2
    );
    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    container.scrollTo({
      top: targetTop,
      behavior: instant || reducedMotion ? "auto" : "smooth",
    });
  }, []);

  // 监测歌词视口真实高度变化：动态更新上下居中留白，并在缩放时即时锁定当前行居中
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const syncViewport = () => {
      const h = Math.round(el.clientHeight);
      if (h > 0) {
        setViewportH((prev) => (prev === h ? prev : h));
      }
      if (performance.now() >= userScrollUntilRef.current) {
        scrollToLine(lastActiveRef.current, true);
      }
    };
    syncViewport();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncViewport) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [scrollToLine]);

  // 同步外部播放进度锚点（脱离 React render 循环，零 250ms 整表重渲染）
  useEffect(() => {
    const st0 = useStore.getState();
    anchorRef.current = { pos: st0.pos, at: performance.now() };
    let lastPos = st0.pos;
    let lastPlaying = st0.playing;
    let lastOffset = st0.lyricOffsetMs;
    return useStore.subscribe((s) => {
      if (s.pos !== lastPos || s.playing !== lastPlaying || s.lyricOffsetMs !== lastOffset) {
        anchorRef.current = { pos: s.pos, at: performance.now() };
        lastPos = s.pos;
        lastPlaying = s.playing;
        lastOffset = s.lyricOffsetMs;
        renderFrameRef.current();
      }
    });
  }, []);

  // 切歌或歌词重载时复位索引与逐字染色状态
  useEffect(() => {
    for (const el of fillRefs.current) {
      if (el) clearLyricFill(el);
    }
    lineRefs.current = [];
    fillRefs.current = [];
    lastActiveRef.current = -1;
    prevMountedIdxRef.current = -1;
    userScrollUntilRef.current = 0;
    if (resumeTimerRef.current != null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    setActiveIdx(-1);
    scrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [timedLines]);

  // 60fps 逐字染色与行切换驱动（播放中 rAF，暂停/隐藏自动休眠）
  useEffect(() => {
    if (!timedLines.length) return;
    const tick = () => {
      const a = anchorRef.current;
      const st = useStore.getState();
      const dur = st.dur;
      const speed = st.speed;
      const raw = a.pos + (st.playing ? (performance.now() - a.at) * speed : 0);
      const posNow = dur > 0 ? Math.min(raw, dur) : raw;
      const lyricPos = Math.max(0, posNow + (st.lyricOffsetMs ?? 0));

      const nextIdx = findActiveLyricIndex(timedLines, lyricPos);
      if (nextIdx !== lastActiveRef.current) {
        const prevFillEl = fillRefs.current[lastActiveRef.current];
        if (prevFillEl) clearLyricFill(prevFillEl);
        lastActiveRef.current = nextIdx;
        setActiveIdx(nextIdx);
        // 等 React 提交新行的 .active 类与高字号排版后，由 useLayoutEffect 统一计算逐字染色与居中滚动
        return;
      }

      if (nextIdx >= 0) {
        const fillEl = fillRefs.current[nextIdx];
        if (fillEl) {
          const line = timedLines[nextIdx];
          const start = line.timeMs ?? 0;
          const end =
            nextIdx + 1 < timedLines.length
              ? (timedLines[nextIdx + 1].timeMs ?? start + 5000)
              : start + 5000;
          const fill = lyricLineProgress(line, lyricPos, end);
          applyLyricFill(fillEl, fill);
        }
      }
    };

    renderFrameRef.current = tick;
    tick();
    if (!playing) return;

    let raf = 0;
    let lastTick = 0;
    const loop = (now: number) => {
      raf = 0;
      if (document.hidden) return;
      if (now - lastTick >= 14) {
        lastTick = now;
        tick();
      }
      raf = requestAnimationFrame(loop);
    };
    const onVis = () => {
      if (!document.hidden && !raf) {
        lastTick = performance.now();
        tick();
        raf = requestAnimationFrame(loop);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    if (!document.hidden) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [timedLines, playing]);

  // 切行后在 DOM 按新字号完成排版后再读取几何并居中滚动，确保高字号折行也能精确对齐中轴
  const prevMountedIdxRef = useRef(-1);
  useLayoutEffect(() => {
    if (!timedLines.length) return;
    const isInitialJump = prevMountedIdxRef.current < 0;
    prevMountedIdxRef.current = activeIdx;
    const curFillEl = fillRefs.current[activeIdx];
    if (curFillEl) clearLyricFill(curFillEl);
    if (performance.now() >= userScrollUntilRef.current) {
      scrollToLine(activeIdx, isInitialJump);
    }
    renderFrameRef.current();
  }, [activeIdx, timedLines, scrollToLine]);

  // 窗口缩放、字号微调或翻译开关变化时：重新计算逐字折行遮罩并即刻居中当前行
  useLayoutEffect(() => {
    if (!timedLines.length) return;
    const curFillEl = fillRefs.current[lastActiveRef.current];
    if (curFillEl) clearLyricFill(curFillEl);
    if (performance.now() >= userScrollUntilRef.current) {
      scrollToLine(lastActiveRef.current, true);
    }
    renderFrameRef.current();
  }, [
    layout.activeFontSize,
    layout.subFontSize,
    layout.linePadY,
    lyricsShowTrans,
    viewportH,
    timedLines,
    scrollToLine,
  ]);

  // 用户滚轮浏览歌词时短暂让出自动居中，3.5s 静止后平滑回到当前唱行
  const handleManualScrollIntent = useCallback(() => {
    if (!timedLines.length) return;
    userScrollUntilRef.current = performance.now() + 3500;
    if (resumeTimerRef.current != null) window.clearTimeout(resumeTimerRef.current);
    resumeTimerRef.current = window.setTimeout(() => {
      resumeTimerRef.current = null;
      if (performance.now() >= userScrollUntilRef.current - 50) {
        scrollToLine(lastActiveRef.current, false);
      }
    }, 3550);
  }, [timedLines.length, scrollToLine]);

  useEffect(
    () => () => {
      if (resumeTimerRef.current != null) window.clearTimeout(resumeTimerRef.current);
    },
    []
  );

  const centerPad = Math.max(24, Math.round(viewportH * 0.44));
  const scalePct = Math.round(miniLyricScale * 100);

  return (
    <div
      style={{
        marginLeft: layout.marginX,
        marginRight: layout.marginX,
        marginBottom: layout.marginBottom,
        borderRadius: layout.radius,
      }}
      className="mini-lyric-stage group/lyric flex-1 min-h-0 flex flex-col overflow-hidden pointer-events-auto"
    >
      {/* 顶栏：低干扰专辑/状态标签 + 悬停微调工具 + 时间读数（双击还原主窗） */}
      <div
        onDoubleClick={onRestore}
        title={tr("双击还原主窗口", "Double-click to restore main window")}
        className="flex items-center justify-between shrink-0 cursor-pointer"
        style={{
          paddingLeft: layout.padX,
          paddingRight: layout.padX,
          paddingTop: layout.padY,
          paddingBottom: Math.max(3, Math.round(layout.padY * 0.5)),
          gap: layout.gap,
        }}
      >
        <div className="flex items-center min-w-0" style={{ gap: layout.gap }}>
          <Music2
            size={layout.iconSize}
            className="text-[var(--accent)] shrink-0 opacity-85"
          />
          <span
            className="text-[var(--ink-3)] truncate"
            style={{ fontSize: `${layout.timeFontSize}px`, lineHeight: 1.25 }}
          >
            {current?.album || tr("实时歌词", "Synced Lyrics")}
          </span>
        </div>

        <div className="flex items-center shrink-0" style={{ gap: Math.max(4, layout.gap) }}>
          {/* 悬停浮现轻量化歌词控制（平时完全隐身，键盘聚焦或悬停时呈现） */}
          {(timedLines.length > 0 || plainLines.length > 0) && (
            <div
              className="flex items-center gap-0.5 opacity-0 group-hover/lyric:opacity-100 has-[:focus-visible]:opacity-100 transition-opacity duration-150"
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {hasTrans && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLyricsShowTrans(!lyricsShowTrans);
                  }}
                  style={{ fontSize: `${Math.max(9.5, layout.timeFontSize - 0.5)}px` }}
                  className={`px-1.5 py-0.5 rounded leading-none transition-colors cursor-pointer ${
                    lyricsShowTrans
                      ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                      : "text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                  }`}
                  title={lyricsShowTrans ? tr("隐藏翻译", "Hide translation") : tr("显示翻译", "Show translation")}
                >
                  {tr("译", "TR")}
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAdjustScale(-0.1);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onResetScale();
                }}
                disabled={miniLyricScale <= 0.81}
                style={{ fontSize: `${Math.max(9.5, layout.timeFontSize - 0.5)}px` }}
                className="px-1 py-0.5 rounded leading-none text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)] disabled:opacity-35 transition-colors font-semibold cursor-pointer"
                title={tr(`减小歌词字号（当前 ${scalePct}%，双击重置）`, `Smaller lyrics (${scalePct}%, double-click to reset)`)}
              >
                A-
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAdjustScale(0.1);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onResetScale();
                }}
                disabled={miniLyricScale >= 1.34}
                style={{ fontSize: `${Math.max(9.5, layout.timeFontSize - 0.5)}px` }}
                className="px-1 py-0.5 rounded leading-none text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)] disabled:opacity-35 transition-colors font-semibold cursor-pointer"
                title={tr(`增大歌词字号（当前 ${scalePct}%，双击重置）`, `Larger lyrics (${scalePct}%, double-click to reset)`)}
              >
                A+
              </button>
            </div>
          )}

          <MiniTimeReadout fontSize={layout.timeFontSize} />
        </div>
      </div>

      {/* 主舞台：全高可滚动歌词视口（带柔和上下羽化遮罩） */}
      {timedLines.length > 0 ? (
        <div
          ref={scrollRef}
          onWheel={handleManualScrollIntent}
          onTouchMove={handleManualScrollIntent}
          className="relative flex-1 min-h-0 overflow-y-auto mini-lyrics-mask cursor-default"
          style={{
            paddingLeft: Math.max(6, Math.round(layout.padX * 0.6)),
            paddingRight: Math.max(6, Math.round(layout.padX * 0.6)),
          }}
        >
          <div
            className="flex flex-col items-center"
            style={{
              paddingTop: centerPad,
              paddingBottom: centerPad,
            }}
          >
            {timedLines.map((l, i) => {
              const isActive = i === activeIdx;
              const dist = activeIdx >= 0 ? Math.abs(i - activeIdx) : i;
              const opacity = isActive
                ? 1
                : activeIdx < 0 && i === 0
                  ? 0.8
                  : i === activeIdx + 1
                    ? 0.78
                    : dist === 1
                      ? 0.66
                      : dist === 2
                        ? 0.52
                        : 0.36;
              const text = l.text.trim();
              const trans = lyricsShowTrans ? l.trans?.trim() : "";

              return (
                <div
                  key={`${i}-${l.timeMs}`}
                  ref={(el) => {
                    lineRefs.current[i] = el;
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (l.timeMs == null) return;
                    userScrollUntilRef.current = 0;
                    if (resumeTimerRef.current != null) {
                      window.clearTimeout(resumeTimerRef.current);
                      resumeTimerRef.current = null;
                    }
                    seek(l.timeMs);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  style={{
                    paddingTop: isActive ? layout.linePadY + 2 : layout.linePadY,
                    paddingBottom: isActive ? layout.linePadY + 2 : layout.linePadY,
                    paddingLeft: layout.linePadX,
                    paddingRight: layout.linePadX,
                    opacity,
                  }}
                  className={`mini-lyric-row w-full rounded-lg text-center cursor-pointer select-text transition-[opacity,background-color] duration-300 ${
                    isActive
                      ? "is-active"
                      : "hover:!opacity-95 hover:bg-[var(--shade-hover)]"
                  }`}
                  title={tr("点击跳转到此句", "Click to seek to this line")}
                >
                  <div
                    ref={(el) => {
                      fillRefs.current[i] = el;
                    }}
                    className={`mini-lyric-main lyric-fill break-words ${isActive ? "active" : ""}`}
                    style={{
                      fontSize: `${isActive ? layout.activeFontSize : layout.subFontSize}px`,
                      fontWeight: isActive ? 700 : 500,
                      lineHeight: isActive ? 1.38 : 1.44,
                      letterSpacing: isActive ? "0.01em" : "0em",
                    }}
                  >
                    {text}
                    <div className="lyric-fill-ov" aria-hidden="true">
                      <span>{text}</span>
                    </div>
                  </div>
                  {trans && (
                    <div
                      className="mini-lyric-trans text-[var(--ink-2)] break-words"
                      style={{
                        fontSize: `${
                          isActive
                            ? layout.transFontSize
                            : Math.max(10.5, Number((layout.transFontSize * 0.9).toFixed(1)))
                        }px`,
                        lineHeight: 1.38,
                        marginTop: isActive ? 4 : 2,
                        opacity: isActive ? 0.88 : 0.72,
                      }}
                    >
                      {trans}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : plainLines.length > 0 ? (
        <div
          className="relative flex-1 min-h-0 overflow-y-auto mini-lyrics-mask cursor-default select-text"
          style={{
            paddingLeft: layout.padX,
            paddingRight: layout.padX,
          }}
        >
          <div
            className="flex flex-col items-center text-center"
            style={{
              paddingTop: Math.max(16, Math.round(layout.padY * 2)),
              paddingBottom: Math.max(20, Math.round(layout.padY * 2.5)),
              gap: Math.max(8, layout.linePadY),
            }}
          >
            {plainLines.map((line, i) => (
              <p
                key={i}
                className="w-full text-[var(--ink-2)] break-words m-0"
                style={{
                  fontSize: `${layout.subFontSize}px`,
                  lineHeight: 1.5,
                }}
              >
                {line}
              </p>
            ))}
          </div>
        </div>
      ) : (
        <div
          onDoubleClick={onRestore}
          title={tr("双击还原主窗口", "Double-click to restore main window")}
          className="flex-1 min-h-0 flex flex-col items-center justify-center text-center cursor-pointer px-4"
          style={{ gap: Math.max(6, Math.round(layout.gap * 1.1)) }}
        >
          <Music2
            size={Math.round(clamp(layout.activeFontSize * 1.15, 20, 32))}
            className="text-[var(--ink-3)] opacity-45"
          />
          <div
            className="font-medium text-[var(--ink-2)] opacity-80 line-clamp-2"
            style={{
              fontSize: `${Math.max(13, layout.subFontSize)}px`,
              lineHeight: 1.45,
            }}
          >
            {lyricsLoading
              ? tr("正在加载歌词…", "Loading lyrics…")
              : current
                ? tr("纯音乐 / 暂无滚动歌词", "Instrumental / No synced lyrics")
                : tr("双击此处或右上角还原主窗口", "Double-click here or top-right to restore")}
          </div>
        </div>
      )}
    </div>
  );
}

/** 实时滚动/跑马灯歌词栏组件（单行紧凑模式与多行展开模式分治，隔离 pos 高频刷新） */
function MiniLyricBar({
  onRestore,
  layout,
  miniLyricScale,
  onAdjustScale,
  onResetScale,
}: {
  onRestore: () => void;
  layout: MiniLayoutMetrics["lyric"];
  miniLyricScale: number;
  onAdjustScale: (delta: number) => void;
  onResetScale: () => void;
}) {
  const { tr } = useI18n();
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

  // 仅在单行模式下跟踪当前行索引（仅在真正换行时更新 state，零 250ms 无效重渲染）
  const [singleActiveIdx, setSingleActiveIdx] = useState(-1);
  useEffect(() => {
    if (layout.multiLine) return;
    const syncIdx = (pos: number, offset: number) => {
      const idx = findActiveLyricIndex(timedLines, Math.max(0, pos + offset));
      setSingleActiveIdx((prev) => (prev === idx ? prev : idx));
    };
    const st0 = useStore.getState();
    syncIdx(st0.pos, st0.lyricOffsetMs ?? 0);
    let lastPos = st0.pos;
    let lastOffset = st0.lyricOffsetMs ?? 0;
    return useStore.subscribe((s) => {
      const off = s.lyricOffsetMs ?? 0;
      if (s.pos !== lastPos || off !== lastOffset) {
        lastPos = s.pos;
        lastOffset = off;
        syncIdx(s.pos, off);
      }
    });
  }, [timedLines, layout.multiLine]);

  const activeLyric =
    !layout.multiLine && singleActiveIdx >= 0 ? timedLines[singleActiveIdx] : null;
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
    return (
      <MiniMultiLineLyrics
        onRestore={onRestore}
        layout={layout}
        miniLyricScale={miniLyricScale}
        onAdjustScale={onAdjustScale}
        onResetScale={onResetScale}
      />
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
      className="mini-lyric-bar flex items-center overflow-hidden pointer-events-auto cursor-pointer shrink-0"
    >
      <Music2 size={layout.iconSize} className="text-[var(--accent)] shrink-0 opacity-85" />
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
      <MiniTimeReadout fontSize={layout.timeFontSize} />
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

  const [miniLyricScale, setMiniLyricScale] = useState<number>(loadMiniLyricScale);

  const handleAdjustLyricScale = useCallback((delta: number) => {
    setMiniLyricScale((prevScale) => {
      const nextScale = Number(clamp(prevScale + delta, 0.8, 1.35).toFixed(2));
      saveMiniLyricScale(nextScale);
      return nextScale;
    });
  }, []);

  const handleResetLyricScale = useCallback(() => {
    setMiniLyricScale(1);
    saveMiniLyricScale(1);
  }, []);

  // 实时监测小窗尺寸，驱动文字、封面、按钮与歌词舞台连续自适应缩放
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
    () => computeMiniLayout(winSize.width, winSize.height, miniLyricScale),
    [winSize.width, winSize.height, miniLyricScale]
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

      {/* 中部：实时滚动歌词栏（极矮窗口自动隐藏避免挤压，高窗口自动扩展为多行滚动歌词舞台） */}
      {!layout.isUltraCompact && (
        <MiniLyricBar
          onRestore={handleRestore}
          layout={layout.lyric}
          miniLyricScale={miniLyricScale}
          onAdjustScale={handleAdjustLyricScale}
          onResetScale={handleResetLyricScale}
        />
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
