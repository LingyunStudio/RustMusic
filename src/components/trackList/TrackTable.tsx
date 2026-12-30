import type { ReactNode } from "react";
import { useI18n } from "../../i18n";

// 表头和曲目行共用列宽。窄面板缩小固定列，给歌名和操作按钮留出空间。
const columns =
  "grid items-center grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] gap-4 " +
  "@max-[800px]:grid-cols-[40px_minmax(220px,3fr)_minmax(70px,2fr)_64px_108px] @max-[800px]:gap-2";

export const trackTableRowClass = `group ${columns} h-[60px] px-4 cursor-default`;

export function TrackTable({
  children,
  isLiquid,
  showHeader = true,
}: {
  children: ReactNode;
  isLiquid: boolean;
  showHeader?: boolean;
}) {
  const { tr } = useI18n();

  return (
    <div className="@container flex flex-col flex-1 min-h-0">
      {showHeader && (
        <div
          className={`${columns} h-9 px-6 border-b border-[var(--line)] text-[11px] font-semibold text-[var(--ink-3)] tracking-wider select-none shrink-0 ${
            isLiquid ? "bg-[var(--liquid-glass-bg-subtle)]" : ""
          }`}
        >
          <span className="text-center">#</span>
          <span className="pl-1">{tr("歌曲", "TITLE")}</span>
          <span>{tr("专辑", "ALBUM")}</span>
          <span className="text-right">{tr("时长", "DURATION")}</span>
          <span className="text-right pr-2">{tr("操作", "ACTIONS")}</span>
        </div>
      )}
      {children}
    </div>
  );
}

export function PlayingBars({ playing }: { playing: boolean }) {
  return (
    <span aria-hidden="true" className={`eq-bars shrink-0 ${playing ? "" : "paused"}`}>
      <i />
      <i />
      <i />
    </span>
  );
}
