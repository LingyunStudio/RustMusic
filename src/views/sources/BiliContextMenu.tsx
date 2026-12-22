import { MenuSurface } from "../../components/MenuSurface";
import { createPortal } from "react-dom";
import { Heart, ListMusic, Play, Users } from "lucide-react";
import { useI18n } from "../../i18n";
import type { BiliSpaceItem } from "../../types";
import { clampMenuPos } from "../../utils";

export interface BiliMenuState {
  x: number;
  y: number;
  row: BiliSpaceItem & { sourceId?: number };
}

export function BiliContextMenu({
  menu,
  activeSpaceMid,
  liked,
  onClose,
  onPlay,
  onPlayNext,
  onAddToQueue,
  onOpenSpace,
  onAddToPlaylist,
  onToggleLike,
  onDownload,
}: {
  menu: BiliMenuState | null;
  activeSpaceMid: string | null;
  liked: boolean;
  onClose: () => void;
  onPlay: (row: BiliMenuState["row"]) => void;
  onPlayNext: (row: BiliMenuState["row"]) => void;
  onAddToQueue: (row: BiliMenuState["row"]) => void;
  onOpenSpace: (mid: string) => void;
  onAddToPlaylist: (row: BiliMenuState["row"]) => void;
  onToggleLike: (row: BiliMenuState["row"]) => void;
  onDownload: (row: BiliMenuState["row"]) => void;
}) {
  const { tr } = useI18n();
  if (!menu) return null;

  const p = clampMenuPos(menu.x, menu.y, 215, menu.row.mid ? 236 : 200);
  return createPortal(
    <MenuSurface
      className="fixed z-[75] w-[215px] glass-strong rounded-xl p-1.5 shadow-2xl anim-menu"
      style={{ left: p.x, top: p.y }}
      onMouseDown={(e) => e.stopPropagation()}
      onDismiss={onClose}
    >
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onPlay(menu.row);
          onClose();
        }}
      >
        <Play size={13} /> {tr("播放", "Play")}
      </button>
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onPlayNext(menu.row);
          onClose();
        }}
      >
        <Play size={13} /> {tr("下一首播放", "Play Next")}
      </button>
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onAddToQueue(menu.row);
          onClose();
        }}
      >
        <Play size={13} /> {tr("加入队列", "Add to Queue")}
      </button>
      {menu.row.sourceId == null && (
        <>
          <div className="my-1 mx-2 border-t border-[var(--line)]" />
          {menu.row.mid && activeSpaceMid !== menu.row.mid && (
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                const mid = menu.row.mid!;
                onClose();
                onOpenSpace(mid);
              }}
            >
              <Users size={13} /> {tr("查看 UP 主空间", "Open Creator Space")}
            </button>
          )}
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              onAddToPlaylist(menu.row);
              onClose();
            }}
          >
            <ListMusic size={13} /> {tr("添加到播放列表…", "Add to Playlist…")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              onToggleLike(menu.row);
              onClose();
            }}
          >
            <Heart size={13} />{" "}
            {liked ? tr("取消喜欢", "Remove Favorite") : tr("收藏到“我喜欢”", "Add to Favorites")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              onDownload(menu.row);
              onClose();
            }}
          >
            <ListMusic size={13} /> {tr("下载到本地", "Download to Library")}
          </button>
        </>
      )}
    </MenuSurface>,
    document.body,
  );
}
