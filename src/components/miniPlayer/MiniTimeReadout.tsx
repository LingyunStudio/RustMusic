import { useStore } from "../../store";
import { fmtTime } from "../../utils";

/** 独立时间读数：隔离每 250ms 的 pos 刷新，避免歌词列表随时间跳动重渲染 */
export function MiniTimeReadout({ fontSize }: { fontSize: number }) {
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
