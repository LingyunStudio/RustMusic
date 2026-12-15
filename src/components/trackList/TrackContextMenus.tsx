import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ListMusic, Play, Tag, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n";
import type { PlaylistEntryMeta, TrackMeta } from "../../types";
import { clampMenuPos, refineMenuPos } from "../../utils";

export interface LocalMenuState {
  x: number;
  y: number;
  track: TrackMeta;
}

export interface OnlineMenuState {
  x: number;
  y: number;
  entry: PlaylistEntryMeta;
}

export function TrackContextMenus({
  menu,
  onlineMenu,
  isLiquid,
  onlineLiked,
  onClose,
  onPlayLocal,
  onPlayNextLocal,
  onQueueLocal,
  onPickLocalPlaylist,
  onEditTags,
  onDeleteTrack,
  onPlayOnline,
  onPlayNextOnline,
  onQueueOnline,
  onDownloadOnline,
  onPickOnlinePlaylist,
  onToggleLikeOnline,
}: {
  menu: LocalMenuState | null;
  onlineMenu: OnlineMenuState | null;
  isLiquid: boolean;
  onlineLiked: boolean;
  onClose: () => void;
  onPlayLocal: (t: TrackMeta) => void;
  onPlayNextLocal: (t: TrackMeta) => void;
  onQueueLocal: (t: TrackMeta) => void;
  onPickLocalPlaylist: (t: TrackMeta) => void;
  onEditTags: (t: TrackMeta) => void;
  onDeleteTrack?: (t: TrackMeta) => void;
  onPlayOnline: (e: PlaylistEntryMeta) => void;
  onPlayNextOnline: (e: PlaylistEntryMeta) => void;
  onQueueOnline: (e: PlaylistEntryMeta) => void;
  onDownloadOnline: (e: PlaylistEntryMeta) => void;
  onPickOnlinePlaylist: (e: PlaylistEntryMeta) => void;
  onToggleLikeOnline: (e: PlaylistEntryMeta) => void;
}) {
  const { tr } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const rawX = menu?.x ?? onlineMenu?.x ?? 0;
  const rawY = menu?.y ?? onlineMenu?.y ?? 0;
  const [refined, setRefined] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu && !onlineMenu) return;
    window.addEventListener("mousedown", onClose);
    window.addEventListener("wheel", onClose);
    return () => {
      window.removeEventListener("mousedown", onClose);
      window.removeEventListener("wheel", onClose);
    };
  }, [menu, onlineMenu, onClose]);

  useEffect(() => {
    setRefined(null);
    if (!menu && !onlineMenu) return;
    const raf = requestAnimationFrame(() => {
      const el = menuRef.current;
      if (el) {
        const r = refineMenuPos(el, rawX, rawY);
        if (r) setRefined(r);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [menu, onlineMenu, rawX, rawY]);

  if (!menu && !onlineMenu) return null;

  const menuPos = refined ?? clampMenuPos(rawX, rawY, 210, 200);
  const boxClass = `fixed z-[75] w-[210px] glass-strong ${isLiquid ? "!rounded-2xl" : "rounded-xl"} p-1.5 shadow-2xl anim-menu`;

  if (onlineMenu) {
    const entry = onlineMenu.entry;
    return createPortal(
      <div
        ref={menuRef}
        className={boxClass}
        style={{ left: menuPos.x, top: menuPos.y }}
        onMouseDown={(ev) => ev.stopPropagation()}
        onMouseLeave={onClose}
      >
        <button
          className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
          onClick={() => {
            onPlayOnline(entry);
            onClose();
          }}
        >
          <Play size={13} /> {tr("播放", "Play")}
        </button>
        <button
          className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
          onClick={() => {
            onPlayNextOnline(entry);
            onClose();
          }}
        >
          <Play size={13} /> {tr("下一首播放", "Play Next")}
        </button>
        <button
          className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
          onClick={() => {
            onQueueOnline(entry);
            onClose();
          }}
        >
          <Play size={13} /> {tr("加入队列", "Add to Queue")}
        </button>
        <div className="my-1 mx-2 border-t border-[var(--line)]" />
        <button
          className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
          onClick={() => {
            onDownloadOnline(entry);
            onClose();
          }}
        >
          <Play size={13} /> {tr("下载到本地", "Download to Local")}
        </button>
        <button
          className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
          onClick={() => {
            onPickOnlinePlaylist(entry);
            onClose();
          }}
        >
          <ListMusic size={13} /> {tr("添加到播放列表…", "Add to Playlist…")}
        </button>
        <button
          className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
          onClick={() => {
            onToggleLikeOnline(entry);
            onClose();
          }}
        >
          <Play size={13} /> {onlineLiked ? tr("取消喜欢", "Unlike") : tr("喜欢", "Like")}
        </button>
      </div>,
      document.body,
    );
  }

  const track = menu!.track;
  return createPortal(
    <div
      ref={menuRef}
      className={boxClass}
      style={{ left: menuPos.x, top: menuPos.y }}
      onMouseDown={(ev) => ev.stopPropagation()}
      onMouseLeave={onClose}
    >
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onPlayLocal(track);
          onClose();
        }}
      >
        <Play size={13} /> {tr("播放", "Play")}
      </button>
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onPlayNextLocal(track);
          onClose();
        }}
      >
        <Play size={13} /> {tr("下一首播放", "Play Next")}
      </button>
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onQueueLocal(track);
          onClose();
        }}
      >
        <Play size={13} /> {tr("加入队列", "Add to Queue")}
      </button>
      <div className="my-1 mx-2 border-t border-[var(--line)]" />
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onPickLocalPlaylist(track);
          onClose();
        }}
      >
        <ListMusic size={13} /> {tr("添加到播放列表…", "Add to Playlist…")}
      </button>
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onEditTags(track);
          onClose();
        }}
      >
        <Tag size={13} /> {tr("编辑标签信息…", "Edit Tags…")}
      </button>
      {onDeleteTrack && (
        <>
          <div className="my-1 mx-2 border-t border-[var(--line)]" />
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[#e0533f] hover:bg-[#e0533f]/10 text-left transition-colors"
            onClick={() => {
              onClose();
              onDeleteTrack(track);
            }}
          >
            <Trash2 size={13} /> {tr("从硬盘删除", "Delete from Disk")}
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
