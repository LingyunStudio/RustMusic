import { memo, type HTMLAttributes } from "react";
import { MenuSurface } from "../../components/MenuSurface";
import { createPortal } from "react-dom";
import { Ban, Check, Cloud, Heart, MoreHorizontal, Pause, Play, Trash2 } from "lucide-react";
import CoverImg from "../../components/CoverImg";
import { useI18n } from "../../i18n";
import type { PlaylistEntryMeta } from "../../types";
import { clampMenuPos, fmtTime } from "../../utils";

export type DetailRow =
  | {
      entry: PlaylistEntryMeta;
      kind: "track";
      id: number;
      name: string;
      artist: string;
      album: string;
      cover: string;
      durationMs: number;
      liked: boolean;
    }
  | {
      entry: PlaylistEntryMeta;
      kind: "netease";
      id: number;
      name: string;
      artist: string;
      album: string;
      cover: string;
      durationMs: number;
      liked: boolean;
    }
  | {
      entry: PlaylistEntryMeta;
      kind: "qq" | "kugou" | "bilibili" | "navidrome";
      id: string;
      name: string;
      artist: string;
      album: string;
      cover: string;
      durationMs: number;
      liked: boolean;
    };

export const PlaylistRowItem = memo(function PlaylistRowItem({
  row: r,
  index: i,
  animateIn,
  active,
  playing,
  batchMode,
  isSelected,
  isSkeuo,
  isLiquid,
  unavailableReason,
  rowProps,
  onToggleSel,
  onPlay,
  onMenu,
  onOpenDetail,
  onToggleLike,
  onPlayNext,
}: {
  row: DetailRow;
  index: number;
  animateIn: boolean;
  active: boolean;
  playing: boolean;
  batchMode: boolean;
  isSelected: boolean;
  isSkeuo: boolean;
  isLiquid: boolean;
  unavailableReason?: string;
  rowProps: (index: number) => HTMLAttributes<HTMLDivElement>;
  onToggleSel: (rowid: number) => void;
  onPlay: (index: number, toggle: boolean) => void;
  onMenu: (menu: { x: number; y: number; e: PlaylistEntryMeta }) => void;
  onOpenDetail: (
    field: "artist" | "album",
    text: string,
    src?: "netease" | "qq" | "kugou",
  ) => void;
  onToggleLike: (row: DetailRow) => void;
  onPlayNext: (entry: PlaylistEntryMeta) => void;
}) {
  const { tr } = useI18n();
  const dead = unavailableReason != null;
  const metaSrc =
    r.kind === "netease" || r.kind === "qq" || r.kind === "kugou" ? r.kind : undefined;

  return (
    <div
      {...(batchMode ? undefined : rowProps(i))}
      style={{ ["--row-idx" as string]: Math.min(i, 12) }}
      className={
        isSkeuo
          ? `${animateIn ? "anim-row" : ""} skeuo-row group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[60px] px-4 rounded-[12px] cursor-default ${
              isSelected ? "checked" : active ? "active" : ""
            } ${dead ? "opacity-45" : ""}`
          : isLiquid
            ? `${animateIn ? "anim-row" : ""} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[60px] px-4 rounded-2xl transition-colors duration-150 cursor-default ${
                isSelected
                  ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent-soft)] shadow-sm"
                  : active
                    ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent-soft)] shadow-sm font-medium"
                    : "hover:bg-[var(--shade-hover)] border border-transparent"
              } ${dead ? "opacity-45" : ""}`
            : `${animateIn ? "anim-row" : ""} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[60px] px-4 rounded-[13px] transition-colors cursor-default ${
                isSelected
                  ? "bg-[var(--accent-weak)] text-[var(--accent-strong)]"
                  : active
                    ? "bg-[var(--accent-weak)]"
                    : "hover:bg-[var(--shade-hover)]"
              } ${dead ? "opacity-45" : ""}`
      }
      title={dead ? tr(`无法播放：${unavailableReason}`, `Unavailable: ${unavailableReason}`) : undefined}
      onClick={() => {
        if (batchMode) onToggleSel(r.entry.rowid);
      }}
      onDoubleClick={() => {
        if (!batchMode) onPlay(i, false);
      }}
      onContextMenu={(ev) => {
        if (batchMode) return;
        ev.preventDefault();
        onMenu({ x: ev.clientX, y: ev.clientY, e: r.entry });
      }}
    >
      <div className="relative h-11 flex items-center justify-center">
        {batchMode ? (
          <button
            type="button"
            className={`selection-box w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center shrink-0 transition-colors ${
              isSelected
                ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-on)]"
                : "border-[var(--line)] hover:border-[var(--accent)]"
            }`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSel(r.entry.rowid);
            }}
          >
            {isSelected && <Check size={12} strokeWidth={3} />}
          </button>
        ) : (
          <>
            <span
              className={`text-[12.5px] tabular-nums transition-opacity group-hover:opacity-0 ${
                active ? "text-[var(--accent)] font-bold" : "text-[var(--ink-3)]"
              }`}
            >
              {String(i + 1).padStart(2, "0")}
            </span>
            <button
              className="absolute inset-0 m-auto w-9 h-9 rounded-full flex items-center justify-center track-play opacity-0 group-hover:opacity-100 hover:scale-105 bg-[var(--accent)] text-[var(--accent-on)] shadow-[0_2px_10px_rgba(0,0,0,0.2)]"
              onClick={(ev) => {
                ev.stopPropagation();
                onPlay(i, active);
              }}
              title={active && playing ? tr("暂停", "Pause") : tr("播放", "Play")}
            >
              {active && playing ? (
                <Pause size={14} className="fill-current" />
              ) : (
                <Play size={14} className="fill-current ml-px" />
              )}
            </button>
          </>
        )}
      </div>

      <div className="flex items-center gap-4 min-w-0">
        <CoverImg
          src={r.cover}
          seed={r.name}
          small
          className="hover-lift w-11 h-11 rounded-xl shadow-[var(--cover-shadow-sm)] shrink-0"
          iconSize={16}
        />
        <div className="min-w-0">
          <div
            className={`text-[13.5px] truncate flex items-center gap-2 ${
              active ? "text-[var(--accent-strong)] font-semibold" : "text-[var(--ink)]"
            }`}
          >
            <span className="truncate">{r.name}</span>
            {r.kind !== "track" && (
              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium shrink-0 flex items-center gap-1">
                <Cloud size={9} />
                {r.kind === "netease"
                  ? tr("网易云", "NetEase")
                  : r.kind === "kugou"
                    ? tr("酷狗", "Kugou")
                    : r.kind === "bilibili"
                      ? tr("B站", "Bilibili")
                      : r.kind === "navidrome"
                        ? "Navidrome"
                        : tr("QQ音乐", "QQ Music")}
              </span>
            )}
            {r.kind !== "track" && r.entry.vip && !dead && (
              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--accent-weak)] text-[var(--accent-strong)] font-bold shrink-0">
                VIP
              </span>
            )}
            {dead && (
              <span
                className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium shrink-0 flex items-center gap-1"
                title={unavailableReason}
              >
                <Ban size={9} />
                {tr("无版权", "Unavailable")}
              </span>
            )}
          </div>
          <button
            className="block text-left text-[12px] text-[var(--ink-3)] truncate mt-1 max-w-full hover:text-[var(--accent-strong)] transition-colors"
            onClick={(ev) => {
              ev.stopPropagation();
              if (batchMode) {
                onToggleSel(r.entry.rowid);
                return;
              }
              onOpenDetail("artist", r.artist || tr("未知艺术家", "Unknown Artist"), metaSrc);
            }}
            title={
              batchMode
                ? undefined
                : tr(
                    `查看歌手：${r.artist || "未知艺术家"}`,
                    `View artist: ${r.artist || "Unknown Artist"}`,
                  )
            }
          >
            {r.artist || tr("未知艺术家", "Unknown Artist")}
          </button>
        </div>
      </div>

      <button
        className="block text-left text-[12.5px] text-[var(--ink-3)] truncate max-w-full hover:text-[var(--accent-strong)] transition-colors"
        onClick={(ev) => {
          ev.stopPropagation();
          if (batchMode) {
            onToggleSel(r.entry.rowid);
            return;
          }
          onOpenDetail("album", r.album || tr("未知专辑", "Unknown Album"), metaSrc);
        }}
        title={
          batchMode
            ? undefined
            : tr(`查看专辑：${r.album || "未知专辑"}`, `View album: ${r.album || "Unknown Album"}`)
        }
      >
        {r.album || tr("未知专辑", "Unknown Album")}
      </button>

      <div className="text-right text-[12.5px] text-[var(--ink-2)] tabular-nums">
        {fmtTime(r.durationMs)}
      </div>

      <div
        className={`flex items-center justify-end gap-1 pr-1 ${batchMode ? "opacity-0 pointer-events-none" : ""}`}
      >
        <button
          className="btn-ghost w-8 h-8"
          onClick={(e) => {
            e.stopPropagation();
            onToggleLike(r);
          }}
          title={
            r.liked
              ? tr("取消喜欢", "Remove Favorite")
              : r.kind === "track"
                ? tr("喜欢", "Favorite")
                : tr("收藏到“我喜欢”", "Add to Favorites")
          }
        >
          <Heart
            size={15}
            className={
              r.liked
                ? "fill-[#e0533f] text-[#e0533f]"
                : isSkeuo
                  ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                  : "opacity-0 group-hover:opacity-100"
            }
          />
        </button>
        <button
          className="btn-ghost w-8 h-8"
          onClick={(e) => {
            e.stopPropagation();
            onPlayNext(r.entry);
          }}
          title={tr("下一首播放", "Play Next")}
        >
          <Play
            size={14}
            className={
              isSkeuo
                ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                : "opacity-0 group-hover:opacity-100"
            }
          />
        </button>
        <button
          className="btn-ghost w-8 h-8"
          onClick={(ev) => {
            const rect = ev.currentTarget.getBoundingClientRect();
            onMenu({ x: rect.right - 215, y: rect.bottom + 4, e: r.entry });
          }}
          title={isSkeuo ? tr("更多选项", "More Options") : undefined}
        >
          <MoreHorizontal
            size={16}
            className={
              isSkeuo
                ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                : "opacity-0 group-hover:opacity-100"
            }
          />
        </button>
      </div>
    </div>
  );
});

