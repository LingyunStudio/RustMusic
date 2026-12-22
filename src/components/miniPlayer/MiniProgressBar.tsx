import React, { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import { fmtTime } from "../../utils";

/** 独立底部进度条：隔离每 250ms 一次的 pos/dur 更新，避免 MiniPlayer 整树重渲染 */
export function MiniProgressBar({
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
  useEffect(() => () => {
    if (scrubRef.current != null) setScrubbing(false);
  }, [setScrubbing]);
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
      onDoubleClick={e => e.stopPropagation()}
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
