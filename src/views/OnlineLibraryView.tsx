import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { PlaylistDownloadConfirmModal } from "../components/Dialogs";
import LocateCurrentPill from "../components/LocateCurrentPill";
import { PlaylistPickerModal } from "../components/PlaylistPickerModal";
import ViewShell from "../components/ViewShell";
import { useLocatePill } from "../hooks/useLocatePill";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import type {
  OnlineNavSnapshot,
  OnlineSearchCategory,
  OnlineSuggestItem,
  QueueItem,
} from "../types";
import {
  loadSearchHistory,
  saveSearchHistory,
  searchHistoryKeyOf,
  type OnlineRow,
  type Source,
} from "../utils/online";
import { ImportPlaylistModal } from "./online/ImportPlaylistModal";
import { kugouToRow, neteaseToRow, qqToRow } from "./online/mappers";
import {
  OnlineBatchBar,
  OnlineCategoryTabs,
  OnlineRecBanner,
} from "./online/OnlineRecBanner";
import { OnlineResultsBody } from "./online/OnlineResultsBody";
import { OnlineSearchHeader } from "./online/OnlineSearchHeader";
import { QrLoginModal } from "./online/QrLoginModal";
import { RowMenu } from "./online/RowMenu";
import type { LyricResultRow } from "./online/SearchCategoryResults";
import type { SearchSuggestHandle } from "./online/SearchSuggestDropdown";
import { cacheRecSongs } from "./online/mappers";
import { useOnlineBrowse, fetchChart } from "./online/useOnlineBrowse";