export function PlaylistRowMenu({
  menu,
  isLiquid,
  onClose,
  onPlay,
  onPlayNext,
  onDownload,
  onRemove,
}: {
  menu: { x: number; y: number; e: PlaylistEntryMeta } | null;
  isLiquid: boolean;
  onClose: () => void;
  onPlay: (e: PlaylistEntryMeta) => void;
  onPlayNext: (e: PlaylistEntryMeta) => void;
  onDownload: (e: PlaylistEntryMeta) => void;
  onRemove: (e: PlaylistEntryMeta) => void;
}) {
  const { tr } = useI18n();
  if (!menu) return null;
  const p = clampMenuPos(menu.x, menu.y, 215, 240);
  return createPortal(
    <MenuSurface
      className={`fixed z-[75] w-[215px] glass-strong ${isLiquid ? "!rounded-2xl" : "rounded-xl"} p-1.5 shadow-2xl anim-menu`}
      style={{ left: p.x, top: p.y }}
      onMouseDown={(ev) => ev.stopPropagation()}
      onDismiss={onClose}
    >
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onPlay(menu.e);
          onClose();
        }}
      >
        <Play size={13} /> {tr("播放", "Play")}
      </button>
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onPlayNext(menu.e);
          onClose();
        }}
      >
        <Play size={13} /> {tr("下一首播放", "Play Next")}
      </button>
      {menu.e.kind !== "local" && (
        <button
          className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
          onClick={() => {
            onDownload(menu.e);
            onClose();
          }}
        >
          <Play size={13} /> {tr("下载到本地", "Download to Library")}
        </button>
      )}
      <button
        className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
        onClick={() => {
          onRemove(menu.e);
          onClose();
        }}
      >
        <Trash2 size={13} /> {tr("从列表移除", "Remove from Playlist")}
      </button>
    </MenuSurface>,
    document.body,
  );
}
