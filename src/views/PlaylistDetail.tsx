import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ConfirmModal, InputModal, PlaylistDownloadConfirmModal } from "../components/Dialogs";
import LocateCurrentPill from "../components/LocateCurrentPill";
import ViewShell from "../components/ViewShell";
import { useDragList } from "../hooks/useDragList";
import { useLocatePill } from "../hooks/useLocatePill";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import type { OnlineDownloadRow, PlaylistEntryMeta } from "../types";
import { PlaylistBatchBar, PlaylistHeader } from "./playlist/PlaylistHeader";
import {
  PlaylistRowItem,
  PlaylistRowMenu,
  type DetailRow,
} from "./playlist/PlaylistRowItem";

export default function PlaylistDetail({ id }: { id: number }) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const playlists = useStore((s) => s.playlists);
  const ensurePlaylistEntries = useStore((s) => s.ensurePlaylistEntries);
  const tracks = useStore((s) => s.tracks);
  const search = useStore((s) => s.search);
  const setSearch = useStore((s) => s.setSearch);
  const openDetailPage = useStore((s) => s.openDetailPage);
  const playing = useStore((s) => s.playing);
  const playEntries = useStore((s) => s.playEntries);
  const entryToQueueItem = useStore((s) => s.entryToQueueItem);
  const removePlaylistEntryRow = useStore((s) => s.removePlaylistEntryRow);
  const removePlaylistEntryRows = useStore((s) => s.removePlaylistEntryRows);
  const toast = useStore((s) => s.toast);
  const toggleLike = useStore((s) => s.toggleLike);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const downloadPlaylistBatch = useStore((s) => s.downloadPlaylistBatch);
  const batchDownload = useStore((s) => s.batchDownload);
  const playNext = useStore((s) => s.playNext);
  const deletePlaylist = useStore((s) => s.deletePlaylist);
  const reorderPlaylist = useStore((s) => s.reorderPlaylist);
  const renamePlaylist = useStore((s) => s.renamePlaylist);
  const exportM3u = useStore((s) => s.exportPlaylistM3u);
  const importM3u = useStore((s) => s.importPlaylistM3u);
  const current = useStore((s) => s.current);
  const savedOnline = useStore((s) => s.savedOnline);
  const unavailable = useStore((s) => s.unavailable);

  const [confirmDel, setConfirmDel] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [confirmBatchRemove, setConfirmBatchRemove] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [downloadConfirm, setDownloadConfirm] = useState<{
    name: string;
    rows: OnlineDownloadRow[];
    localCount: number;
  } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; e: PlaylistEntryMeta } | null>(null);

  const plSearchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = () => plSearchRef.current?.focus();
    window.addEventListener("rm:focus-search", focus);
    return () => window.removeEventListener("rm:focus-search", focus);
  }, []);

  const pl = playlists.find((p) => p.id === id);

  useEffect(() => {
    setBatchMode(false);
    setSel(new Set());
    void ensurePlaylistEntries(id);
  }, [id, ensurePlaylistEntries]);

  const [debouncedSearch, setDebouncedSearch] = useState(search);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 180);
    return () => clearTimeout(t);
  }, [search]);

  const tracksById = useMemo(() => new Map(tracks.map((t) => [t.id, t])), [tracks]);

  const list = useMemo<DetailRow[]>(() => {
    if (!pl) return [];
    return pl.entries
      .filter((e) => matchSearchEntry(e, debouncedSearch))
      .map((e): DetailRow => {
        const base = {
          entry: e,
          name: e.title,
          artist: e.artist,
          album: e.album,
          cover: e.cover,
          durationMs: e.duration * 1000,
        };
        if (e.kind === "local") {
          const t = e.trackId != null ? tracksById.get(e.trackId) : undefined;
          return {
            ...base,
            kind: "track",
            id: e.trackId ?? 0,
            name: t ? t.title : e.title,
            artist: t ? t.artist : e.artist,
            album: t ? t.album : e.album,
            cover: t ? t.cover : e.cover,
            durationMs: t ? t.duration * 1000 : e.duration * 1000,
            liked: t?.liked ?? false,
          };
        }
        if (e.kind === "netease") {
          return {
            ...base,
            kind: "netease",
            id: Number(e.onlineId ?? 0),
            liked: !!savedOnline[`netease-${e.onlineId}`],
          };
        }
        const kind =
          e.kind === "kugou" || e.kind === "bilibili" || e.kind === "navidrome" ? e.kind : "qq";
        return {
          ...base,
          kind,
          id: e.onlineId ?? "",
          liked: !!savedOnline[`${kind}-${e.onlineId}`],
        };
      });
  }, [pl, tracksById, debouncedSearch, savedOnline]);

  const toggleSel = (rowid: number) => {
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(rowid)) next.delete(rowid);
      else next.add(rowid);
      return next;
    });
  };

  useEffect(() => {
    if (!batchMode) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || el?.isContentEditable) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setBatchMode(false);
        setSel(new Set());
      } else if ((e.ctrlKey || e.metaKey) && e.code === "KeyA") {
        e.preventDefault();
        setSel(new Set(list.map((r) => r.entry.rowid)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [batchMode, list]);

  const doExportM3u = async () => {
    if (!pl) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path = await save({
        title: tr("导出歌单为 M3U", "Export Playlist as M3U"),
        defaultPath: `${pl.name}.m3u8`,
        filters: [{ name: tr("M3U 歌单", "M3U Playlist"), extensions: ["m3u8", "m3u"] }],
      });
      if (path) await exportM3u(pl.id, path);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const doImportM3u = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        title: tr("导入 M3U 歌单", "Import M3U Playlist"),
        multiple: false,
        filters: [{ name: tr("M3U 歌单", "M3U Playlist"), extensions: ["m3u8", "m3u"] }],
      });
      if (!picked || typeof picked !== "string") return;
      const fallbackName = tr("导入歌单", "Imported Playlist");
      const stem = picked.split(/[\\/]/).pop() ?? fallbackName;
      const name = stem.replace(/\.(m3u8?|M3U8?)$/, "") || fallbackName;
      await importM3u(name, picked);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const handleBatchRemove = async () => {
    const rowids = Array.from(sel);
    if (rowids.length > 0) {
      await removePlaylistEntryRows(rowids);
      setSel(new Set());
      setBatchMode(false);
    }
    setConfirmBatchRemove(false);
  };

  const openDownloadConfirm = (rowsToCheck: DetailRow[]) => {
    if (!pl) return;
    const online: OnlineDownloadRow[] = [];
    for (const r of rowsToCheck) {
      if (r.kind !== "track") {
        online.push({
          kind: r.kind,
          id: r.id,
          name: r.name,
          artist: r.artist,
          album: r.album,
          cover: r.cover,
          durationMs: r.durationMs,
          mediaMid: r.entry.mediaMid,
        });
      }
    }
    const localCount = rowsToCheck.length - online.length;
    if (!online.length) {
      toast(tr("当前所选曲目均为本地文件，无需下载", "All tracks here are local files"), "info");
      return;
    }
    setDownloadConfirm({ name: pl.name, rows: online, localCount });
  };

  const playlistOnlineCount = useMemo(
    () => (pl ? pl.entries.filter((e) => e.kind !== "local").length : 0),
    [pl],
  );

  const { rowProps } = useDragList((from, to) => {
    if (!pl) return;
    const allEntries = pl.entries;
    if (!search && !debouncedSearch) {
      const rows = list.map((r) => r.entry);
      const [moved] = rows.splice(from, 1);
      rows.splice(to, 0, moved);
      reorderPlaylist(pl.id, rows.map((r) => r.rowid));
      return;
    }
    const movedRow = list[from]?.entry;
    if (!movedRow || from === to) return;
    const anchor = list[from < to ? to + 1 : to]?.entry ?? null;
    const rows = allEntries.filter((e) => e.rowid !== movedRow.rowid);
    const anchorIdx = anchor ? rows.findIndex((e) => e.rowid === anchor.rowid) : -1;
    rows.splice(anchorIdx >= 0 ? anchorIdx : rows.length, 0, movedRow);
    reorderPlaylist(pl.id, rows.map((e) => e.rowid));
  });

  const ROW_H = 60;
  const windowed = list.length > 500;
  const win = useVirtualWindow(list.length, ROW_H);

  const isCurrentRow = (r: DetailRow) =>
    current != null &&
    (r.kind === "track"
      ? current.kind === "track" && current.id === r.id
      : current.kind === r.kind &&
        (r.kind === "netease"
          ? current.nid === r.id
          : r.kind === "kugou"
            ? current.kgid === r.id
            : current.qid === r.id));

  const currentIdx = useMemo(() => list.findIndex(isCurrentRow), [list, current]);
  const pill = useLocatePill({
    containerRef: win.containerRef,
    rowHeight: ROW_H,
    currentIndex: currentIdx,
  });

  useLayoutEffect(() => {
    const doLocate = () => {
      const el = win.containerRef.current;
      if (!el) return;
      if (currentIdx >= 0) win.scrollToIndex(currentIdx);
      else el.scrollTop = 0;
    };
    doLocate();
    let raf = 0;
    let frame = 0;
    const tick = () => {
      doLocate();
      frame += 1;
      if (frame < 3) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!pl) {
    return (
      <div className="flex-1 flex items-center justify-center text-[var(--ink-2)]">
        {tr("播放列表不存在", "Playlist not found")}
      </div>
    );
  }

  return (
    <>
      <ViewShell
        uiTheme={uiTheme}
        header={
          <PlaylistHeader
            pl={pl}
            listCount={list.length}
            windowed={windowed}
            isLiquid={isLiquid}
            isSkeuo={isSkeuo}
            playlistOnlineCount={playlistOnlineCount}
            batchDownloadBusy={batchDownload != null}
            batchMode={batchMode}
            moreOpen={moreOpen}
            setMoreOpen={setMoreOpen}
            search={search}
            setSearch={setSearch}
            searchRef={plSearchRef}
            onPlayAll={() => playEntries(list.map((r) => r.entry), 0)}
            onShuffle={() =>
              playEntries(
                list.map((r) => r.entry),
                Math.floor(Math.random() * Math.max(1, list.length)),
              )
            }
            onOpenDownload={() => openDownloadConfirm(list)}
            onToggleBatch={() => {
              setBatchMode((v) => !v);
              setSel(new Set());
            }}
            onOpenRename={() => setRenameOpen(true)}
            onExportM3u={doExportM3u}
            onImportM3u={doImportM3u}
            onOpenDelete={() => setConfirmDel(true)}
          />
        }
        cardHeader={
          batchMode ? (
            <PlaylistBatchBar
              selectedCount={sel.size}
              totalCount={list.length}
              batchDownloadBusy={batchDownload != null}
              onSelectAll={() => setSel(new Set(list.map((r) => r.entry.rowid)))}
              onClear={() => setSel(new Set())}
              onDownloadSelected={() =>
                openDownloadConfirm(list.filter((r) => sel.has(r.entry.rowid)))
              }
              onOpenBatchRemove={() => setConfirmBatchRemove(true)}
              onExit={() => {
                setBatchMode(false);
                setSel(new Set());
              }}
            />
          ) : null
        }
        headerClass="pt-5 pb-4 px-5 flex gap-5 items-center shrink-0"
        liquidHeaderClass="pt-5 pb-4 px-5 flex gap-5 items-center shrink-0 border-b border-[var(--line)]"
        bottomPadding={isSkeuo ? "pb-[96px]" : "pb-[86px]"}
      >
        {list.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-[13px] text-[var(--ink-2)]">
            {search
              ? tr(
                  "没有匹配筛选的歌曲（点右侧 ✕ 清除筛选）",
                  "No matching tracks (click ✕ on the right to clear)",
                )
              : tr(
                  "列表里还没有歌曲（可在在线曲库右键添加）",
                  "No tracks yet (right-click any online track to add)",
                )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-9 px-6 border-b border-[var(--line)] text-[11px] font-semibold text-[var(--ink-3)] tracking-wider select-none shrink-0">
              <span className="text-center">#</span>
              <span className="pl-1">{tr("歌曲", "TITLE")}</span>
              <span>{tr("专辑", "ALBUM")}</span>
              <span className="text-right">{tr("时长", "DURATION")}</span>
              <span className="text-right pr-2">{tr("操作", "ACTIONS")}</span>
            </div>
            <div
              ref={win.containerRef}
              onScroll={win.onScroll}
              className="flex-1 min-h-0 overflow-y-auto px-2 pt-1.5 pb-4"
            >
              <div
                style={{ height: (windowed ? win.start : 0) * ROW_H }}
                aria-hidden
                data-drag-skip
              />
              {(windowed ? list.slice(win.start, win.end) : list).map((r, k) => {
                const i = windowed ? win.start + k : k;
                const active = isCurrentRow(r);
                const unavailableReason =
                  r.kind !== "track" ? unavailable[`${r.kind}:${r.id}`] : undefined;
                return (
                  <PlaylistRowItem
                    key={r.entry.rowid}
                    row={r}
                    index={i}
                    active={active}
                    playing={playing}
                    batchMode={batchMode}
                    isSelected={batchMode && sel.has(r.entry.rowid)}
                    isSkeuo={isSkeuo}
                    isLiquid={isLiquid}
                    unavailableReason={unavailableReason}
                    dragProps={windowed || batchMode ? undefined : rowProps(i)}
                    onToggleSel={() => toggleSel(r.entry.rowid)}
                    onPlayOrToggle={() => {
                      if (active) useStore.getState().togglePlay();
                      else playEntries(list.map((x) => x.entry), i);
                    }}
                    onDoubleClickPlay={() => playEntries(list.map((x) => x.entry), i)}
                    onContextMenu={(ev) => {
                      if (batchMode) return;
                      ev.preventDefault();
                      setMenu({ x: ev.clientX, y: ev.clientY, e: r.entry });
                    }}
                    onOpenDetail={openDetailPage}
                    onToggleLike={() => {
                      if (r.kind === "track") toggleLike(r.id);
                      else
                        toggleLikeOnline({
                          kind: r.kind,
                          id: r.id,
                          name: r.name,
                          artist: r.artist,
                          album: r.album,
                          cover: r.cover,
                          durationMs: r.durationMs,
                          mediaMid: r.entry.mediaMid,
                          vip: r.entry.vip,
                        });
                    }}
                    onPlayNext={() => {
                      const item = entryToQueueItem(r.entry);
                      if (item) playNext(item);
                    }}
                    onOpenMoreMenu={(ev) => {
                      const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
                      setMenu({ x: rect.right - 215, y: rect.bottom + 4, e: r.entry });
                    }}
                  />
                );
              })}
              <div
                style={{ height: Math.max(0, (windowed ? list.length - win.end : 0)) * ROW_H }}
                aria-hidden
                data-drag-skip
              />
            </div>
          </>
        )}
        <LocateCurrentPill
          show={pill.show}
          onClick={pill.locate}
          className="absolute bottom-[72px] left-1/2 -translate-x-1/2"
        />
      </ViewShell>

      <ConfirmModal
        open={confirmDel}
        title={tr("删除播放列表", "Delete Playlist")}
        danger
        confirmText={tr("删除", "Delete")}
        onClose={() => setConfirmDel(false)}
        onConfirm={() => deletePlaylist(pl.id)}
      >
        {tr(
          `确定删除播放列表「${pl.name}」？列表中的曲目不会被删除。`,
          `Delete playlist "${pl.name}"? Tracks inside will not be deleted.`,
        )}
      </ConfirmModal>

      <ConfirmModal
        open={confirmBatchRemove}
        title={tr("批量从歌单移除", "Remove Tracks from Playlist")}
        danger
        confirmText={tr(`确认移除 (${sel.size} 首)`, `Remove (${sel.size})`)}
        onClose={() => setConfirmBatchRemove(false)}
        onConfirm={handleBatchRemove}
      >
        <p className="text-[13px] text-[var(--ink)] font-medium mb-1.5">
          {tr(
            `确定从歌单「${pl.name}」中移除选中的 ${sel.size} 首歌曲？`,
            `Remove ${sel.size} selected ${sel.size === 1 ? "track" : "tracks"} from "${pl.name}"?`,
          )}
        </p>
        <p className="text-[12px] text-[var(--ink-3)]">
          {tr(
            "注意：仅从当前歌单中移除该歌曲记录，不会删除硬盘上的本地音乐文件。",
            "Note: This only removes entries from the playlist; local files on disk will not be deleted.",
          )}
        </p>
      </ConfirmModal>

      <InputModal
        open={renameOpen}
        title={tr("重命名播放列表", "Rename Playlist")}
        initialValue={pl.name}
        confirmText={tr("重命名", "Rename")}
        onClose={() => setRenameOpen(false)}
        onConfirm={(name) => void renamePlaylist(pl.id, name)}
      />

      <PlaylistRowMenu
        menu={menu}
        isLiquid={isLiquid}
        onClose={() => setMenu(null)}
        onPlay={(e) => {
          const idx = list.findIndex((r) => r.entry.rowid === e.rowid);
          playEntries(list.map((r) => r.entry), Math.max(0, idx));
        }}
        onPlayNext={(e) => {
          const item = entryToQueueItem(e);
          if (item) playNext(item);
        }}
        onDownload={(e) => {
          const r = list.find((x) => x.entry.rowid === e.rowid);
          if (r) {
            downloadOnline({
              kind: r.kind,
              id: r.id,
              name: r.name,
              artist: r.artist,
              album: r.album,
              cover: r.cover,
              durationMs: r.durationMs,
              mediaMid: r.entry.mediaMid,
            });
          }
        }}
        onRemove={(e) => removePlaylistEntryRow(e.rowid)}
      />

      <PlaylistDownloadConfirmModal
        open={downloadConfirm != null}
        playlistName={downloadConfirm?.name ?? ""}
        onlineCount={downloadConfirm?.rows.length ?? 0}
        localCount={downloadConfirm?.localCount ?? 0}
        onClose={() => setDownloadConfirm(null)}
        onConfirm={() => {
          if (!downloadConfirm) return;
          void downloadPlaylistBatch(downloadConfirm.name, downloadConfirm.rows, {
            skippedLocal: downloadConfirm.localCount,
          });
          setBatchMode(false);
          setSel(new Set());
        }}
      />
    </>
  );
}

function matchSearchEntry(e: PlaylistEntryMeta, q: string): boolean {
  if (!q) return true;
  const s = q.toLowerCase();
  return (
    e.title.toLowerCase().includes(s) ||
    e.artist.toLowerCase().includes(s) ||
    e.album.toLowerCase().includes(s)
  );
}
