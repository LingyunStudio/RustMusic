import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Music2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import { findActiveLyricIndex } from "../../utils";
import type { MiniLayoutMetrics } from "./layoutMetrics";
import { MiniMultiLineLyrics } from "./MiniMultiLineLyrics";
import { MiniTimeReadout } from "./MiniTimeReadout";

/** 实时滚动/跑马灯歌词栏组件（单行紧凑模式与多行展开模式分治，隔离 pos 高频刷新） */
export function MiniLyricBar({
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

  useLayoutEffect(() => {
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
      setOverflow(measure.offsetWidth > container.clientWidth);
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
          <span className="whitespace-nowrap block leading-tight">{displayText}</span>
        )}
      </div>
      <MiniTimeReadout fontSize={layout.timeFontSize} />
    </div>
  );
}
