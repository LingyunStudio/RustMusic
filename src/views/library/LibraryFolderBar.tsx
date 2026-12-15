import { Check, FolderOpen, ListPlus, X } from "lucide-react";
import { api } from "../../api";
import { useI18n } from "../../i18n";
import type { LibraryFolderNode } from "../../utils/libraryFolders";

export function LibraryFolderBar({
  selectedFolder,
  filteredCount,
  selectedFolderPinned,
  isSkeuo,
  isLiquid,
  onPin,
  onUnpin,
  onShowAll,
  onToastError,
}: {
  selectedFolder: LibraryFolderNode;
  filteredCount: number;
  selectedFolderPinned: boolean;
  isSkeuo: boolean;
  isLiquid: boolean;
  onPin: (fullPath: string, name: string) => void;
  onUnpin: (key: string) => void;
  onShowAll: () => void;
  onToastError: (msg: string) => void;
}) {
  const { tr } = useI18n();

  return (
    <div
      className={
        isSkeuo
          ? "flex items-center gap-2 px-4 py-2 shrink-0 border-b border-[var(--sk-divider)] shadow-[0_1px_0_var(--sk-divider-hi)] bg-[var(--shade)]"
          : isLiquid
            ? "flex items-center gap-2 px-5 py-2 shrink-0 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)]"
            : "flex items-center gap-2 px-5 py-2 shrink-0 border-b border-[var(--line)] bg-[var(--shade)]/50"
      }
    >
      <FolderOpen size={14} className="text-[var(--accent)] shrink-0" />
      <div className="min-w-0 flex-1 flex items-center gap-2">
        <span
          className="text-[12.5px] font-semibold text-[var(--ink)] truncate"
          title={selectedFolder.fullPath}
        >
          {selectedFolder.relPath || selectedFolder.name}
        </span>
        <span className="text-[11px] text-[var(--ink-3)] tabular-nums shrink-0">
          {tr(`${filteredCount} 首`, `${filteredCount} tracks`)}
        </span>
      </div>
      <button
        type="button"
        onClick={() => {
          if (selectedFolderPinned) onUnpin(selectedFolder.key);
          else onPin(selectedFolder.fullPath, selectedFolder.name);
        }}
        className={
          selectedFolderPinned
            ? "btn-secondary !py-1 !px-2.5 !text-[11.5px] !text-[var(--accent-strong)] !border-[var(--accent)] shrink-0"
            : "btn-secondary !py-1 !px-2.5 !text-[11.5px] shrink-0"
        }
        title={
          selectedFolderPinned
            ? tr("已固定到侧边栏播放列表区（点击移出）", "Pinned in Playlists (click to remove)")
            : tr(
                "将该目录添加到侧边栏播放列表区（实时同步目录曲目）",
                "Add this folder to Playlists sidebar (live synced)",
              )
        }
      >
        {selectedFolderPinned ? <Check size={12} /> : <ListPlus size={12} />}
        {selectedFolderPinned
          ? tr("已在播放列表区", "In Playlists")
          : tr("添加到播放列表区", "Add to Playlists")}
      </button>
      <button
        type="button"
        onClick={() => api.openFolder(selectedFolder.fullPath).catch((e) => onToastError(String(e)))}
        className="btn-ghost !py-1 !px-2 !text-[11.5px] text-[var(--ink-2)] shrink-0"
        title={tr("在文件管理器中打开目录", "Open in file manager")}
      >
        <FolderOpen size={12} />
        {tr("打开目录", "Open")}
      </button>
      <button
        type="button"
        onClick={onShowAll}
        className="btn-ghost !py-1 !px-2 !text-[11.5px] text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0"
        title={tr("返回全部歌曲", "Show all tracks")}
      >
        <X size={12} />
        {tr("全部", "All")}
      </button>
    </div>
  );
}
