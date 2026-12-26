import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";

/** 定时停止弹出菜单 */
export function SleepPopover({
  sleepAt,
  onSet,
  onMode,
  stopAfterTrack,
  stopAfterQueue,
  onClose,
  uiTheme,
  anchorRef,
}: {
  sleepAt: number | null;
  onSet: (min: number | null) => void;
  onMode: (mode: "track" | "queue" | null) => void;
  stopAfterTrack: boolean;
  stopAfterQueue: boolean;
  onClose: () => void;
  uiTheme: string;
  anchorRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { tr } = useI18n();
  const isLiquid = uiTheme === "liquid";
  const remainMin = sleepAt
    ? Math.max(1, Math.ceil((sleepAt - Date.now()) / 60000))
    : null;
  const [custom, setCustom] = useState("");
  const applyCustom = () => {
    const n = Math.round(Number(custom));
    if (!isFinite(n) || n <= 0) return;
    onSet(Math.min(1440, n));
    onClose();
  };

  // 点击弹层与触发按钮外部或按 Esc 自动关闭（不吞掉目标点击）
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      if (document.querySelector("[data-modal-layer]")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [anchorRef, onClose]);

  return (
    <div
      data-popup-menu
      data-skin-popup="player"
      className={`absolute ${
        isLiquid ? "bottom-[46px] min-w-[200px] p-2" : "bottom-[44px] min-w-[196px] p-1.5"
      } right-0 z-[61] rounded-2xl flex flex-col glass-strong anim-menu`}
      style={isLiquid ? undefined : { boxShadow: "var(--bar-shadow)" }}
    >
        {remainMin != null && (
          <div className="px-2.5 py-1 text-[11px] text-[var(--accent-strong)] font-semibold whitespace-nowrap">
            {tr(`剩余约 ${remainMin} 分钟`, `About ${remainMin} min left`)}
          </div>
        )}
        {[15, 30, 45, 60, 90].map((m) => (
          <button
            key={m}
            className={`w-full h-8 px-2.5 rounded-lg flex items-center text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left whitespace-nowrap ${
              isLiquid ? "transition-colors" : ""
            }`}
            onClick={() => {
              onSet(m);
              onClose();
            }}
          >
            {tr(`${m} 分钟后停止`, `Stop in ${m} min`)}
          </button>
        ))}
        <div className="my-1 h-px bg-[var(--line)]" />
        <button
          className={`w-full h-8 px-2.5 rounded-lg flex items-center text-[12.5px] hover:bg-[var(--shade-strong)] text-left whitespace-nowrap ${
            isLiquid ? "transition-colors " : ""
          }${
            stopAfterTrack ? "text-[var(--accent-strong)] font-semibold" : "text-[var(--ink)]"
          }`}
          onClick={() => {
            onMode("track");
            onClose();
          }}
        >
          {tr("播完当前歌曲后停止", "Stop after current track")}
        </button>
        <button
          className={`w-full h-8 px-2.5 rounded-lg flex items-center text-[12.5px] hover:bg-[var(--shade-strong)] text-left whitespace-nowrap ${
            isLiquid ? "transition-colors " : ""
          }${
            stopAfterQueue ? "text-[var(--accent-strong)] font-semibold" : "text-[var(--ink)]"
          }`}
          onClick={() => {
            onMode("queue");
            onClose();
          }}
        >
          {tr("播完当前列表后停止", "Stop after current queue")}
        </button>
        <div className="flex items-center gap-1 px-1 pt-1.5">
          <input
            type="number"
            min={1}
            max={1440}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && applyCustom()}
            placeholder={tr("自定义(分钟)", "Custom (min)")}
            className={
              isLiquid
                ? "w-full min-w-0 h-7 rounded-lg liquid-input px-2 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none"
                : "w-full min-w-0 h-7 rounded-lg bg-[var(--shade)] border border-[var(--line)] px-2 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
            }
          />
          <button
            className="btn-secondary !py-1 !px-2 text-[11px] shrink-0 disabled:opacity-50"
            onClick={applyCustom}
            disabled={!custom.trim() || !isFinite(Number(custom)) || Number(custom) <= 0}
            title={tr("按输入的分钟数定时", "Set custom timer (min)")}
          >
            {tr("确定", "Set")}
          </button>
        </div>
        {(sleepAt != null || stopAfterTrack || stopAfterQueue) && (
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center text-[12.5px] text-[#e0533f] hover:bg-[var(--shade-strong)] text-left whitespace-nowrap"
            onClick={() => {
              onSet(null);
              onMode(null);
              onClose();
            }}
          >
            {tr("取消定时", "Cancel Timer")}
          </button>
        )}
      </div>
  );
}

