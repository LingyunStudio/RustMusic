import type { RefObject } from "react";
import {
  Download,
  FileDown,
  FileUp,
  ListChecks,
  ListMusic,
  MoreHorizontal,
  Pencil,
  Play,
  Search,
  Shuffle,
  Trash2,
  X,
} from "lucide-react";
import CoverImg from "../../components/CoverImg";
import { useI18n } from "../../i18n";
import type { Playlist } from "../../types";

export function PlaylistHeader({
  pl,
  listCount,
  windowed,
  isLiquid,
  isSkeuo,
  playlistOnlineCount,
  batchDownloadBusy,
  batchMode,
  moreOpen,
  setMoreOpen,
  search,
  setSearch,
  searchRef,
  onPlayAll,
  onShuffle,
  onOpenDownload,
  onToggleBatch,
  onOpenRename,
  onExportM3u,
  onImportM3u,
  onOpenDelete,
}: {
  pl: Playlist;
  listCount: number;
  windowed: boolean;
  isLiquid: boolean;
  isSkeuo: boolean;
  playlistOnlineCount: number;
  batchDownloadBusy: boolean;
  batchMode: boolean;
  moreOpen: boolean;
  setMoreOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  search: string;
  setSearch: (v: string) => void;
  searchRef: RefObject<HTMLInputElement>;
  onPlayAll: () => void;
  onShuffle: () => void;
  onOpenDownload: () => void;
  onToggleBatch: () => void;
  onOpenRename: () => void;
  onExportM3u: () => void;
  onImportM3u: () => void;
  onOpenDelete: () => void;
}) {
  const { tr } = useI18n();

  return (
    <>
      {pl.cover ? (
        <CoverImg
          src={pl.cover}
          seed={pl.name}
          className="w-[116px] h-[116px] rounded-2xl shadow-xl shrink-0"
          iconSize={36}
        />
      ) : (
        <div
          className="w-[116px] h-[116px] rounded-2xl shadow-xl flex items-center justify-center shrink-0"
          style={{
            background: "linear-gradient(135deg, var(--accent-soft), var(--shade-strong))",
          }}
        >
          <ListMusic size={36} className="text-[var(--accent)]" />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-semibold text-[var(--ink-2)] tracking-wider mb-1 flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
          {tr("播放列表", "Playlist")}
        </div>
        <h1 className="text-[24px] font-bold truncate leading-tight text-[var(--ink)]">
          {pl.name}
        </h1>
        {pl.originName && pl.originName !== pl.name && (
          <div className="text-[11.5px] text-[var(--ink-3)] mt-1 truncate">
            {tr(`导入名「${pl.originName}」`, `Imported as "${pl.originName}"`)}
            {pl.remoteKind && (
              <span className="ml-1">
                ·{" "}
                {tr(
                  `来源${pl.remoteKind === "netease" ? "网易云" : pl.remoteKind === "kugou" ? "酷狗音乐" : "QQ 音乐"}`,
                  `from ${pl.remoteKind === "netease" ? "NetEase" : pl.remoteKind === "kugou" ? "KuGou" : "QQ Music"}`,
                )}
              </span>
            )}
          </div>
        )}
        <div className={`text-[12.5px] text-[var(--ink-2)] ${isSkeuo ? "mt-1" : "mt-1.5"}`}>
          {tr(
            `${listCount} 首曲目`,
            `${listCount} ${listCount === 1 ? "track" : "tracks"}`,
          )}
          {listCount > 0 && !windowed && (
            <span className="text-[var(--ink-3)] ml-2">
              · {tr("长按歌曲可拖动调序", "Long-press a track to drag and reorder")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 mt-3">
          <button className="btn-primary shrink-0 whitespace-nowrap" onClick={onPlayAll}>
            <Play size={13} className="fill-current" />
            {tr("播放全部", "Play All")}
          </button>
          <button className="btn-secondary shrink-0 whitespace-nowrap" onClick={onShuffle}>
            <Shuffle size={13} />
            {tr("随机", "Shuffle")}
          </button>
          <button
            className="btn-secondary shrink-0 whitespace-nowrap"
            disabled={playlistOnlineCount === 0 || batchDownloadBusy}
            onClick={onOpenDownload}
            title={
              batchDownloadBusy
                ? tr("已有歌单正在批量下载中", "A playlist download is already in progress")
                : playlistOnlineCount === 0
                  ? tr("该歌单全部为本地歌曲，无需下载", "All tracks are local files")
                  : tr(
                      "将歌单内在线歌曲批量下载到本地子目录（含防风控限速）",
                      "Batch download online tracks into a playlist subfolder (rate-limit safe)",
                    )
            }
          >
            <Download size={13} />
            {tr("下载歌单", "Download")}
          </button>
          <button
            className={`btn-secondary shrink-0 whitespace-nowrap ${batchMode ? "!text-[var(--accent)] !border-[var(--accent)]" : ""}`}
            onClick={onToggleBatch}
            disabled={listCount === 0}
          >
            <ListChecks size={13} />
            {batchMode ? tr("退出批量", "Done") : tr("批量管理", "Batch Edit")}
          </button>

          {/* 更多管理操作下拉 */}
          <div className="relative">
            <button
              className={`btn-secondary !w-8 !h-8 !p-0 flex items-center justify-center ${
                moreOpen ? "!text-[var(--accent)] !border-[var(--accent)]" : ""
              }`}
              onClick={() => setMoreOpen((v) => !v)}
              title={tr("更多歌单操作", "More playlist actions")}
            >
              <MoreHorizontal size={15} />
            </button>
            {moreOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMoreOpen(false)} />
                <div className="absolute left-0 top-full mt-1.5 z-50 min-w-[170px] w-max glass-strong rounded-xl p-1.5 shadow-2xl anim-menu border border-[var(--line)]">
                  <button
                    className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left whitespace-nowrap"
                    onClick={() => {
                      setMoreOpen(false);
                      onOpenRename();
                    }}
                  >
                    <Pencil size={13} />
                    {tr("重命名", "Rename")}
                  </button>
                  <button
                    className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left disabled:opacity-40 whitespace-nowrap"
                    disabled={!pl.entries.length}
                    onClick={() => {
                      setMoreOpen(false);
                      onExportM3u();
                    }}
                  >
                    <FileDown size={13} />
                    {tr("导出 M3U", "Export M3U")}
                  </button>
                  <button
                    className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left whitespace-nowrap"
                    onClick={() => {
                      setMoreOpen(false);
                      onImportM3u();
                    }}
                  >
                    <FileUp size={13} />
                    {tr("导入 M3U", "Import M3U")}
                  </button>
                  <div className="my-1 border-t border-[var(--line)]" />
                  <button
                    className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] !text-[#e8564a] hover:!bg-[rgba(232,86,74,0.12)] text-left whitespace-nowrap"
                    onClick={() => {
                      setMoreOpen(false);
                      onOpenDelete();
                    }}
                  >
                    <Trash2 size={13} />
                    {tr("删除歌单", "Delete Playlist")}
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="relative ml-auto w-[240px] max-w-full">
            <Search
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-3)]"
            />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("在歌单内搜索… (Ctrl+F)", "Search in playlist… (Ctrl+F)")}
              className={
                isLiquid
                  ? "w-full h-8 rounded-xl liquid-input pl-8 pr-7 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
                  : "w-full h-8 rounded-lg bg-[var(--shade)] border border-[var(--line)] pl-8 pr-7 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
              }
            />
            {search && (
              <button
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--ink-3)] hover:text-[var(--ink)]"
                onClick={() => setSearch("")}
                title={tr("清除筛选", "Clear filter")}
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

export function PlaylistBatchBar({
  selectedCount,
  totalCount,
  batchDownloadBusy,
  onSelectAll,
  onClear,
  onDownloadSelected,
  onOpenBatchRemove,
  onExit,
}: {
  selectedCount: number;
  totalCount: number;
  batchDownloadBusy: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onDownloadSelected: () => void;
  onOpenBatchRemove: () => void;
  onExit: () => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="mb-2 px-4 py-2 glass rounded-2xl flex items-center justify-between gap-3 text-[12.5px] anim-fade shrink-0">
      <div className="flex items-center gap-2.5">
        <span className="text-[var(--ink-2)] font-medium">
          {tr("已选 ", "Selected ")}
          <span className="text-[var(--accent-strong)] font-semibold">{selectedCount}</span> /{" "}
          {totalCount} {tr("首", totalCount === 1 ? "track" : "tracks")}
        </span>
        <button
          className="btn-secondary !py-1 !px-2.5 !text-[12px]"
          onClick={onSelectAll}
          title={tr("全选当前歌单歌曲（Ctrl+A）", "Select all tracks in playlist (Ctrl+A)")}
        >
          {tr("全选", "Select All")}
        </button>
        <button
          className="btn-secondary !py-1 !px-2.5 !text-[12px]"
          onClick={onClear}
          disabled={selectedCount === 0}
        >
          {tr("清除", "Clear")}
        </button>
        <button
          className="btn-secondary !py-1 !px-2.5 !text-[12px]"
          onClick={onDownloadSelected}
          disabled={selectedCount === 0 || batchDownloadBusy}
          title={tr("批量下载勾选的在线歌曲到歌单子目录", "Download selected online tracks into a subfolder")}
        >
          {tr("下载所选", "Download")}
        </button>
        <button
          className="btn-secondary !py-1 !px-2.5 !text-[12px] !text-[#e0533f] hover:!bg-[#e0533f]/15"
          onClick={onOpenBatchRemove}
          disabled={selectedCount === 0}
          title={tr("从当前歌单移除勾选歌曲", "Remove selected tracks from playlist")}
        >
          {tr("移除", "Remove")}
        </button>
      </div>
      <button
        className="btn-ghost w-7 h-7 rounded-lg text-[var(--ink-3)]"
        onClick={onExit}
        title={tr("退出批量管理（ESC）", "Exit batch edit (ESC)")}
      >
        <X size={14} />
      </button>
    </div>
  );
}
