import { LocateFixed } from "lucide-react";
import { useI18n } from "../i18n";

/** 弧线回到顶部图标：自右下优雅弯折上扬的流线箭头 + 顶部停靠横线 */
function CurvedTopArrow({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6.5 3.5H14.5" />
      <path d="M18.2 19.8C13.4 19.8 10.5 17.1 10.5 12.4V7.6" />
      <path d="M7.1 10.9L10.5 7.4L13.9 10.9" />
    </svg>
  );
}

/** 弧线直达底部图标：自左上柔和弯折下潜的流线箭头 + 底部停靠横线（180° 中心对称） */
function CurvedBottomArrow({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.5 20.5H17.5" />
      <path d="M5.8 4.2C10.6 4.2 13.5 6.9 13.5 11.6V16.4" />
      <path d="M10.1 13.1L13.5 16.6L16.9 13.1" />
    </svg>
  );
}

export default function LocateCurrentPill({
  show,
  onClick,
  onTop,
  onBottom,
  atTop = false,
  atBottom = false,
  className = "",
}: {
  show: boolean;
  onClick: () => void;
  onTop?: () => void;
  onBottom?: () => void;
  atTop?: boolean;
  atBottom?: boolean;
  className?: string;
}) {
  const { tr } = useI18n();
  if (!show) return null;

  const uiTheme =
    typeof document !== "undefined" ? document.documentElement.dataset.ui : "standard";
  const isLiquid = uiTheme === "liquid";
  const isSheep = uiTheme === "sheep";

  return (
    <div
      className={`pointer-events-none z-10 flex items-center justify-center anim-fade ${className}`}
    >
      <div
        className={`pointer-events-auto inline-flex items-center h-8 p-0.5 rounded-full glass-strong text-[12px] whitespace-nowrap shadow-lg ${
          isSheep
            ? "border border-[var(--sheep-gold-soft)]"
            : "border border-[var(--line)]"
        }`}
      >
        {onTop && (
          <>
            <button
              type="button"
              disabled={atTop}
              onClick={onTop}
              title={tr("回到顶部", "Back to Top")}
              aria-label={tr("回到顶部", "Back to Top")}
              className="w-7 h-7 rounded-full inline-flex items-center justify-center text-[var(--ink-2)] hover:text-[var(--accent-strong)] hover:bg-[var(--shade-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <CurvedTopArrow size={15} />
            </button>
            <span className="w-px h-3.5 bg-[var(--line)] shrink-0" />
          </>
        )}
        <button
          type="button"
          onClick={onClick}
          title={tr("定位到正在播放", "Locate Playing")}
          className={`h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[var(--accent-strong)] hover:text-[var(--accent)] hover:bg-[var(--shade-hover)] transition-colors cursor-pointer ${
            isLiquid ? "font-semibold" : "font-medium"
          }`}
        >
          <LocateFixed size={13} />
          <span>{tr("定位到正在播放", "Locate Playing")}</span>
        </button>
        {onBottom && (
          <>
            <span className="w-px h-3.5 bg-[var(--line)] shrink-0" />
            <button
              type="button"
              disabled={atBottom}
              onClick={onBottom}
              title={tr("直达底部", "Go to Bottom")}
              aria-label={tr("直达底部", "Go to Bottom")}
              className="w-7 h-7 rounded-full inline-flex items-center justify-center text-[var(--ink-2)] hover:text-[var(--accent-strong)] hover:bg-[var(--shade-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <CurvedBottomArrow size={15} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
