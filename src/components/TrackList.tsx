import { createPortal } from "react-dom";
import { LocateFixed, Play } from "lucide-react";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { useDragList } from "../hooks/useDragList";
import { useLocatePill } from "../hooks/useLocatePill";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import type { PlaylistEntryMeta, TrackMeta } from "../types";
import LocateCurrentPill from "./LocateCurrentPill";
import { PlaylistPickerModal } from "./PlaylistPickerModal";
import { SheepEmptyMedallion } from "./sheep/SheepArt";
import {
  TrackContextMenus,
  type LocalMenuState,
  type OnlineMenuState,
} from "./trackList/TrackContextMenus";
import { LocalTrackRow, OnlineTrackRow } from "./trackList/TrackListRows";

const TagEditorModal = lazy(() => import("./TagEditorModal"));

interface TrackListProps {
  tracks: TrackMeta[];
  /** 追加在本地曲目之后的在线条目（如“我喜欢”里的在线收藏） */
  onlineEntries?: PlaylistEntryMeta[];
  /** 本地/在线交叉的归并行序列（“最近播放/我喜欢”按时间合并排序时使用） */
  mergedRows?: (
    | { type: "local"; t: TrackMeta }
    | { type: "online"; e: PlaylistEntryMeta }
  )[];
  /** 有表头时，将定位按钮放进序号栏，以免覆盖曲目操作。 */
  locateSlot?: HTMLElement | null;
  inCard?: boolean;
  emptyHint?: string;
  emptyAction?: { label: string; onClick: () => void };
  dragSortable?: boolean;
  onDragReorder?: (from: number, to: number) => void;
  selection?: {
    active: boolean;
    keys: Set<string>;
    onToggle: (key: string) => void;
  };
  onMetaClick?: (
    field: "artist" | "album",
    text: string,
    source?: "netease" | "qq" | "kugou",
  ) => void;
  onDeleteTrack?: (track: TrackMeta) => void;
  onPlayMerged?: (idx: number) => void;
}

export type { SortKey } from "../types";

type MergedRow =
  | { type: "local"; t: TrackMeta }
  | { type: "online"; e: PlaylistEntryMeta };

type RowEntry =
  | { type: "local"; t: TrackMeta; i: number; idxNum: number }
  | { type: "online"; e: PlaylistEntryMeta; i: number; idxNum: number };

const ROW_H = 64;
const DRAG_MAX = 500;

function toOnlineActionPayload(e: PlaylistEntryMeta) {
  return {
    kind: e.kind,
    id: e.kind === "netease" ? Number(e.onlineId) : (e.onlineId ?? ""),
    name: e.title,
    artist: e.artist,
    album: e.album,
    cover: e.cover,
    durationMs: Math.round(e.duration * 1000),
    mediaMid: e.mediaMid ?? "",
    vip: e.vip ?? false,
  };
}

