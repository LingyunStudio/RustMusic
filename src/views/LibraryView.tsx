import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import LibraryFolderRail from "../components/LibraryFolderRail";
import LibraryGridView from "../components/LibraryGridView";
import { PlaylistPickerModal } from "../components/PlaylistPickerModal";
import TrackList, { type SortKey } from "../components/TrackList";
import ViewShell from "../components/ViewShell";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import type { PlaylistEntryMeta, QueueItem, TrackMeta } from "../types";
import { matchSearch } from "../utils";
import {
  buildLibraryFolderTree,
  isTrackInFolder,
  type LibraryFolderNode,
} from "../utils/libraryFolders";
import {
  LibraryBatchBar,
  LibraryDeleteModals,
  type BatchRowItem,
} from "./library/LibraryBatchBar";
import { LibraryFolderBar } from "./library/LibraryFolderBar";
import { LibraryHeader, type LibraryMode, type LibraryTab } from "./library/LibraryHeader";

type MergedRowList = (
  | { type: "local"; t: TrackMeta }
  | { type: "online"; e: PlaylistEntryMeta }
)[];

export default function LibraryView({ mode, folderKey }: { mode: LibraryMode; folderKey?: string }) {
  const { tr, lang } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const isSheep = uiTheme === "sheep";
  const tracks = useStore((s) => s.tracks);
  const search = useStore((s) => s.search);
  const setSearch = useStore((s) => s.setSearch);
  const scan = useStore((s) => s.scan);
  const playTracks = useStore((s) => s.playTracks);
  const folders = useStore((s) => s.folders);
  const addFolderByDialog = useStore((s) => s.addFolderByDialog);
  const likedOnline = useStore((s) => s.likedOnline);
  const recentOnline = useStore((s) => s.recentOnline);
  const playEntries = useStore((s) => s.playEntries);
  const manualOrder = useStore((s) => s.manualOrder);
  const manualOrderLoaded = useStore((s) => s.manualOrderLoaded);
  const listSort = useStore((s) => s.listSort);
  const setListSort = useStore((s) => s.setListSort);
  const libraryFolderKey = useStore((s) => s.libraryFolderKey);
  const setLibraryFolderKey = useStore((s) => s.setLibraryFolderKey);
  const libraryFolderRailOpen = useStore((s) => s.libraryFolderRailOpen);
  const setLibraryFolderRailOpen = useStore((s) => s.setLibraryFolderRailOpen);
  const pinnedFolders = useStore((s) => s.pinnedFolders);
  const pinFolderToPlaylists = useStore((s) => s.pinFolderToPlaylists);
  const unpinFolderFromPlaylists = useStore((s) => s.unpinFolderFromPlaylists);
  const convertFolderToPlaylist = useStore((s) => s.convertFolderToPlaylist);
  const rowKeyOf = useStore((s) => s.rowKeyOf);
  const saveManualOrder = useStore((s) => s.saveManualOrder);
  const addTracksToPlaylist = useStore((s) => s.addTracksToPlaylist);
  const addOnlineTracksToPlaylist = useStore((s) => s.addOnlineTracksToPlaylist);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const toast = useStore((s) => s.toast);
  const openDetailPage = useStore((s) => s.openDetailPage);
  const deleteTrack = useStore((s) => s.deleteTrack);
  const deleteTracks = useStore((s) => s.deleteTracks);

  const [deleteTarget, setDeleteTarget] = useState<TrackMeta | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [locateSlot, setLocateSlot] = useState<HTMLSpanElement | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [pickerOpen, setPickerOpen] = useState(false);

  const [libraryTab, setLibraryTab] = useState<LibraryTab>(() => {
    try {
      const v = localStorage.getItem("rustmusic.libraryTab");
      if (v === "albums" || v === "artists") return v;
    } catch {}
    return "tracks";
  });
  const switchLibraryTab = (tab: LibraryTab) => {
    setLibraryTab(tab);
    if (tab !== "tracks" && batchMode) {
      setBatchMode(false);
      setSel(new Set());
    }
    try {
      localStorage.setItem("rustmusic.libraryTab", tab);
    } catch {}
  };
  const showGrid = mode === "library" && libraryTab !== "tracks";

  const [recentSort, setRecentSort] = useState<{ key: SortKey; dir: 1 | -1 }>({
    key: "added",
    dir: -1,
  });
  const [folderSort, setFolderSort] = useState<{ key: SortKey; dir: 1 | -1 }>(() =>
    listSort.library.key === "manual" ? { key: "added", dir: -1 } : listSort.library,
  );
  const activeSort =
    mode === "recent" ? recentSort : mode === "folder" ? folderSort : listSort[mode];
  const sortKey = activeSort.key;
  const dir = activeSort.dir;

  const folderTree = useMemo(
    () =>
      mode === "library"
        ? buildLibraryFolderTree(tracks, folders, lang)
        : {
            roots: [] as LibraryFolderNode[],
            byKey: new Map<string, LibraryFolderNode>(),
            hasCategories: false,
          },
    [mode, tracks, folders, lang],
  );
  const allLocalCount = useMemo(
    () => (mode === "library" ? tracks.filter((t) => !t.missing).length : 0),
    [mode, tracks],
  );
  const selectedFolder = useMemo(() => {
    if (mode !== "library" || !libraryFolderKey) return null;
    const node = folderTree.byKey.get(libraryFolderKey);
    return node && node.totalCount > 0 ? node : null;
  }, [mode, libraryFolderKey, folderTree]);
  const activePinnedFolder =
    mode === "folder" ? pinnedFolders.find((f) => f.key === (folderKey ?? "")) ?? null : null;
  const effectiveFolderKey =
    mode === "folder"
      ? activePinnedFolder?.key ?? folderKey ?? ""
      : selectedFolder?.key ?? null;
  const showFolderRail =
    mode === "library" &&
    folderTree.roots.length > 0 &&
    (libraryFolderRailOpen ?? folderTree.hasCategories);
  const selectedFolderPinned = selectedFolder
    ? pinnedFolders.some((f) => f.key === selectedFolder.key)
    : false;

  const [debouncedSearch, setDebouncedSearch] = useState(search);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 180);
    return () => clearTimeout(t);
  }, [search]);

  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const focus = () => searchInputRef.current?.focus();
    window.addEventListener("rm:focus-search", focus);
    return () => window.removeEventListener("rm:focus-search", focus);
  }, []);

  const orderList = mode === "liked" ? "liked" : "library";
  const manualMap = manualOrder[orderList] ?? {};
  const manualActive = sortKey === "manual" && (mode === "library" || mode === "liked");

  const rowManualPos = (r: MergedRowList[number]) =>
    manualMap[
      r.type === "local"
        ? rowKeyOf({ kind: "local", trackId: r.t.id })
        : rowKeyOf({ kind: r.e.kind, onlineId: r.e.onlineId })
    ] ?? 0;

  const onlineLikedEntries: PlaylistEntryMeta[] = useMemo(() => {
    if (mode !== "liked") return [];
    return likedOnline.filter((e) => {
      if (!debouncedSearch) return true;
      const s = debouncedSearch.toLowerCase();
      return (
        e.title.toLowerCase().includes(s) ||
        e.artist.toLowerCase().includes(s) ||
        e.album.toLowerCase().includes(s)
      );
    });
  }, [mode, likedOnline, debouncedSearch]);

  const onlineRecentEntries: PlaylistEntryMeta[] = useMemo(() => {
    if (mode !== "recent") return [];
    return recentOnline.filter((e) => {
      if (!debouncedSearch) return true;
      const s = debouncedSearch.toLowerCase();
      return (
        e.title.toLowerCase().includes(s) ||
        e.artist.toLowerCase().includes(s) ||
        e.album.toLowerCase().includes(s)
      );
    });
  }, [mode, recentOnline, debouncedSearch]);

  const filtered = useMemo(() => {
    let list: TrackMeta[];
    if (mode === "liked") list = tracks.filter((t) => t.liked);
    else if (mode === "recent") list = tracks.filter((t) => t.lastPlayed > 0);
    else if (mode === "folder")
      list = effectiveFolderKey
        ? tracks.filter((t) => !t.missing && isTrackInFolder(t.path, effectiveFolderKey))
        : [];
    else
      list = tracks.filter(
        (t) => !t.missing && (!effectiveFolderKey || isTrackInFolder(t.path, effectiveFolderKey)),
      );
    return list.filter((t) => matchSearch(t, debouncedSearch));
  }, [tracks, mode, effectiveFolderKey, debouncedSearch]);

  const rowKeys = (
    r: MergedRowList[number],
    viewMode: LibraryMode,
    key: SortKey,
  ): string | number => {
    const t = r.type === "local" ? r.t : null;
    const e = r.type === "online" ? r.e : null;
    switch (key) {
      case "manual":
        return rowManualPos(r) > 0
          ? rowManualPos(r)
          : viewMode === "liked"
            ? -(t ? t.likedAt : (e!.likedAt ?? 0))
            : -(t ? t.id : 0);
      case "added":
        if (viewMode === "liked") return t ? t.likedAt : (e!.likedAt ?? 0);
        if (viewMode === "recent") return t ? t.lastPlayed : (e!.lastPlayed ?? 0);
        return t ? t.id : 0;
      case "title":
        return t ? t.title : e!.title;
      case "artist":
        return t ? t.artist : e!.artist;
      case "album":
        return t ? t.album : e!.album;
      case "duration":
        return t ? t.duration : e!.duration;
    }
  };

  const collator = useMemo(
    () => new Intl.Collator(lang === "en" ? "en" : "zh-CN", { numeric: true, sensitivity: "base" }),
    [lang],
  );

  const rowCmp = (a: MergedRowList[number], b: MergedRowList[number]) => {
    const ka = rowKeys(a, mode, sortKey);
    const kb = rowKeys(b, mode, sortKey);
    const d =
      typeof ka === "string" || typeof kb === "string"
        ? collator.compare(String(ka), String(kb))
        : (ka as number) - (kb as number);
    if (d !== 0) return d;
    return a.type === b.type ? 0 : a.type === "local" ? -1 : 1;
  };

  const mergedRows = useMemo(() => {
    if (mode !== "recent" && mode !== "liked") return [];
    const onlineEntries = mode === "recent" ? onlineRecentEntries : onlineLikedEntries;
    const rows: MergedRowList = [
      ...filtered.map((t) => ({ type: "local" as const, t })),
      ...onlineEntries.map((e) => ({ type: "online" as const, e })),
    ];
    rows.sort((a, b) => (sortKey === "manual" ? 1 : dir) * rowCmp(a, b));
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sortKey, dir, filtered, onlineRecentEntries, onlineLikedEntries, manualMap, collator]);

  const sortedTracks = useMemo(() => {
    if (mode !== "library" && mode !== "folder") return filtered;
    const m = sortKey === "manual" ? 1 : dir;
    const keyOf = (t: TrackMeta): string | number => {
      switch (sortKey) {
        case "manual": {
          const p = manualMap[rowKeyOf({ kind: "local", trackId: t.id })] ?? 0;
          return p > 0 ? p : -t.id;
        }
        case "added":
          return t.id;
        case "title":
          return t.title;
        case "artist":
          return t.artist;
        case "album":
          return t.album;
        case "duration":
          return t.duration;
      }
    };
    return [...filtered].sort((a, b) => {
      const ka = keyOf(a);
      const kb = keyOf(b);
      const d =
        typeof ka === "string" || typeof kb === "string"
          ? collator.compare(String(ka), String(kb))
          : (ka as number) - (kb as number);
      return m * d;
    });
  }, [filtered, mode, sortKey, dir, manualMap, collator, rowKeyOf]);

  const onlineEntries = mode === "recent" ? onlineRecentEntries : onlineLikedEntries;
  const mergedEntries = useMemo(() => {
    if (mergedRows.length === 0) return [];
    return mergedRows.map((r) =>
      r.type === "local"
        ? ({
            rowid: 0,
            kind: "local" as const,
            trackId: r.t.id,
            onlineId: null,
            title: r.t.title,
            artist: r.t.artist,
            album: r.t.album,
            cover: r.t.cover,
            duration: r.t.duration,
          } as PlaylistEntryMeta)
        : r.e,
    );
  }, [mergedRows]);

  const totalSecs = useMemo(
    () =>
      Math.floor(
        filtered.reduce((a, t) => a + t.duration, 0) +
          onlineEntries.reduce((a, e) => a + e.duration, 0),
      ),
    [filtered, onlineEntries],
  );
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const totalDesc =
    totalSecs >= 3600
      ? tr(`${hrs} 小时 ${mins} 分钟`, `${hrs} hr ${mins} min`)
      : tr(`${Math.floor(totalSecs / 60)} 分钟`, `${Math.floor(totalSecs / 60)} min`);
  const totalCount = filtered.length + onlineEntries.length;

  const playAll = (random: boolean) => {
    if (mergedEntries.length) {
      playEntries(
        mergedEntries,
        random ? Math.floor(Math.random() * mergedEntries.length) : 0,
      );
    } else if (sortedTracks.length) {
      playTracks(sortedTracks, random ? Math.floor(Math.random() * sortedTracks.length) : 0);
    }
  };

  const allRows = useMemo<MergedRowList>(() => {
    if (mode === "liked") {
      return [
        ...tracks.filter((t) => t.liked).map((t) => ({ type: "local" as const, t })),
        ...likedOnline.map((e) => ({ type: "online" as const, e })),
      ];
    }
    if (mode === "library") {
      return tracks.filter((t) => !t.missing).map((t) => ({ type: "local" as const, t }));
    }
    return [];
  }, [mode, tracks, likedOnline]);

  const dragRows = useMemo<MergedRowList>(() => {
    if (mode === "recent" || mode === "folder") return [];
    if (mode === "liked") return mergedRows;
    return sortedTracks.map((t) => ({ type: "local" as const, t }));
  }, [mode, mergedRows, sortedTracks]);

  const keyOfRow = (r: MergedRowList[number]) =>
    r.type === "local"
      ? rowKeyOf({ kind: "local", trackId: r.t.id })
      : rowKeyOf({ kind: r.e.kind, onlineId: r.e.onlineId });

  const batchRows = useMemo<BatchRowItem[]>(() => {
    if (mode === "library" || mode === "folder") {
      return sortedTracks.map((t) => ({ key: `track:${t.id}`, type: "local", t }));
    }
    return mergedRows.map((r) =>
      r.type === "local"
        ? { key: `track:${r.t.id}`, type: "local", t: r.t }
        : { key: `${r.e.kind}:${r.e.onlineId}`, type: "online", e: r.e },
    );
  }, [mode, sortedTracks, mergedRows]);

  const selectedBatch = batchRows.filter((r) => sel.has(r.key));
  const selectedLocalTracks = selectedBatch.filter(
    (r): r is Extract<BatchRowItem, { type: "local" }> => r.type === "local",
  );

  const toggleSelKey = (key: string) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  useEffect(() => {
    if (!batchMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("[data-modal-layer], [data-popup-menu]")) return;
      const el = e.target as HTMLElement | null;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || el?.isContentEditable) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setBatchMode(false);
        setSel(new Set());
      } else if ((e.ctrlKey || e.metaKey) && e.code === "KeyA") {
        e.preventDefault();
        setSel(new Set(batchRows.map((r) => r.key)));
      } else if ((e.ctrlKey || e.metaKey) && e.code === "KeyD") {
        e.preventDefault();
        setSel(new Set());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [batchMode, batchRows]);

  const batchQueue = () => {
    const st = useStore.getState();
    const items: QueueItem[] = [];
    for (const r of selectedBatch) {
      if (r.type === "local") items.push({ kind: "track", id: r.t.id });
      else {
        const q = st.entryToQueueItem(r.e);
        if (q) items.push(q);
      }
    }
    if (items.length) useStore.setState((s) => ({ queue: [...s.queue, ...items] }));
    toast(
      tr(
        `已把 ${items.length} 首加入队列`,
        `Added ${items.length} ${items.length === 1 ? "track" : "tracks"} to queue`,
      ),
      "success",
    );
    setSel(new Set());
    setBatchMode(false);
  };

  const batchDownload = async () => {
    const list = selectedBatch.filter(
      (r): r is Extract<BatchRowItem, { type: "online" }> => r.type === "online",
    );
    if (!list.length) {
      toast(tr("所选曲目都是本地文件，无需下载", "All selected tracks are local files"), "info");
      return;
    }
    setSel(new Set());
    setBatchMode(false);
    let failed = 0;
    for (const r of list) {
      const okFlag = await downloadOnline({
        kind: r.e.kind,
        id: r.e.onlineId ?? "",
        name: r.e.title,
        artist: r.e.artist,
        album: r.e.album,
        cover: r.e.cover,
        durationMs: Math.round(r.e.duration * 1000),
        mediaMid: r.e.mediaMid ?? "",
      });
      if (!okFlag) failed++;
    }
    if (failed > 0) {
      toast(
        tr(
          `批量下载完成，${failed}/${list.length} 首失败`,
          `Batch download finished: ${failed}/${list.length} failed`,
        ),
        "error",
      );
    }
  };

  const batchAddToPlaylist = async (pid: number) => {
    const localIds = selectedLocalTracks.map((r) => r.t.id);
    if (localIds.length) await addTracksToPlaylist(pid, localIds);
    const onlineRows = selectedBatch
      .filter((r): r is Extract<BatchRowItem, { type: "online" }> => r.type === "online")
      .map((r) => ({
        kind: r.e.kind,
        id: r.e.onlineId ?? "",
        name: r.e.title,
        artist: r.e.artist,
        album: r.e.album,
        cover: r.e.cover,
        durationMs: Math.round(r.e.duration * 1000),
        mediaMid: r.e.mediaMid ?? "",
        vip: r.e.vip ?? false,
      }));
    if (onlineRows.length) await addOnlineTracksToPlaylist(pid, onlineRows);
    setPickerOpen(false);
    setSel(new Set());
    setBatchMode(false);
  };

  const onDragReorder = (from: number, to: number) => {
    const rows = dragRows;
    if (from < 0 || from >= rows.length || to < 0 || to >= rows.length) return;
    const visible = [...rows];
    const [moved] = visible.splice(from, 1);
    visible.splice(to, 0, moved);
    if (!debouncedSearch && !effectiveFolderKey) {
      saveManualOrder(orderList, visible.map(keyOfRow));
      return;
    }
    const sortedAll = [...allRows].sort((a, b) => {
      const d = (rowKeys(a, mode, "manual") as number) - (rowKeys(b, mode, "manual") as number);
      if (d !== 0) return d;
      return a.type === b.type ? 0 : a.type === "local" ? -1 : 1;
    });
    const full = sortedAll.map(keyOfRow);
    const movedKey = keyOfRow(moved);
    const anchorKey = to < visible.length - 1 ? keyOfRow(visible[to + 1]) : null;
    const without = full.filter((k) => k !== movedKey);
    const anchorIdx = anchorKey ? without.indexOf(anchorKey) : -1;
    without.splice(anchorIdx >= 0 ? anchorIdx : without.length, 0, movedKey);
    saveManualOrder(orderList, without);
  };

  const onSort = (k: SortKey) => {
    if (k === sortKey) {
      if (k !== "manual") {
        const nextDir: 1 | -1 = dir === 1 ? -1 : 1;
        if (mode === "recent") setRecentSort({ key: k, dir: nextDir });
        else if (mode === "folder") setFolderSort({ key: k, dir: nextDir });
        else setListSort(mode, k, nextDir);
      }
      return;
    }
    if (k === "manual" && batchMode) {
      setBatchMode(false);
      setSel(new Set());
    }
    if (
      k === "manual" &&
      (mode === "library" || mode === "liked") &&
      manualOrderLoaded[orderList] &&
      Object.keys(manualMap).length === 0 &&
      allRows.length > 0
    ) {
      const baseline = [...allRows].sort(
        (a, b) => (sortKey === "manual" ? 1 : dir) * rowCmp(a, b),
      );
      saveManualOrder(orderList, baseline.map(keyOfRow));
    }
    const nextDir: 1 | -1 = k === "title" || k === "artist" || k === "album" ? 1 : -1;
    if (mode === "recent") setRecentSort({ key: k, dir: nextDir });
    else if (mode === "folder") setFolderSort({ key: k, dir: nextDir });
    else setListSort(mode, k, nextDir);
  };

  const playFolderNode = (node: LibraryFolderNode) => {
    const list = tracks.filter((t) => !t.missing && isTrackInFolder(t.path, node.key));
    if (!list.length) return;
    const m = sortKey === "manual" ? 1 : dir;
    const ordered = [...list].sort(
      (a, b) => m * rowCmp({ type: "local", t: a }, { type: "local", t: b }),
    );
    playTracks(ordered, 0);
  };

  const headerContent = (
    <LibraryHeader
      mode={mode}
      isLiquid={isLiquid}
      isSkeuo={isSkeuo}
      isSheep={isSheep}
      activePinnedFolder={activePinnedFolder}
      scan={scan}
      totalCount={totalCount}
      totalSecs={totalSecs}
      totalDesc={totalDesc}
      hasFolders={folders.length > 0}
      libraryTab={libraryTab}
      switchLibraryTab={switchLibraryTab}
      hasFolderRoots={folderTree.roots.length > 0}
      showFolderRail={showFolderRail}
      selectedFolder={selectedFolder}
      onClearSelectedFolder={() => setLibraryFolderKey(null)}
      onToggleFolderRail={() => setLibraryFolderRailOpen(!showFolderRail)}
      sortedTracksCount={sortedTracks.length}
      hasPlayable={sortedTracks.length > 0 || mergedEntries.length > 0}
      showGrid={showGrid}
      batchMode={batchMode}
      manualActive={manualActive}
      sortKey={sortKey}
      dir={dir}
      search={search}
      setSearch={setSearch}
      searchInputRef={searchInputRef}
      onPlayAll={playAll}
      onToggleBatch={() => {
        setBatchMode(!batchMode);
        setSel(new Set());
      }}
      onSort={onSort}
      onConvertFolderToPlaylist={(p, n) => void convertFolderToPlaylist(p, n)}
      onUnpinFolder={unpinFolderFromPlaylists}
      onToastError={(msg) => toast(msg, "error")}
    />
  );

  return (
    <>
      <ViewShell
        uiTheme={uiTheme}
        header={headerContent}
        headerClass="px-8 pt-6 pb-4 shrink-0"
        liquidHeaderClass="px-5 pt-4 pb-4 shrink-0"
        bottomPadding={isSkeuo ? "pb-[96px]" : isSheep ? "pb-[92px]" : "pb-[86px]"}
        sheepLibraryHeader
      >
        <div className="flex-1 min-h-0 flex">
          {showFolderRail && (
            <LibraryFolderRail
              roots={folderTree.roots}
              totalTracks={allLocalCount}
              selectedKey={selectedFolder?.key ?? null}
              onSelect={(k) => {
                setLibraryFolderKey(k);
                setSel(new Set());
              }}
              onPlayFolder={playFolderNode}
            />
          )}

          <div className="library-tracks flex-1 min-w-0 flex flex-col overflow-x-auto">
            {mode === "library" && selectedFolder && (
              <LibraryFolderBar
                selectedFolder={selectedFolder}
                filteredCount={filtered.length}
                selectedFolderPinned={selectedFolderPinned}
                isSkeuo={isSkeuo}
                isLiquid={isLiquid}
                onPin={pinFolderToPlaylists}
                onUnpin={unpinFolderFromPlaylists}
                onShowAll={() => setLibraryFolderKey(null)}
                onToastError={(msg) => toast(msg, "error")}
              />
            )}

            {!showGrid && (sortedTracks.length > 0 || mergedRows.length > 0) && (
              <div
                className={
                  isLiquid
                    ? "grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-10 px-5 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)] text-[11px] text-[var(--ink-3)] tracking-wider font-semibold select-none shrink-0"
                    : isSheep
                      ? "sheep-columns grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-10 px-6 border-b border-[var(--line)] bg-[var(--shade)] text-[11px] font-semibold text-[var(--ink-3)] tracking-wider select-none shrink-0"
                      : "grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-9 px-6 border-b border-[var(--line)] text-[11px] font-semibold text-[var(--ink-3)] tracking-wider select-none shrink-0"
                }
              >
                {isSheep ? (
                  // 保持 portal 宿主独立，换主题时避免序号文本提前清空按钮。
                  <span key="locate-slot" className="sheep-index-heading" ref={setLocateSlot} />
                ) : (
                  <span className="text-center">#</span>
                )}
                <span className="pl-1">{tr("歌曲", "TITLE")}</span>
                <span>{tr("专辑", "ALBUM")}</span>
                <span className="text-right">{tr("时长", "TIME")}</span>
                <span className="text-right pr-2">{tr("操作", "ACTIONS")}</span>
              </div>
            )}

            {!showGrid && batchMode && (
              <LibraryBatchBar
                mode={mode}
                selectedCount={selectedBatch.length}
                totalBatchCount={batchRows.length}
                selectedBatch={selectedBatch}
                selectedLocalTracks={selectedLocalTracks}
                onSelectAll={() => setSel(new Set(batchRows.map((r) => r.key)))}
                onOpenPicker={() => setPickerOpen(true)}
                onBatchQueue={batchQueue}
                onBatchDownload={batchDownload}
                onOpenBatchDelete={() => setBatchDeleteOpen(true)}
                onClearSel={() => setSel(new Set())}
                onExitBatch={() => {
                  setSel(new Set());
                  setBatchMode(false);
                }}
              />
            )}

            {showGrid ? (
              <LibraryGridView
                mode={libraryTab === "artists" ? "artists" : "albums"}
                tracks={filtered}
                sortKey={sortKey}
                dir={dir}
              />
            ) : (
              <TrackList
                locateSlot={isSheep ? locateSlot : null}
                tracks={sortedTracks}
                inCard
                onlineEntries={onlineEntries}
                mergedRows={mergedRows.length ? mergedRows : undefined}
                dragSortable={manualActive && !batchMode}
                onDragReorder={manualActive ? onDragReorder : undefined}
                selection={{ active: batchMode, keys: sel, onToggle: toggleSelKey }}
                onMetaClick={openDetailPage}
                onPlayMerged={
                  mergedEntries.length ? (idx) => playEntries(mergedEntries, idx) : undefined
                }
                onDeleteTrack={
                  mode === "library" || mode === "folder" ? (t) => setDeleteTarget(t) : undefined
                }
                emptyHint={
                  mode === "library"
                    ? selectedFolder
                      ? tr("该目录下没有匹配的歌曲", "No matching tracks in this folder")
                      : tr("资料库还是空的", "Your library is empty")
                    : mode === "folder"
                      ? tr(
                          "该目录下暂无歌曲（可能尚未扫描或文件已移走）",
                          "No tracks found in this folder (check library folders or rescan)",
                        )
                      : mode === "liked"
                        ? tr("还没有喜欢的音乐", "No liked songs yet")
                        : tr("还没有播放记录", "No playback history yet")
                }
                emptyAction={
                  mode === "library"
                    ? selectedFolder
                      ? {
                          label: tr("查看全部歌曲", "Show All Tracks"),
                          onClick: () => setLibraryFolderKey(null),
                        }
                      : {
                          label: tr("添加音乐文件夹", "Add Music Folder"),
                          onClick: addFolderByDialog,
                        }
                    : mode === "folder" && activePinnedFolder
                      ? {
                          label: tr("打开所在目录", "Open Folder"),
                          onClick: () =>
                            api
                              .openFolder(activePinnedFolder.path)
                              .catch((e) => toast(String(e), "error")),
                        }
                      : mode === "liked"
                        ? {
                            label: tr("去资料库逛逛", "Browse Library"),
                            onClick: () => useStore.getState().setView("library"),
                          }
                        : undefined
                }
              />
            )}
          </div>
        </div>
      </ViewShell>

      <PlaylistPickerModal
        rows={pickerOpen ? selectedBatch : null}
        onClose={() => setPickerOpen(false)}
        onSelectPlaylist={batchAddToPlaylist}
      />

      <LibraryDeleteModals
        deleteTarget={deleteTarget}
        batchDeleteOpen={batchDeleteOpen}
        selectedLocalCount={selectedLocalTracks.length}
        onCloseSingle={() => setDeleteTarget(null)}
        onConfirmSingle={async () => {
          if (deleteTarget) {
            await deleteTrack(deleteTarget.id);
            setDeleteTarget(null);
          }
        }}
        onCloseBatch={() => setBatchDeleteOpen(false)}
        onConfirmBatch={async () => {
          const ids = selectedLocalTracks.map((r) => r.t.id);
          if (ids.length) {
            await deleteTracks(ids);
            setSel(new Set());
            setBatchMode(false);
          }
          setBatchDeleteOpen(false);
        }}
      />
    </>
  );
}
