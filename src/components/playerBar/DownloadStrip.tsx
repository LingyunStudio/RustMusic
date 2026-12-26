import { useI18n } from "../../i18n";
import { useStore } from "../../store";

/** 独立订阅下载进度条：避免 1% 下载事件频繁触发整条 1300 行 PlayerBar 重渲染 */
export function DownloadStrip() {
  const { tr } = useI18n();
  const download = useStore((s) => s.download);
  const batchDownload = useStore((s) => s.batchDownload);
  if (batchDownload) {
    return (
      <div data-skin-popup="player" className="absolute left-8 right-8 -top-6 z-20 flex items-center gap-2 px-2.5 h-6 rounded-full glass-strong border border-[var(--line)] shadow-md text-[11px] text-[var(--ink-2)]">
        <span className="truncate font-medium text-[var(--ink)] max-w-[160px]">
          {tr(`下载「${batchDownload.playlistName}」`, `Downloading "${batchDownload.playlistName}"`)}
        </span>
        <span className="tabular-nums text-[var(--accent-strong)] shrink-0">
          {batchDownload.done}/{batchDownload.total}
        </span>
        <span className="truncate text-[var(--ink-3)] flex-1 min-w-0">
          {batchDownload.statusText
            ? batchDownload.statusText
            : `${batchDownload.currentTitle}${download ? ` · ${download.pct}%` : ""}`}
        </span>
        <div className="w-20 h-1.5 bg-[var(--shade)] rounded-full overflow-hidden shrink-0">
          <div
            className="h-full transition-[width] duration-300 rounded-full"
            style={{
              width: `${Math.min(
                100,
                Math.round(
                  ((batchDownload.done + (download ? download.pct / 100 : 0)) /
                    Math.max(1, batchDownload.total)) *
                    100
                )
              )}%`,
              background: "var(--accent)",
            }}
          />
        </div>
        <button
          className="btn-ghost !w-auto !px-1.5 !h-5 text-[10.5px] whitespace-nowrap text-[#e0533f] hover:bg-[#e0533f]/10 shrink-0"
          onClick={() => useStore.getState().cancelBatchDownload()}
          title={tr("立即取消歌单批量下载", "Cancel playlist batch download")}
        >
          {tr("取消下载", "Cancel")}
        </button>
      </div>
    );
  }
  if (!download) return null;
  return (
    <>
      <button
        data-skin-popup="player"
        className="absolute right-8 top-1 z-10 btn-ghost !w-auto !px-2 !h-6 text-[10px] whitespace-nowrap text-[var(--ink-3)] hover:text-[var(--ink)]"
        onClick={() => useStore.getState().cancelDownloadQueue()}
        title={tr("取消排队中的批量下载（正在执行的当前这一个不受影响）", "Cancel queued batch downloads (active download continues)")}
      >
        {tr("取消排队", "Cancel queue")}
      </button>
      <div className="absolute left-8 right-24 top-0 h-[3px] bg-[var(--shade)] rounded-full overflow-hidden">
        <div
          className="h-full transition-[width] duration-300 rounded-full"
          style={{
            width: `${download.pct}%`,
            background: "var(--accent)",
          }}
        />
      </div>
    </>
  );
}

