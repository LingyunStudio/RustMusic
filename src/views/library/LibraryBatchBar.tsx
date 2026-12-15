import { Download, Heart, ListChecks, ListPlus, Play, Trash2 } from "lucide-react";
import { api } from "../../api";
import { ConfirmModal } from "../../components/Dialogs";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import type { PlaylistEntryMeta, TrackMeta } from "../../types";
import type { LibraryMode } from "./LibraryHeader";

export type BatchRowItem =
  | { key: string; type: "local"; t: TrackMeta }
  | { key: string; type: "online"; e: PlaylistEntryMeta };

export function LibraryBatchBar({
  mode,
  selectedCount,
  totalBatchCount,
  selectedBatch,
  selectedLocalTracks,
  onSelectAll,
  onOpenPicker,
  onBatchQueue,
  onBatchDownload,
  onOpenBatchDelete,
  onClearSel,
  onExitBatch,
}: {
  mode: LibraryMode;
  selectedCount: number;
  totalBatchCount: number;
  selectedBatch: BatchRowItem[];
  selectedLocalTracks: { type: "local"; t: TrackMeta }[];
  onSelectAll: () => void;
  onOpenPicker: () => void;
  onBatchQueue: () => void;
  onBatchDownload: () => void;
  onOpenBatchDelete: () => void;
  onClearSel: () => void;
  onExitBatch: () => void;
}) {
  const { tr } = useI18n();
  const toast = useStore((s) => s.toast);

  const handleBatchLike = async () => {
    const wantLike = mode !== "liked";
    const localIds = selectedLocalTracks.map((r) => r.t.id);
    const onlineRows = selectedBatch.filter(
      (r): r is Extract<BatchRowItem, { type: "online" }> => r.type === "online",
    );
    let okCount = 0;
    if (localIds.length) {
      const idSet = new Set(localIds);
      const prevLiked = new Map(
        useStore
          .getState()
          .tracks.filter((t) => idSet.has(t.id))
          .map((t) => [t.id, t.liked]),
      );
      const prevCurLiked = useStore.getState().current?.liked ?? false;
      useStore.setState((s) => ({
        tracks: s.tracks.map((t) => (idSet.has(t.id) ? { ...t, liked: wantLike } : t)),
        current:
          s.current?.kind === "track" && s.current.id != null && idSet.has(s.current.id)
            ? { ...s.current, liked: wantLike }
            : s.current,
      }));
      try {
        await api.likeTracks(localIds, wantLike);
        okCount += localIds.length;
      } catch (e) {
        useStore.setState((s) => ({
          tracks: s.tracks.map((t) =>
            prevLiked.has(t.id) ? { ...t, liked: prevLiked.get(t.id)! } : t,
          ),
          current:
            s.current?.kind === "track" && s.current.id != null && idSet.has(s.current.id)
              ? { ...s.current, liked: prevCurLiked }
              : s.current,
        }));
        toast(String(e), "error");
      }
    }
    const st = useStore.getState();
    for (const r of onlineRows) {
      const key = `${r.e.kind}-${r.e.onlineId ?? ""}`;
      const isLiked = !!st.savedOnline[key];
      if (isLiked === wantLike) {
        okCount++;
        continue;
      }
      await st.toggleLikeOnline({
        kind: r.e.kind as "netease" | "qq" | "kugou" | "bilibili" | "navidrome",
        id: r.e.kind === "netease" ? Number(r.e.onlineId) : (r.e.onlineId ?? ""),
        name: r.e.title,
        artist: r.e.artist,
        album: r.e.album,
        cover: r.e.cover,
        durationMs: Math.round(r.e.duration * 1000),
        mediaMid: r.e.mediaMid,
        vip: r.e.vip,
      });
      okCount++;
    }
    if (okCount > 0) {
      toast(
        wantLike
          ? tr(`已喜欢 ${okCount} 首歌曲`, `Liked ${okCount} ${okCount === 1 ? "track" : "tracks"}`)
          : tr(
              `已取消喜欢 ${okCount} 首歌曲`,
              `Unliked ${okCount} ${okCount === 1 ? "track" : "tracks"}`,
            ),
        "success",
      );
    }
    if (!wantLike) onExitBatch();
  };

  return (
    <div className="flex items-center gap-2 px-5 py-2.5 border-b border-[var(--line)] shrink-0 flex-wrap">
      <span className="text-[12.5px] text-[var(--ink-2)] mr-1">
        {tr(`已选 ${selectedCount} 首`, `${selectedCount} selected`)}
      </span>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!totalBatchCount}
        onClick={onSelectAll}
        title={tr("全选当前列表（Ctrl+A）", "Select all in view (Ctrl+A)")}
      >
        <ListChecks size={13} />
        {tr("全选", "Select All")}
      </button>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!selectedBatch.length}
        onClick={handleBatchLike}
      >
        <Heart size={13} />
        {mode === "liked" ? tr("取消喜欢", "Unlike") : tr("喜欢", "Like")}
      </button>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!selectedCount}
        onClick={onOpenPicker}
      >
        <ListPlus size={13} />
        {tr("加入播放列表", "Add to Playlist")}
      </button>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!selectedCount}
        onClick={onBatchQueue}
      >
        <Play size={13} />
        {tr("加入队列", "Add to Queue")}
      </button>
      <button
        className="btn-secondary !py-1.5 !px-3"
        disabled={!selectedCount}
        onClick={onBatchDownload}
      >
        <Download size={13} />
        {tr("下载到本地", "Download")}
      </button>
      {(mode === "library" || mode === "folder") && (
        <button
          className="btn-secondary !py-1.5 !px-3 !text-[#e0533f] hover:!bg-[#e0533f]/10"
          disabled={!selectedLocalTracks.length}
          onClick={onOpenBatchDelete}
          title={tr("从硬盘上永久删除选中的歌曲文件", "Permanently delete selected files from disk")}
        >
          <Trash2 size={13} />
          {tr("从硬盘删除", "Delete")}
        </button>
      )}
      <button
        className="btn-ghost !py-1.5 !px-3 text-[12.5px]"
        onClick={onClearSel}
        disabled={!selectedCount}
      >
        {tr("清除选择", "Clear")}
      </button>
      <span className="text-[11px] text-[var(--ink-3)] ml-auto">
        {tr(
          '点击行勾选 / 取消，再点"批量选择"退出',
          'Click rows to select/deselect, then click "Exit Batch"',
        )}
      </span>
    </div>
  );
}

