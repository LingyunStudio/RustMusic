import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Music2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import { applyLyricFill, clearLyricFill, findActiveLyricIndex, lyricLineProgress } from "../../utils";
import { clamp, type MiniLayoutMetrics } from "./layoutMetrics";
import { MiniTimeReadout } from "./MiniTimeReadout";

/** 多行平滑滚动同步歌词舞台：全高渐变遮罩、居中滚动、60fps 逐字染色、点击跳转与悬停微调 */
export function MiniMultiLineLyrics({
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
    lineRefs.current.length = timedLines.length;
    fillRefs.current.length = timedLines.length;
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
    if (!timedLines.length) {
      renderFrameRef.current = () => {};
      return;
    }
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
    return () => {
      if (curFillEl) clearLyricFill(curFillEl);
    };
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
                    seek(Math.max(0, l.timeMs - useStore.getState().lyricOffsetMs));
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
                    {isActive && (
                      <div className="lyric-fill-ov" aria-hidden="true">
                        <span>{text}</span>
                      </div>
                    )}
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
