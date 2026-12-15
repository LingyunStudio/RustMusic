import {
  Disc3,
  Download,
  FileText,
  ListChecks,
  ListMusic,
  ListPlus,
  Loader2,
  Music2,
  Play,
  Shuffle,
  User,
  X,
} from "lucide-react";
import CoverImg from "../../components/CoverImg";
import { useI18n } from "../../i18n";
import type { OnlineRecState, OnlineSearchCategory } from "../../types";

export function OnlineCategoryTabs({
  category,
  sourceName,
  isLiquid,
  onSelectCategory,
}: {
  category: OnlineSearchCategory;
  sourceName: string;
  isLiquid: boolean;
  onSelectCategory: (cat: OnlineSearchCategory) => void;
}) {
  const { tr } = useI18n();
  const tabs: { id: OnlineSearchCategory; label: string; icon: React.ReactNode }[] = [
    { id: "song", label: tr("歌曲", "Songs"), icon: <Music2 size={13} /> },
    { id: "artist", label: tr("歌手", "Artists"), icon: <User size={13} /> },
    { id: "lyric", label: tr("歌词", "Lyrics"), icon: <FileText size={13} /> },
    { id: "album", label: tr("专辑", "Albums"), icon: <Disc3 size={13} /> },
    { id: "playlist", label: tr("歌单", "Playlists"), icon: <ListMusic size={13} /> },
  ];

  return (
    <div
      className={
        isLiquid
          ? "flex items-center justify-between gap-3 px-5 py-2.5 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)] shrink-0 flex-wrap"
          : "flex items-center justify-between gap-3 px-5 py-2.5 border-b border-[var(--line)] shrink-0 flex-wrap"
      }
    >
      <div className="flex items-center gap-1.5 flex-wrap">
        {tabs.map((tab) => {
          const activeTab = category === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => onSelectCategory(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12.5px] transition-all cursor-pointer whitespace-nowrap ${
                activeTab
                  ? "bg-[var(--accent)] text-[var(--accent-on)] font-semibold shadow-sm"
                  : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
      <span className="text-[11px] text-[var(--ink-3)] whitespace-nowrap">
        {tr(`当前音源：${sourceName}`, `Source: ${sourceName}`)}
      </span>
    </div>
  );
}

export function OnlineRecBanner({
  rec,
  sourceName,
  rowCount,
  recLoading,
  batchDownloadBusy,
  onRefresh,
  onPlayAll,
  onSavePlaylist,
  onOpenDownloadConfirm,
  onClose,
}: {
  rec: OnlineRecState;
  sourceName: string;
  rowCount: number;
  recLoading: boolean;
  batchDownloadBusy: boolean;
  onRefresh: () => void;
  onPlayAll: () => void;
  onSavePlaylist: () => void;
  onOpenDownloadConfirm: () => void;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const isDetail =
    rec.origin === "artist" || rec.origin === "album" || rec.origin === "playlist";

  const sub =
    rec.origin === "daily"
      ? tr("根据你的听歌口味生成", "Curated from your listening taste")
      : rec.origin === "fm"
        ? tr("换个批次继续听", "Refresh for another batch")
        : rec.origin === "top"
          ? tr(`${sourceName}官方榜单`, `${sourceName} Top Charts`)
          : rec.subtitle;

  return (
    <div className="flex items-center gap-4 px-5 py-4 border-b border-[var(--line)] shrink-0">
      {rec.cover ? (
        <CoverImg
          src={rec.cover}
          seed={rec.title}
          className={`w-14 h-14 shadow-[var(--cover-shadow-sm)] shrink-0 ${
            rec.origin === "artist" ? "rounded-full" : "rounded-xl"
          }`}
          iconSize={18}
        />
      ) : (
        <div
          className={`w-14 h-14 shrink-0 flex items-center justify-center ${
            rec.origin === "artist" ? "rounded-full" : "rounded-xl"
          }`}
          style={{ background: "rgba(243,233,216,0.07)" }}
        >
          {rec.origin === "artist" ? (
            <User size={20} className="text-[var(--ink-3)]" />
          ) : rec.origin === "album" ? (
            <Disc3 size={20} className="text-[var(--ink-3)]" />
          ) : rec.origin === "playlist" ? (
            <ListMusic size={20} className="text-[var(--ink-3)]" />
          ) : (
            <Shuffle size={18} className="text-[var(--ink-3)]" />
          )}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-bold text-[var(--ink)] truncate">
          {rec.origin === "daily"
            ? tr("每日推荐", "Daily Mix")
            : rec.origin === "fm"
              ? tr("私人 FM", "Personal FM")
              : rec.title}
        </div>
        <div className="text-[12px] text-[var(--ink-3)] truncate mt-1">
          {sub ? `${sub} · ` : ""}
          {tr(
            `${rowCount} 首 · 双击播放，配合底部随机播放打乱顺序`,
            `${rowCount} ${rowCount === 1 ? "track" : "tracks"} · Double-click to play; pair with Shuffle for mixed order`,
          )}
        </div>
      </div>
      {!isDetail && (
        <button
          className="btn-secondary !py-1.5 !px-3 shrink-0 whitespace-nowrap"
          onClick={onRefresh}
          disabled={recLoading}
          title={
            rec.origin === "daily"
              ? tr("刷新每日推荐", "Refresh Daily Mix")
              : rec.origin === "fm"
                ? tr("换一批 FM 歌曲", "Load another Personal FM batch")
                : tr("随机换一个推荐歌单", "Pick another random playlist")
          }
        >
          {recLoading ? <Loader2 size={13} className="animate-spin" /> : <Shuffle size={13} />}
          {tr("换一批", "Refresh")}
        </button>
      )}
      {isDetail && rowCount > 0 && (
        <button
          className="btn-primary !py-1.5 !px-3 shrink-0 whitespace-nowrap"
          onClick={onPlayAll}
        >
          <Play size={13} className="fill-current" />
          {tr("播放全部", "Play All")}
        </button>
      )}
      {rec.playlistId != null && (
        <button
          className="btn-secondary !py-1.5 !px-3 shrink-0 whitespace-nowrap"
          onClick={onSavePlaylist}
          title={tr(
            "收藏这个歌单到本地播放列表（与已有列表合并去重）",
            "Save this playlist locally (merges duplicates if it exists)",
          )}
        >
          <ListPlus size={13} />
          {tr("收藏歌单", "Save Playlist")}
        </button>
      )}
      {rowCount > 0 && (
        <button
          className="btn-secondary !py-1.5 !px-3 shrink-0 whitespace-nowrap"
          disabled={batchDownloadBusy}
          onClick={onOpenDownloadConfirm}
          title={tr(
            "将当前列表全部歌曲批量下载到本地同名子目录（含防风控限速）",
            "Batch download all tracks in this list to a subfolder (rate-limit safe)",
          )}
        >
          <Download size={13} />
          {rec.origin === "album"
            ? tr("下载专辑", "Download Album")
            : rec.origin === "artist"
              ? tr("下载列表", "Download Tracks")
              : tr("下载歌单", "Download Playlist")}
        </button>
      )}
      <button
        className="btn-ghost w-8 h-8 shrink-0"
        onClick={onClose}
        title={isDetail ? tr("返回搜索结果", "Back to search results") : tr("退出推荐", "Close recommendations")}
      >
        <X size={15} />
      </button>
    </div>
  );
}

export function OnlineBatchBar({
  selectedCount,
  rowCount,
  onSelectAll,
  onAddToPlaylist,
  onAddToQueue,
  onDownload,
  onClear,
}: {
  selectedCount: number;
  rowCount: number;
  onSelectAll: () => void;
  onAddToPlaylist: () => void;
  onAddToQueue: () => void;
  onDownload: () => void;
  onClear: () => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="flex items-center gap-2 px-5 py-2.5 border-b border-[var(--line)] shrink-0 flex-wrap">
      <span className="text-[12.5px] text-[var(--ink-2)] mr-1">
        {tr(`已选 ${selectedCount} 首`, `${selectedCount} selected`)}
      </span>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!rowCount}
        onClick={onSelectAll}
        title={tr("全选当前列表（Ctrl+A）", "Select all in current list (Ctrl+A)")}
      >
        <ListChecks size={13} />
        {tr("全选", "Select All")}
      </button>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!selectedCount}
        onClick={onAddToPlaylist}
      >
        <ListPlus size={13} />
        {tr("加入播放列表", "Add to Playlist")}
      </button>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!selectedCount}
        onClick={onAddToQueue}
      >
        <Play size={13} />
        {tr("加入队列", "Add to Queue")}
      </button>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!selectedCount}
        onClick={onDownload}
      >
        <Download size={13} />
        {tr("下载到本地", "Download to Library")}
      </button>
      <button
        className="btn-ghost !py-1.5 !px-3 text-[12.5px]"
        onClick={onClear}
        disabled={!selectedCount}
      >
        {tr("清除选择", "Clear")}
      </button>
      <span className="text-[11px] text-[var(--ink-3)] ml-auto">
        {tr(
          "点击行勾选 / 取消，再点右上角图标退出",
          "Click rows to select/deselect, click top-right icon to exit",
        )}
      </span>
    </div>
  );
}