export default function TrackList({
  tracks,
  onlineEntries = [],
  mergedRows,
  inCard,
  locateSlot,
  emptyHint,
  emptyAction,
  dragSortable,
  onDragReorder,
  selection,
  onMetaClick,
  onDeleteTrack,
  onPlayMerged,
}: TrackListProps) {
  const { tr } = useI18n();
  const [menu, setMenu] = useState<LocalMenuState | null>(null);
  const [onlineMenu, setOnlineMenu] = useState<OnlineMenuState | null>(null);
  const [pickerFor, setPickerFor] = useState<TrackMeta | null>(null);
  const [pickerOnline, setPickerOnline] = useState<PlaylistEntryMeta | null>(null);
  const [editingTags, setEditingTags] = useState<TrackMeta | null>(null);

  const current = useStore((s) => s.current);
  const playing = useStore((s) => s.playing);
  const playTracks = useStore((s) => s.playTracks);
  const playEntries = useStore((s) => s.playEntries);
  const entryToQueueItem = useStore((s) => s.entryToQueueItem);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const savedOnline = useStore((s) => s.savedOnline);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const toggleLike = useStore((s) => s.toggleLike);
  const addToQueue = useStore((s) => s.addToQueue);
  const playNext = useStore((s) => s.playNext);
  const unavailable = useStore((s) => s.unavailable);
  const uiTheme = useStore((s) => s.uiTheme);
  const theme = useStore((s) => s.theme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const isSheep = uiTheme === "sheep";

  const closeMenus = useCallback(() => {
    setMenu(null);
    setOnlineMenu(null);
  }, []);

  const hasMerged = !!mergedRows && mergedRows.length > 0;
  const { rowProps, setEnabled } = useDragList((from, to) => {
    if (dragSortable && onDragReorder) onDragReorder(from, to);
  });

  const localIndexById = useMemo(() => {
    const m = new Map<number, number>();
    tracks.forEach((t, i) => {
      if (!m.has(t.id)) m.set(t.id, i);
    });
    return m;
  }, [tracks]);

  const onlineIndexByKey = useMemo(() => {
    const m = new Map<string, number>();
    onlineEntries.forEach((e, k) => {
      const key = `${e.kind}-${e.onlineId ?? ""}`;
      if (!m.has(key)) m.set(key, k);
    });
    return m;
  }, [onlineEntries]);

  const rows = useMemo<RowEntry[]>(() => {
    if (hasMerged) {
      return (mergedRows as MergedRow[]).map((row, p) =>
        row.type === "local"
          ? {
              type: "local" as const,
              t: row.t,
              i: localIndexById.get(row.t.id) ?? 0,
              idxNum: p,
            }
          : {
              type: "online" as const,
              e: row.e,
              i: onlineIndexByKey.get(`${row.e.kind}-${row.e.onlineId ?? ""}`) ?? 0,
              idxNum: p,
            },
      );
    }
    return [
      ...tracks.map((t, i) => ({ type: "local" as const, t, i, idxNum: i })),
      ...onlineEntries.map((e, k) => ({
        type: "online" as const,
        e,
        i: k,
        idxNum: tracks.length + k,
      })),
    ];
  }, [hasMerged, mergedRows, tracks, onlineEntries, localIndexById, onlineIndexByKey]);

  const dragMode = !!dragSortable && !!onDragReorder && rows.length <= DRAG_MAX;
  const dragTooBig = !!dragSortable && !!onDragReorder && rows.length > DRAG_MAX;
  setEnabled(dragMode);

  const win = useVirtualWindow(rows.length, ROW_H);

  const currentIdx = useMemo(() => {
    if (!current) return -1;
    return rows.findIndex((r) =>
      r.type === "local"
        ? current.kind === "track" && current.id === r.t.id
        : current.kind === r.e.kind &&
          (r.e.kind === "netease"
            ? current.nid === Number(r.e.onlineId)
            : r.e.kind === "kugou"
              ? current.kgid === r.e.onlineId
              : current.qid === r.e.onlineId),
    );
  }, [rows, current]);

  const pill = useLocatePill({
    containerRef: win.containerRef,
    rowHeight: ROW_H,
    currentIndex: currentIdx,
  });

  if (!tracks.length && !onlineEntries.length && !hasMerged) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-4 anim-fade px-6 text-center">
        {isSheep ? (
          <SheepEmptyMedallion theme={theme} />
        ) : (
          <div className="relative">
            <div
              className="absolute -inset-8 rounded-full"
              style={{
                background: "radial-gradient(circle, var(--accent) 0%, transparent 65%)",
                opacity: 0.14,
              }}
            />
            <div
              className="relative w-[76px] h-[76px] rounded-3xl flex items-center justify-center"
              style={{
                background:
                  "linear-gradient(135deg, rgba(243,233,216,0.1), rgba(243,233,216,0.03))",
                border: "1px solid rgba(243,233,216,0.12)",
              }}
            >
              <Play size={30} className="text-[var(--ink-2)] ml-1" />
            </div>
          </div>
        )}
        <div className={`text-[14px] text-[var(--ink-2)] ${isSheep ? "sheep-serif tracking-wider" : ""}`}>
          {emptyHint ?? (isSheep ? tr("曲匣初启，静候佳音", "The vault awaits its first melody") : tr("这里空空如也", "Nothing here yet"))}
        </div>
        {isSheep && (
          <div className="text-[11.5px] text-[var(--ink-3)] -mt-2">
            {tr("三阳开泰 · 可拖入音频或从在线音源撷取心仪曲目", "Drop audio files or explore online sources")}
          </div>
        )}
        {emptyAction && (
          <button className="btn-primary mt-1" onClick={emptyAction.onClick}>
            {emptyAction.label}
          </button>
        )}
      </div>
    );
  }

  const renderRow = (r: RowEntry) => {
    if (r.type === "local") {
      const t = r.t;
      const active = current?.kind === "track" && current.id === t.id;
      const selKey = `track:${t.id}`;
      return (
        <LocalTrackRow
          key={`local-${t.id}`}
          track={t}
          idxNum={r.idxNum}
          active={active}
          playing={playing}
          checked={!!selection?.active && selection.keys.has(selKey)}
          selectionActive={!!selection?.active}
          isSkeuo={isSkeuo}
          isLiquid={isLiquid}
          isSheep={isSheep}
          dragProps={dragSortable && onDragReorder ? rowProps(r.idxNum) : undefined}
          onToggleSelect={() => selection?.onToggle(selKey)}
          onPlayOrToggle={() => {
            if (active) useStore.getState().togglePlay();
            else if (hasMerged && onPlayMerged) onPlayMerged(r.idxNum);
            else playTracks(tracks, r.i);
          }}
          onDoubleClickPlay={() =>
            hasMerged && onPlayMerged ? onPlayMerged(r.idxNum) : playTracks(tracks, r.i)
          }
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, track: t });
          }}
          onOpenMenuButton={(e) => {
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setMenu({ x: rect.right - 210, y: rect.bottom + 4, track: t });
          }}
          onMetaClick={onMetaClick}
          onToggleLike={() => toggleLike(t.id)}
          onPlayNext={() => playNext({ kind: "track", id: t.id })}
        />
      );
    }

    const e = r.e;
    const active =
      e.kind === "qq"
        ? current?.kind === "qq" && current.qid === e.onlineId
        : e.kind === "kugou"
          ? current?.kind === "kugou" && current.kgid === e.onlineId
          : e.kind === "bilibili"
            ? current?.kind === "bilibili" && current.qid === e.onlineId
            : e.kind === "navidrome"
              ? current?.kind === "navidrome" && current.qid === e.onlineId
              : current?.kind === "netease" && current.nid === Number(e.onlineId);
    const failKey = `${e.kind}:${e.onlineId}`;
    return (
      <OnlineTrackRow
        key={`online-${e.kind}-${e.onlineId}`}
        entry={e}
        idxNum={r.idxNum}
        active={active}
        playing={playing}
        checked={!!selection?.active && selection.keys.has(failKey)}
        selectionActive={!!selection?.active}
        isSkeuo={isSkeuo}
        isLiquid={isLiquid}
        isSheep={isSheep}
        unavailableReason={unavailable[failKey]}
        liked={!!savedOnline[`${e.kind}-${e.onlineId}`]}
        dragProps={dragSortable && onDragReorder ? rowProps(r.idxNum) : undefined}
        onToggleSelect={() => selection?.onToggle(failKey)}
        onPlayOrToggle={() => {
          if (active) useStore.getState().togglePlay();
          else if (hasMerged && onPlayMerged) onPlayMerged(r.idxNum);
          else playEntries(onlineEntries, Math.max(0, r.i));
        }}
        onDoubleClickPlay={() =>
          hasMerged && onPlayMerged
            ? onPlayMerged(r.idxNum)
            : playEntries(onlineEntries, Math.max(0, r.i))
        }
        onContextMenu={(ev) => {
          ev.preventDefault();
          setOnlineMenu({ x: ev.clientX, y: ev.clientY, entry: e });
        }}
        onOpenMenuButton={(ev) => {
          const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
          setOnlineMenu({ x: rect.right - 210, y: rect.bottom + 4, entry: e });
        }}
        onMetaClick={onMetaClick}
        onToggleLike={() => toggleLikeOnline(toOnlineActionPayload(e))}
        onPlayNext={() => {
          const item = entryToQueueItem(e);
          if (item) playNext(item);
        }}
      />
    );
  };

  return (
    <>
      {dragTooBig && (
        <div className="mx-3 mb-2 px-3 py-1.5 rounded-lg text-[11.5px] text-[var(--ink-2)] glass">
          {tr(
            `当前列表 ${rows.length} 首，超过 ${DRAG_MAX} 首暂不支持拖拽排序（已临时关闭，其它排序方式不受影响）`,
            `List has ${rows.length} tracks; drag reorder is disabled above ${DRAG_MAX} tracks (other sort modes still work)`,
          )}
        </div>
      )}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={win.containerRef}
          onScroll={win.onScroll}
          className={`flex-1 min-h-0 overflow-y-auto ${inCard ? "px-2.5 pt-2.5 pb-12" : "px-5 pb-[62px]"}`}
        >
          {dragMode ? (
            rows.map(renderRow)
          ) : (
            <>
              <div style={{ height: win.start * ROW_H }} aria-hidden />
              {rows.slice(win.start, win.end).map(renderRow)}
              <div style={{ height: Math.max(0, rows.length - win.end) * ROW_H }} aria-hidden />
            </>
          )}
        </div>
        {locateSlot ? (
          pill.show && createPortal(
            <button
              type="button"
              className="sheep-locate"
              title={tr("定位到正在播放", "Locate Playing")}
              aria-label={tr("定位到正在播放", "Locate Playing")}
              onClick={pill.locate}
            >
              <LocateFixed size={16} />
            </button>,
            locateSlot,
          )
        ) : (
          <LocateCurrentPill
            show={pill.show}
            onClick={pill.locate}
            className={`absolute ${inCard ? "bottom-[98px]" : "bottom-[70px]"} left-1/2 -translate-x-1/2`}
          />
        )}
      </div>

      <TrackContextMenus
        menu={menu}
        onlineMenu={onlineMenu}
        isLiquid={isLiquid}
        onlineLiked={
          onlineMenu
            ? !!savedOnline[`${onlineMenu.entry.kind}-${onlineMenu.entry.onlineId}`]
            : false
        }
        onClose={closeMenus}
        onPlayLocal={(t) => {
          const idx = Math.max(0, tracks.findIndex((x) => x.id === t.id));
          playTracks(tracks, idx);
        }}
        onPlayNextLocal={(t) => playNext({ kind: "track", id: t.id })}
        onQueueLocal={(t) => addToQueue({ kind: "track", id: t.id })}
        onPickLocalPlaylist={(t) => setPickerFor(t)}
        onEditTags={(t) => setEditingTags(t)}
        onDeleteTrack={onDeleteTrack}
        onPlayOnline={(entry) => {
          const idx = Math.max(
            0,
            onlineEntries.findIndex(
              (x) => x.kind === entry.kind && x.onlineId === entry.onlineId,
            ),
          );
          playEntries(onlineEntries, idx);
        }}
        onPlayNextOnline={(entry) => {
          const item = entryToQueueItem(entry);
          if (item) playNext(item);
        }}
        onQueueOnline={(entry) => {
          const item = entryToQueueItem(entry);
          if (item) addToQueue(item);
        }}
        onDownloadOnline={(entry) => downloadOnline(toOnlineActionPayload(entry))}
        onPickOnlinePlaylist={(entry) => setPickerOnline(entry)}
        onToggleLikeOnline={(entry) => toggleLikeOnline(toOnlineActionPayload(entry))}
      />

      {/* 在线条目 / 本地曲目统一复用通用播放列表选择器 */}
      <PlaylistPickerModal
        rows={pickerOnline ? [pickerOnline] : null}
        onClose={() => setPickerOnline(null)}
        onSelectPlaylist={async (pid) => {
          if (pickerOnline) {
            await useStore.getState().addOnlineToPlaylist(pid, {
              kind: pickerOnline.kind,
              id: pickerOnline.onlineId ?? "",
              name: pickerOnline.title,
              artist: pickerOnline.artist,
              album: pickerOnline.album,
              cover: pickerOnline.cover,
              durationMs: Math.round(pickerOnline.duration * 1000),
              mediaMid: pickerOnline.mediaMid ?? "",
              vip: pickerOnline.vip ?? false,
            });
          }
        }}
      />

      <PlaylistPickerModal
        rows={pickerFor ? [pickerFor] : null}
        onClose={() => setPickerFor(null)}
        onSelectPlaylist={async (pid) => {
          if (pickerFor) await useStore.getState().addToPlaylist(pid, pickerFor.id);
        }}
      />

      {editingTags && (
        <Suspense fallback={null}>
          <TagEditorModal track={editingTags} onClose={() => setEditingTags(null)} />
        </Suspense>
      )}
    </>
  );
}