export function LibraryDeleteModals({
  deleteTarget,
  batchDeleteOpen,
  selectedLocalCount,
  onCloseSingle,
  onConfirmSingle,
  onCloseBatch,
  onConfirmBatch,
}: {
  deleteTarget: TrackMeta | null;
  batchDeleteOpen: boolean;
  selectedLocalCount: number;
  onCloseSingle: () => void;
  onConfirmSingle: () => Promise<void>;
  onCloseBatch: () => void;
  onConfirmBatch: () => Promise<void>;
}) {
  const { tr } = useI18n();
  return (
    <>
      <ConfirmModal
        open={!!deleteTarget}
        title={tr("从硬盘删除歌曲", "Delete Song from Disk")}
        confirmText={tr("确认删除", "Delete")}
        danger
        onClose={onCloseSingle}
        onConfirm={onConfirmSingle}
      >
        <div className="space-y-2">
          <p className="text-[13px] text-[var(--ink)] font-medium">
            {tr(
              `确定要从硬盘上删除歌曲「${deleteTarget?.title}」吗？`,
              `Permanently delete "${deleteTarget?.title}" from disk?`,
            )}
          </p>
          {deleteTarget?.path && (
            <div className="text-[11.5px] text-[var(--ink-2)] break-all font-mono bg-[var(--shade)] p-2 rounded-lg border border-[var(--line)]">
              {deleteTarget.path}
            </div>
          )}
          <p className="text-[12px] text-[#e0533f]">
            {tr(
              "注意：此操作将直接将文件从硬盘永久删除，无法撤销！",
              "Warning: This will permanently delete the file from disk and cannot be undone!",
            )}
          </p>
        </div>
      </ConfirmModal>

      <ConfirmModal
        open={batchDeleteOpen}
        title={tr("批量从硬盘删除歌曲", "Delete Songs from Disk")}
        confirmText={tr(`确认删除 (${selectedLocalCount} 首)`, `Delete (${selectedLocalCount})`)}
        danger
        onClose={onCloseBatch}
        onConfirm={onConfirmBatch}
      >
        <div className="space-y-2">
          <p className="text-[13px] text-[var(--ink)] font-medium">
            {tr(
              `确定要从硬盘上永久删除选中的 ${selectedLocalCount} 首歌曲吗？`,
              `Permanently delete ${selectedLocalCount} selected ${selectedLocalCount === 1 ? "song" : "songs"} from disk?`,
            )}
          </p>
          <p className="text-[12px] text-[#e0533f]">
            {tr(
              "注意：此操作将直接将这些音频文件从硬盘永久删除，无法撤销！",
              "Warning: These audio files will be permanently deleted from disk and cannot be undone!",
            )}
          </p>
        </div>
      </ConfirmModal>
    </>
  );
}
