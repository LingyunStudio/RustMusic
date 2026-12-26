import { useEffect, useRef, useState } from "react";
import { useStore } from "../../store";
import { fmtTime } from "../../utils";
import Slider from "../Slider";

/** 中部进度区：时间 + 滑块 + 悬停时间气泡。pos/dur 的高频订阅隔离于此。 */
export function Playhead({ fallbackTotal }: { fallbackTotal: number }) {
  const pos = useStore((s) => s.pos);
  const dur = useStore((s) => s.dur);
  const seek = useStore((s) => s.seek);
  const setScrubbing = useStore((s) => s.setScrubbing);
  const total = dur || fallbackTotal || 0;
  const [dragVal, setDragVal] = useState<number | null>(null);
  const shown = dragVal ?? pos;
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const dragging = useRef(false);
  useEffect(() => () => {
    if (dragging.current) setScrubbing(false);
  }, [setScrubbing]);
  const barRef = useRef<HTMLDivElement>(null);
  const ratioOf = (clientX: number) => {
    const el = barRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0;
  };
  return (
    <div className="w-full max-w-[540px] flex items-center gap-3">
      <span className="text-[11px] text-[var(--ink-3)] tabular-nums w-9 text-right">
        {fmtTime(shown)}
      </span>
      <div
        ref={barRef}
        className="relative flex-1"
        onPointerMove={(e) => {
          if (dragVal != null) return;
          setHoverRatio(ratioOf(e.clientX));
        }}
        onPointerLeave={() => setHoverRatio(null)}
      >
        <Slider
          value={shown}
          max={total || 1}
          onChange={(v) => {
            if (dragVal == null) {
              dragging.current = true;
              setScrubbing(true);
              setHoverRatio(null);
            }
            setDragVal(v);
          }}
          onCommit={(v) => {
            dragging.current = false;
            setDragVal(null);
            seek(v);
          }}
          onCancel={() => {
            dragging.current = false;
            setDragVal(null);
            setScrubbing(false);
          }}
          className="w-full"
        />
        {hoverRatio != null && total > 0 && (
          <span
            data-skin-popup="player"
            className="pointer-events-none absolute -top-7 -translate-x-1/2 text-[10.5px] px-1.5 py-0.5 rounded-md text-[var(--ink)] glass-strong tabular-nums"
            style={{ left: `${hoverRatio * 100}%` }}
          >
            {fmtTime(hoverRatio * total)}
          </span>
        )}
      </div>
      <span className="text-[11px] text-[var(--ink-3)] tabular-nums w-9">
        {fmtTime(total)}
      </span>
    </div>
  );
}