export default function OnlineLibraryView({ source }: { source: Source }) {
  const { tr } = useI18n();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const suggestHandleRef = useRef<SearchSuggestHandle>(null);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [composing, setComposing] = useState(false);

  useEffect(() => {
    const onFocusSearch = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("rm:focus-search", onFocusSearch);
    return () => window.removeEventListener("rm:focus-search", onFocusSearch);
  }, []);

  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const qqPage = useStore((s) => s.qqPage);
  const kugouPage = useStore((s) => s.kugouPage);
  const neteaseResults = useStore((s) => s.neteaseResults);
  const neteaseSearching = useStore((s) => s.neteaseSearching);
  const neteaseSearched = useStore((s) => s.neteaseSearched);
  const neteaseTotal = useStore((s) => s.neteaseTotal);
  const qqResults = useStore((s) => s.qqResults);
  const qqSearching = useStore((s) => s.qqSearching);
  const qqSearched = useStore((s) => s.qqSearched);
  const kugouResults = useStore((s) => s.kugouResults);
  const kugouSearching = useStore((s) => s.kugouSearching);
  const kugouSearched = useStore((s) => s.kugouSearched);
  const current = useStore((s) => s.current);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const downloadPlaylistBatch = useStore((s) => s.downloadPlaylistBatch);
  const batchDownloadState = useStore((s) => s.batchDownload);
  const playNetease = useStore((s) => s.playNetease);
  const playQq = useStore((s) => s.playQq);
  const playKugou = useStore((s) => s.playKugou);
  const playNext = useStore((s) => s.playNext);
  const addToQueue = useStore((s) => s.addToQueue);
  const addManyToQueue = useStore((s) => s.addManyToQueue);
  const qqHasMore = useStore((s) => s.qqHasMore);
  const kugouHasMore = useStore((s) => s.kugouHasMore);
  const neteaseSearch = useStore((s) => s.neteaseSearch);
  const kugouSearch = useStore((s) => s.kugouSearch);
  const qqSearch = useStore((s) => s.qqSearch);
  const typed = useStore((s) => s.onlineTypedSearch[source]);
  const setOnlineSearchCategory = useStore((s) => s.setOnlineSearchCategory);
  const restoreOnlineTypedSearch = useStore((s) => s.restoreOnlineTypedSearch);
  const searchOnlineTyped = useStore((s) => s.searchOnlineTyped);
  const resetOnlineView = useStore((s) => s.resetOnlineView);
  const storeLastKw = useStore((s) => s.lastKw[source]);
  const category = typed.category;
  const neteaseLoggedIn = useStore((s) => s.neteaseLoggedIn);
  const neteaseNickname = useStore((s) => s.neteaseNickname);
  const qqLoggedIn = useStore((s) => s.qqLoggedIn);
  const qqNickname = useStore((s) => s.qqNickname);
  const kugouLoggedIn = useStore((s) => s.kugouLoggedIn);
  const kugouNickname = useStore((s) => s.kugouNickname);
  const neteaseLogout = useStore((s) => s.neteaseLogout);
  const qqLogout = useStore((s) => s.qqLogout);
  const kugouLogout = useStore((s) => s.kugouLogout);
  const toast = useStore((s) => s.toast);

  const [kw, setKw] = useState(useStore.getState().lastKw[source] ?? "");
  const [menu, setMenu] = useState<{ x: number; y: number; row: OnlineRow } | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [pickerRows, setPickerRows] = useState<OnlineRow[] | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [recDlConfirmOpen, setRecDlConfirmOpen] = useState(false);
  const [searchHistory, setSearchHistory] = useState<string[]>(() => loadSearchHistory(source));
  const navStack = useStore((s) => s.onlineNav[source]);
  const [qrSource, setQrSource] = useState<Source | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importList, setImportList] = useState<
    { id: number | string; name: string; trackCount: number }[] | null
  >(null);

  const songSearching =
    source === "netease" ? neteaseSearching : source === "qq" ? qqSearching : kugouSearching;
  const songSearched =
    source === "netease" ? neteaseSearched : source === "qq" ? qqSearched : kugouSearched;
  const searching = category === "song" ? songSearching : typed.searching;
  const searched = category === "song" ? songSearched : typed.searched;
  const loggedIn =
    source === "netease" ? neteaseLoggedIn : source === "qq" ? qqLoggedIn : kugouLoggedIn;
  const nickname =
    source === "netease" ? neteaseNickname : source === "qq" ? qqNickname : kugouNickname;
  const sourceName =
    source === "netease"
      ? tr("网易云", "NetEase")
      : source === "qq"
        ? tr("QQ 音乐", "QQ Music")
        : tr("酷狗", "Kugou");

  useEffect(() => {
    setKw(useStore.getState().lastKw[source] ?? "");
    setSearchHistory(loadSearchHistory(source));
  }, [source]);

  useEffect(() => {
    setKw(storeLastKw ?? "");
  }, [storeLastKw]);

  const snapshotNav = (): OnlineNavSnapshot => ({
    rec: useStore.getState().onlineRec[source],
    kw,
    category,
    typedState: typed,
    neteaseResults,
    neteaseTotal,
    neteaseReqCount: useStore.getState().neteaseReqCount,
    qqHasMore, kugouHasMore,
    neteaseSearched,
    qqResults,
    qqSearched,
    qqPage,
    kugouResults,
    kugouSearched,
    kugouPage,
  });
  const pushNav = () => useStore.getState().pushOnlineNav(source, snapshotNav());

  const {
    rec,
    setRec,
    recLoading,
    toplists,
    cancelPendingRec,
    loadRandom,
    loadToplist,
    loadNeteaseFeed,
    saveRecPlaylist,
    openSearchedArtist,
    openSearchedAlbum,
    openSearchedPlaylist,
  } = useOnlineBrowse({ source, sourceName, neteaseLoggedIn, pushNav });

  const rows: OnlineRow[] = useMemo(() => {
    if (rec?.netease) return rec.netease.map(neteaseToRow);
    if (rec?.qq) return rec.qq.map(qqToRow);
    if (rec?.kugou) return rec.kugou.map(kugouToRow);
    if (source === "netease") return neteaseResults.map(neteaseToRow);
    if (source === "kugou") return kugouResults.map(kugouToRow);
    return qqResults.map(qqToRow);
  }, [rec, source, neteaseResults, qqResults, kugouResults]);

  const lyricItems: LyricResultRow[] = useMemo(() => {
    if (source === "netease") {
      return typed.neteaseLyrics.map(({ song, lyricSnippet }) => ({
        row: neteaseToRow(song),
        snippet: lyricSnippet,
      }));
    }
    if (source === "qq") {
      return typed.qqLyrics.map(({ song, lyricSnippet }) => ({
        row: qqToRow(song),
        snippet: lyricSnippet,
      }));
    }
    return typed.kugouLyrics.map(({ song, lyricSnippet }) => ({
      row: kugouToRow(song),
      snippet: lyricSnippet,
    }));
  }, [source, typed.neteaseLyrics, typed.qqLyrics, typed.kugouLyrics]);

  const rememberSearch = (text: string) => {
    const kwTrim = text.trim();
    if (!kwTrim) return;
    setSearchHistory((prev) => {
      const next = [kwTrim, ...prev.filter((x) => x !== kwTrim)].slice(0, 12);
      saveSearchHistory(source, next, 12);
      return next;
    });
  };
  const removeSearchHistory = (text: string) => {
    setSearchHistory((prev) => {
      const next = prev.filter((x) => x !== text);
      saveSearchHistory(source, next, 12);
      return next;
    });
  };
  const clearSearchHistory = () => {
    setSearchHistory([]);
    try {
      localStorage.removeItem(searchHistoryKeyOf(source));
    } catch {
      /* ignore */
    }
  };

  const handleResetHome = () => {
    cancelPendingRec();
    setSel(new Set());
    setBatchMode(false);
    setKw("");
    setSuggestOpen(false);
    resetOnlineView(source);
  };

  const goBack = () => {
    const prev = useStore.getState().popOnlineNav(source);
    if (!prev) return;
    cancelPendingRec();
    setRec(prev.rec);
    setKw(prev.kw);
    useStore.setState(s => ({ lastKw: { ...s.lastKw, [source]: prev.kw } }));
    setSel(new Set());
    if (prev.typedState) restoreOnlineTypedSearch(source, prev.typedState);
    else if (prev.category) setOnlineSearchCategory(source, prev.category);
    if (source === "netease") {
      useStore.setState({
        neteaseReqCount: prev.neteaseReqCount,
        neteaseSearching: false,
        neteaseResults: prev.neteaseResults,
        neteaseTotal: prev.neteaseTotal,
        neteaseSearched: prev.neteaseSearched,
      });
    } else if (source === "qq") {
      useStore.setState({
        qqHasMore: prev.qqHasMore,
        qqSearching: false,
        qqResults: prev.qqResults,
        qqSearched: prev.qqSearched,
        qqPage: prev.qqPage,
      });
    } else {
      useStore.setState({
        kugouHasMore: prev.kugouHasMore,
        kugouSearching: false,
        kugouResults: prev.kugouResults,
        kugouSearched: prev.kugouSearched,
        kugouPage: prev.kugouPage,
      });
    }
  };

  const submit = (query?: string, targetCategory?: OnlineSearchCategory) => {
    const q = (typeof query === "string" ? query : kw).trim();
    if (!q) return;
    setSuggestOpen(false);
    const cat = targetCategory ?? category;
    cancelPendingRec();
    pushNav();
    setRec(null);
    setSel(new Set());
    if (cat !== "song") setBatchMode(false);
    rememberSearch(q);
    useStore.getState().setLastKw(source, q);
    void searchOnlineTyped(source, q, cat, false);
  };

  const handleSelectSuggestItem = (item: OnlineSuggestItem) => {
    setSuggestOpen(false);
    if (item.kind === "artist" && item.id) {
      setKw(item.text);
      rememberSearch(item.text);
      void openSearchedArtist({
        source,
        id: item.id,
        name: item.text,
        alias: "",
        cover: item.cover ?? "",
        songCount: 0,
        albumCount: 0,
      });
      return;
    }
    if (item.kind === "album" && item.id) {
      setKw(item.text);
      rememberSearch(item.text);
      void openSearchedAlbum({
        source,
        id: item.id,
        name: item.text,
        artist: item.subtitle ?? "",
        cover: item.cover ?? "",
        songCount: 0,
        publishTime: "",
      });
      return;
    }
    if (item.kind === "playlist" && item.id) {
      setKw(item.text);
      rememberSearch(item.text);
      void openSearchedPlaylist({
        source,
        id: item.id,
        name: item.text,
        creator: item.subtitle ?? "",
        cover: item.cover ?? "",
        trackCount: 0,
        playCount: 0,
        description: "",
      });
      return;
    }
    const q =
      item.kind === "song" && item.subtitle ? `${item.text} ${item.subtitle}` : item.text;
    setKw(q);
    submit(q, item.kind === "song" ? "song" : category);
  };

  const handleSelectCategory = (nextCat: OnlineSearchCategory) => {
    if (nextCat === category && !rec) return;
    setOnlineSearchCategory(source, nextCat);
    if (nextCat !== "song") {
      setBatchMode(false);
      setSel(new Set());
    }
    const q = (kw || useStore.getState().lastKw[source] || "").trim();
    if (!q) {
      if (rec) {
        cancelPendingRec();
        setRec(null);
      }
      return;
    }
    const st = useStore.getState();
    const bucket = st.onlineTypedSearch[source];
    const hasFreshForCat =
      nextCat === "song"
        ? songSearched && st.lastKw[source] === q && rows.length > 0 && !rec
        : !rec &&
          bucket.searched &&
          bucket.keyword === q &&
          ((nextCat === "lyric" &&
            (source === "netease"
              ? bucket.neteaseLyrics.length > 0
              : source === "qq"
                ? bucket.qqLyrics.length > 0
                : bucket.kugouLyrics.length > 0)) ||
            (nextCat === "artist" && bucket.artists.length > 0) ||
            (nextCat === "album" && bucket.albums.length > 0) ||
            (nextCat === "playlist" && bucket.playlists.length > 0));
    if (rec) {
      cancelPendingRec();
      pushNav();
      setRec(null);
    }
    if (!hasFreshForCat) {
      useStore.getState().setLastKw(source, q);
      void searchOnlineTyped(source, q, nextCat, false);
    }
  };

  const playLyricIndex = (idx: number) => {
    if (source === "netease") playNetease(typed.neteaseLyrics.map((x) => x.song), idx);
    else if (source === "qq") playQq(typed.qqLyrics.map((x) => x.song), idx);
    else playKugou(typed.kugouLyrics.map((x) => x.song), idx);
  };

  const ROW_H = 60;
  const win = useVirtualWindow(rows.length, ROW_H);

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const registerQueueExtender = () => {
    const tail = rowsRef.current[rowsRef.current.length - 1];
    if (!tail) return;
    let expectedTail = String(tail.id);
    const tailKind = tail.kind;
    const kwAtPlay = useStore.getState().lastKw[source] || kw;
    const srcAtPlay = source;
    let curRec = rec;
    useStore.getState().setQueueExtender(async () => {
      const st = useStore.getState();
      const last = st.queue[st.queue.length - 1];
      if (!last || last.kind !== tailKind || String(last.id) !== expectedTail) return null;
      if (curRec) {
        if (curRec.origin !== "top" || !curRec.recHasMore || curRec.topId == null) return null;
        const { next, fresh } = await fetchChart(srcAtPlay,
          { id: curRec.topId, name: curRec.title, cover: curRec.cover },
          (curRec.recPage ?? 1) + 1, curRec.subtitle ?? "", curRec);
        if (!fresh.length || st.queueExtender !== useStore.getState().queueExtender) return null;
        cacheRecSongs(next);
        if (useStore.getState().onlineRec[srcAtPlay] === curRec) st.setOnlineRec(srcAtPlay, next);
        curRec = next;
        expectedTail = String(fresh[fresh.length - 1].id);
        return fresh;
      }
      if (st.lastKw[srcAtPlay] !== kwAtPlay) return null;
      if (srcAtPlay === "netease") {
        if (st.neteaseReqCount >= st.neteaseTotal) return null;
        const before = st.neteaseResults.length;
        await neteaseSearch(kwAtPlay, true);
        if (useStore.getState().lastKw[srcAtPlay] !== kwAtPlay) return null;
        const fresh = useStore.getState().neteaseResults.slice(before);
        if (!fresh.length) return null;
        expectedTail = String(fresh[fresh.length - 1].id);
        return fresh.map((t) => ({ kind: "netease", id: t.id }) as QueueItem);
      }
      if (srcAtPlay === "qq") {
        if (!st.qqHasMore) return null;
        const before = st.qqResults.length;
        await qqSearch(kwAtPlay, true);
        if (useStore.getState().lastKw[srcAtPlay] !== kwAtPlay) return null;
        const fresh = useStore.getState().qqResults.slice(before);
        if (!fresh.length) return null;
        expectedTail = String(fresh[fresh.length - 1].id);
        return fresh.map((t) => ({ kind: "qq", id: t.id }) as QueueItem);
      }
      if (!st.kugouHasMore) return null;
      const before = st.kugouResults.length;
      await kugouSearch(kwAtPlay, true);
      if (useStore.getState().lastKw[srcAtPlay] !== kwAtPlay) return null;
      const fresh = useStore.getState().kugouResults.slice(before);
      if (!fresh.length) return null;
      expectedTail = String(fresh[fresh.length - 1].id);
      return fresh.map((t) => ({ kind: "kugou", id: t.id }) as QueueItem);
    });
  };

  const currentIdx = useMemo(
    () =>
      rows.findIndex(
        (t) =>
          current?.kind === t.kind &&
          (t.kind === "netease"
            ? current.nid === t.id
            : t.kind === "kugou"
              ? current.kgid === t.id
              : current.qid === t.id),
      ),
    [rows, current],
  );

  const recKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = win.containerRef.current;
    if (!el || !rec) {
      recKeyRef.current = null;
      return;
    }
    const key = `${rec.origin}|${rec.topId ?? rec.playlistId ?? rec.title}`;
    if (key === recKeyRef.current) return;
    recKeyRef.current = key;
    if (currentIdx >= 0) win.scrollToIndex(currentIdx);
    else el.scrollTop = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec]);

  const pill = useLocatePill({
    containerRef: win.containerRef,
    rowHeight: ROW_H,
    currentIndex: currentIdx,
  });

  const playRow = (i: number) => {
    if (rec) {
      if (rec.netease) playNetease(rec.netease, i);
      else if (rec.qq) playQq(rec.qq, i);
      else if (rec.kugou) playKugou(rec.kugou, i);
      registerQueueExtender();
      return;
    }
    if (source === "netease") playNetease(neteaseResults, i);
    else if (source === "kugou") playKugou(kugouResults, i);
    else playQq(qqResults, i);
    registerQueueExtender();
  };

  const menuAction = (row: OnlineRow, action: "play" | "next" | "queue") => {
    if (action === "play") {
      if (!rec && category === "lyric") {
        const idx = Math.max(
          0,
          lyricItems.findIndex((it) => it.row.kind === row.kind && it.row.id === row.id),
        );
        playLyricIndex(idx);
        return;
      }
      const idx = Math.max(0, rows.findIndex((t) => t.kind === row.kind && t.id === row.id));
      playRow(idx);
      return;
    }
    const q =
      row.kind === "netease"
        ? { kind: "netease" as const, id: row.id as number }
        : { kind: row.kind as "qq" | "kugou", id: row.id as string };
    if (action === "next") playNext(q);
    else addToQueue(q);
  };

  const selKeyOf = (row: OnlineRow) => `${row.kind}-${row.id}`;
  const toggleSel = (row: OnlineRow) =>
    setSel((prev) => {
      const next = new Set(prev);
      const k = selKeyOf(row);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  const selectedRows = rows.filter((r) => sel.has(selKeyOf(r)));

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
        setSel(new Set(rows.map(selKeyOf)));
      } else if ((e.ctrlKey || e.metaKey) && e.code === "KeyD") {
        e.preventDefault();
        setSel(new Set());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [batchMode, rows]);

  const batchQueue = () => {
    const items: QueueItem[] = selectedRows.map((row) =>
      row.kind === "netease"
        ? { kind: "netease" as const, id: row.id as number }
        : { kind: row.kind as "qq" | "kugou", id: row.id as string },
    );
    addManyToQueue(items);
    setSel(new Set());
    setBatchMode(false);
  };

  const batchDownload = async () => {
    const list = [...selectedRows];
    setSel(new Set());
    setBatchMode(false);
    for (const row of list) {
      try {
        await downloadOnline(row);
      } catch (e) {
        toast(
          tr(`下载「${row.name}」失败：${String(e)}`, `Failed to download "${row.name}": ${String(e)}`),
          "error",
        );
      }
    }
  };

  const openImportModal = async () => {
    setImportList(null);
    setImportOpen(true);
    try {
      const list =
        source === "netease"
          ? await api.neteaseUserPlaylists()
          : source === "qq"
            ? await api.qqUserPlaylists()
            : await api.kugouUserPlaylists();
      setImportList(list);
    } catch (e) {
      setImportOpen(false);
      toast(String(e), "error");
    }
  };

  const activeResultCount = rec
    ? rows.length
    : category === "song"
      ? rows.length
      : category === "lyric"
        ? lyricItems.length
        : category === "artist"
          ? typed.artists.length
          : category === "album"
            ? typed.albums.length
            : typed.playlists.length;

  const isSongTableMode = !!rec || category === "song";

  const hasMore =
    !rec &&
    (category === "song"
      ? source === "netease"
        ? rows.length < neteaseTotal
        : source === "kugou"
          ? kugouHasMore
          : qqHasMore
      : typed.hasMore);

  const categoryPlaceholder = (() => {
    const catName =
      category === "song"
        ? tr("歌曲", "songs")
        : category === "artist"
          ? tr("歌手", "artists")
          : category === "lyric"
            ? tr("歌词", "lyrics")
            : category === "album"
              ? tr("专辑", "albums")
              : tr("歌单", "playlists");
    return tr(`搜索${sourceName}${catName}…`, `Search ${sourceName} ${catName}…`);
  })();

  const handleOpenRowDetail = (kind: "artist" | "album", name: string) => {
    const q = name.trim();
    if (!q) return;
    setKw(q);
    submit(q, kind);
  };

  const headerContent = (
    <OnlineSearchHeader
      source={source}
      sourceName={sourceName}
      isLiquid={isLiquid}
      activeResultCount={activeResultCount}
      navStackLength={navStack.length}
      searched={searched}
      rec={rec}
      kw={kw}
      setKw={setKw}
      searching={searching}
      suggestOpen={suggestOpen}
      setSuggestOpen={setSuggestOpen}
      composing={composing}
      setComposing={setComposing}
      searchInputRef={searchInputRef}
      searchBoxRef={searchBoxRef}
      suggestHandleRef={suggestHandleRef}
      searchHistory={searchHistory}
      categoryPlaceholder={categoryPlaceholder}
      isSongTableMode={isSongTableMode}
      batchMode={batchMode}
      loggedIn={loggedIn}
      nickname={nickname}
      onGoBack={goBack}
      onResetHome={handleResetHome}
      onSubmit={submit}
      onSelectSuggestItem={handleSelectSuggestItem}
      onRemoveHistory={removeSearchHistory}
      onClearHistory={clearSearchHistory}
      onToggleBatch={() => {
        setBatchMode(!batchMode);
        setSel(new Set());
      }}
      onOpenImport={openImportModal}
      onLogout={() =>
        source === "netease" ? neteaseLogout() : source === "qq" ? qqLogout() : kugouLogout()
      }
      onOpenQr={() => setQrSource(source)}
    />
  );

  return (
    <>
      <ViewShell
        uiTheme={uiTheme}
        header={headerContent}
        headerClass="px-8 pt-7 pb-4"
        liquidHeaderClass="px-5 pt-4 pb-4 shrink-0"
        bottomPadding={isSkeuo ? "pb-[96px]" : "pb-[86px]"}
      >
        {!rec && (
          <OnlineCategoryTabs
            category={category}
            sourceName={sourceName}
            isLiquid={isLiquid}
            onSelectCategory={handleSelectCategory}
          />
        )}

        {rec && (
          <OnlineRecBanner
            rec={rec}
            sourceName={sourceName}
            rowCount={rows.length}
            recLoading={recLoading}
            batchDownloadBusy={batchDownloadState != null}
            onRefresh={() =>
              rec.origin === "daily"
                ? loadNeteaseFeed("daily", api.neteaseDailyRecommend)
                : rec.origin === "fm"
                  ? loadNeteaseFeed("fm", api.neteasePersonalFm)
                  : loadRandom()
            }
            onPlayAll={() => playRow(0)}
            onSavePlaylist={saveRecPlaylist}
            onOpenDownloadConfirm={() => setRecDlConfirmOpen(true)}
            onClose={() => {
              if (
                (rec.origin === "artist" ||
                  rec.origin === "album" ||
                  rec.origin === "playlist") &&
                navStack.length > 0
              ) {
                goBack();
                return;
              }
              setRec(null);
              setSel(new Set());
            }}
          />
        )}

        {batchMode && (
          <OnlineBatchBar
            selectedCount={sel.size}
            rowCount={rows.length}
            onSelectAll={() => setSel(new Set(rows.map(selKeyOf)))}
            onAddToPlaylist={() => {
              if (selectedRows.length) setPickerRows(selectedRows);
            }}
            onAddToQueue={batchQueue}
            onDownload={batchDownload}
            onClear={() => setSel(new Set())}
          />
        )}

        <OnlineResultsBody
          source={source}
          sourceName={sourceName}
          isLiquid={isLiquid}
          isSongTableMode={isSongTableMode}
          category={category}
          rec={rec}
          rows={rows}
          lyricItems={lyricItems}
          typed={typed}
          kw={kw}
          searching={searching}
          searched={searched}
          recLoading={recLoading}
          activeResultCount={activeResultCount}
          hasMore={hasMore}
          batchMode={batchMode}
          sel={sel}
          neteaseLoggedIn={neteaseLoggedIn}
          toplists={toplists}
          searchHistory={searchHistory}
          win={win}
          onToggleSel={toggleSel}
          onPlayRow={playRow}
          onPlayLyricIndex={playLyricIndex}
          onNext={(row) => menuAction(row, "next")}
          onLike={(t) => toggleLikeOnline(t)}
          onOpenMenu={(x, y, row) => setMenu({ x, y, row })}
          onOpenDetail={handleOpenRowDetail}
          onLoadRandom={loadRandom}
          onLoadNeteaseFeed={loadNeteaseFeed}
          onLoadToplist={loadToplist}
          onPickHistory={(h) => {
            setKw(h);
            submit(h);
          }}
          onOpenArtist={(artist, page) => void openSearchedArtist(artist, page)}
          onOpenAlbum={(album, page) => void openSearchedAlbum(album, page)}
          onOpenPlaylist={(pl) => void openSearchedPlaylist(pl)}
          onLoadMoreSearch={() => {
            const q = useStore.getState().lastKw[source] || kw;
            void searchOnlineTyped(source, q, category, true);
          }}
        />
        <LocateCurrentPill
          show={isSongTableMode && pill.show}
          atTop={pill.atTop}
          atBottom={pill.atBottom}
          onTop={pill.toTop}
          onClick={pill.locate}
          onBottom={pill.toBottom}
          className="absolute inset-x-0 bottom-3"
        />
      </ViewShell>

      {menu && (
        <RowMenu
          menu={menu}
          onClose={() => setMenu(null)}
          menuAction={menuAction}
          onAddToPlaylist={(row) => setPickerRows([row])}
        />
      )}

      <PlaylistPickerModal rows={pickerRows} onClose={() => setPickerRows(null)} />

      <ImportPlaylistModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        list={importList}
        source={source}
        sourceName={sourceName}
      />

      <QrLoginModal source={qrSource} onClose={() => setQrSource(null)} />

      <PlaylistDownloadConfirmModal
        open={recDlConfirmOpen && rec != null}
        playlistName={rec?.title ?? ""}
        onlineCount={rows.length}
        onClose={() => setRecDlConfirmOpen(false)}
        onConfirm={() => {
          if (!rec || !rows.length) return;
          void downloadPlaylistBatch(rec.title, rows);
        }}
      />
    </>
  );
}
