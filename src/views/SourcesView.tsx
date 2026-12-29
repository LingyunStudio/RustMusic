import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { api } from "../api";
import LocateCurrentPill from "../components/LocateCurrentPill";
import { PlaylistPickerModal } from "../components/PlaylistPickerModal";
import { useLocatePillEl } from "../hooks/useLocatePillEl";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import { capOnlineCache, pinnedIdsOf } from "../store/onlineCache";
import type {
  BiliCollection,
  BiliFollow,
  BiliSearchOrder,
  BiliSpaceItem,
  QueueItem,
  SourcesResult,
} from "../types";
import { loadSearchHistory, saveSearchHistory } from "../utils";
import { BiliContextMenu, type BiliMenuState } from "./sources/BiliContextMenu";
import { BiliQrModal } from "./sources/BiliQrModal";
import { BiliResultHeader } from "./sources/BiliResultHeader";
import { BiliSpaceCard } from "./sources/BiliSpaceCard";
import { BiliBatchBar, SourcesEmptyState, SourcesHeader } from "./sources/BiliToolbar";
import { DownloadsPanel } from "./sources/DownloadsPanel";
import NavidromePanel from "./sources/NavidromePanel";

function looksLikeBiliSpace(input: string): boolean {
  return /space\.bilibili\.com\/\d+/i.test(input) || /^\d+$/.test(input);
}

function looksLikeBiliVideo(input: string): boolean {
  return (
    /(?:bilibili\.com\/video\/|b23\.tv\/|acg\.tv\/)/i.test(input) ||
    /^BV[0-9A-Za-z]{10,}$/i.test(input) ||
    /^av\d+$/i.test(input)
  );
}

export default function SourcesView() {
  const { tr } = useI18n();
  const playSourceId = useStore((s) => s.playSourceId);
  const playBilibiliList = useStore((s) => s.playBilibiliList);
  const playNext = useStore((s) => s.playNext);
  const addToQueue = useStore((s) => s.addToQueue);
  const entryToQueueItem = useStore((s) => s.entryToQueueItem);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const savedOnline = useStore((s) => s.savedOnline);
  const current = useStore((s) => s.current);
  const biliLoggedIn = useStore((s) => s.biliLoggedIn);
  const biliNickname = useStore((s) => s.biliNickname);
  const biliLogout = useStore((s) => s.biliLogout);
  const result = useStore((s) => s.sourcesResult);
  const setResult = useStore((s) => s.setSourcesResult);
  const tab = useStore((s) => s.sourcesTab);
  const setTab = useStore((s) => s.setSourcesTab);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const isSheep = uiTheme === "sheep";
  const biliFollows = useStore((s) => s.biliFollows);
  const biliToggleFollow = useStore((s) => s.biliToggleFollow);
  const biliReorderFollows = useStore((s) => s.biliReorderFollows);

  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [bili, setBili] = useState("");
  const [biliBusy, setBiliBusy] = useState(false);
  const [biliHistory, setBiliHistory] = useState<string[]>(() => loadSearchHistory("bilibili"));
  const [favLoading, setFavLoading] = useState(false);
  const [selMode, setSelMode] = useState(false);
  const [selKeys, setSelKeys] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<BiliMenuState | null>(null);
  const [pickerRows, setPickerRows] = useState<BiliSpaceItem[] | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const closeQr = useCallback(() => setQrOpen(false), []);

  // UP 空间请求代次：切排序/进合集/换空间会使在途旧响应作废
  const spaceGenRef = useRef(0);

  const canAdd = useMemo(() => /^https?:\/\//.test(url.trim()), [url]);
  const biliInputMode = useMemo<"search" | "parse">(() => {
    const s = bili.trim();
    if (!s) return "search";
    return looksLikeBiliSpace(s) || looksLikeBiliVideo(s) ? "parse" : "search";
  }, [bili]);

  const pushBiliHistory = (kw: string) => {
    const t = kw.trim();
    if (!t) return;
    setBiliHistory((prev) => {
      const next = [t, ...prev.filter((x) => x !== t)].slice(0, 10);
      saveSearchHistory("bilibili", next, 10);
      return next;
    });
  };
  const removeBiliHistory = (kw: string) => {
    setBiliHistory((prev) => {
      const next = prev.filter((x) => x !== kw);
      saveSearchHistory("bilibili", next, 10);
      return next;
    });
  };
  const clearBiliHistory = () => {
    setBiliHistory([]);
    saveSearchHistory("bilibili", [], 10);
  };

  const rowKey = (r: BiliSpaceItem) => `bilibili-${r.rid}`;
  const rowActive = (r: BiliSpaceItem) =>
    current?.kind === "bilibili" && current.qid != null && current.qid === r.rid;

  const listRef = useRef<HTMLDivElement | null>(null);
  const biliInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onFocusSearch = () => {
      biliInputRef.current?.focus();
      biliInputRef.current?.select();
    };
    window.addEventListener("rm:focus-search", onFocusSearch);
    return () => window.removeEventListener("rm:focus-search", onFocusSearch);
  }, []);
  const pill = useLocatePillEl({
    containerRef: listRef,
    activeSelector: current?.kind === "bilibili" ? '[data-now-playing="1"]' : null,
  });
  const registerQueueExtender = (expectedTail: string) => {
    const origin = useStore.getState().sourcesResult;
    if (!origin || (origin.type !== "search" && origin.type !== "space")) return;
    const collection = origin.type === "space" ? origin.activeCollection : null;
    const list = collection ?? origin;
    let page = list.pn;
    let more = list.hasMore;
    let tail = expectedTail;
    const seen = new Set(list.rows.map(r => r.rid));
    useStore.getState().setQueueExtender(async () => {
      const st = useStore.getState();
      const last = st.queue[st.queue.length - 1];
      if (!more || last?.kind !== "bilibili" || String(last.id) !== tail) return null;
      const result = origin.type === "search"
        ? await api.biliSearch(origin.keyword, origin.order, page + 1)
        : collection
          ? await st.biliSpaceCollectionMore(origin.mid, collection.id, collection.kind, page + 1)
          : await st.biliSpaceMore(origin.mid, origin.order, page + 1);
      page++;
      more = result.hasMore;
      if (st.queueExtender !== useStore.getState().queueExtender) return null;
      const fresh = result.items.filter(r => !seen.has(r.rid) && seen.add(r.rid));
      if (!fresh.length) return null;
      useStore.setState(s => {
        const biliCache = { ...s.biliCache };
        for (const r of fresh) biliCache[r.rid] = { ...r, album: tr("哔哩哔哩", "Bilibili") };
        const pinned = pinnedIdsOf("bilibili", s);
        for (const r of fresh) pinned.add(r.rid);
        return { biliCache: capOnlineCache("bili", biliCache, s.biliCache, pinned) };
      });
      tail = String(fresh[fresh.length - 1].rid);
      return fresh.map(r => ({ kind: "bilibili" as const, id: r.rid }));
    });
  };

  const playVisibleRow = (rid: string, sourceId?: number | null) => {
    if (sourceId != null) return playSourceId(sourceId);
    const idx = visibleRows.findIndex(x => x.rid === rid);
    if (idx < 0) return;
    playBilibiliList(visibleRows, idx);
    registerQueueExtender(String(visibleRows[visibleRows.length - 1].rid));
  };

  const rowLiked = (r: BiliSpaceItem) => !!savedOnline[rowKey(r)];

  const toOnlineRow = (r: BiliSpaceItem) => ({
    kind: "bilibili" as const,
    id: r.rid,
    name: r.title,
    artist: r.artist,
    album: tr("哔哩哔哩", "Bilibili"),
    cover: r.cover,
    durationMs: r.durationMs,
    mediaMid: "",
    vip: false,
  });

  const menuEntryToQueueItem = (r: BiliSpaceItem) =>
    entryToQueueItem({
      rowid: 0,
      kind: "bilibili",
      trackId: null,
      onlineId: r.rid,
      title: r.title,
      artist: r.artist,
      album: tr("哔哩哔哩", "Bilibili"),
      cover: r.cover,
      duration: r.durationMs / 1000,
      mediaMid: "",
      vip: false,
      lastPlayed: 0,
    });

  const visibleRows: BiliSpaceItem[] = !result
    ? []
    : result.type === "video" || result.type === "direct" || result.type === "search"
      ? result.rows
      : result.activeCollection
        ? result.activeCollection.rows
        : result.rows;

  const replaceResult = (r: SourcesResult | null) => {
    setResult(r);
    setSelKeys(new Set());
  };

  const openSpace = async (input: string) => {
    const gen = ++spaceGenRef.current;
    const r = await useStore.getState().biliSpace(input, "pubdate");
    if (gen !== spaceGenRef.current) return;
    replaceResult({
      type: "space",
      mid: r.mid,
      name: r.name,
      face: r.face,
      fans: r.fans,
      total: r.total,
      order: "pubdate",
      rows: r.items,
      pn: 1,
      hasMore: r.hasMore,
      loadingMore: false,
      collections: r.collections,
      activeCollection: null,
    });
  };

  const searchBili = async (keyword: string, order: BiliSearchOrder = "totalrank") => {
    const kw = keyword.trim();
    if (!kw) return;
    const gen = ++spaceGenRef.current;
    pushBiliHistory(kw);
    const r = await api.biliSearch(kw, order, 1);
    if (gen !== spaceGenRef.current) return;
    replaceResult({
      type: "search",
      keyword: kw,
      order,
      total: r.total,
      rows: r.items,
      pn: 1,
      hasMore: r.hasMore,
      loadingMore: false,
    });
  };

  const openSpaceByMid = (mid: string) => {
    if (!mid || biliBusy) return;
    setBiliBusy(true);
    openSpace(mid)
      .catch((e) => useStore.getState().toast(String(e), "error"))
      .finally(() => setBiliBusy(false));
  };

  const submitBili = async () => {
    const input = bili.trim();
    if (!input || biliBusy) return;
    setBiliBusy(true);
    let clearInput = false;
    try {
      if (looksLikeBiliSpace(input)) {
        await openSpace(input);
        clearInput = true;
      } else if (looksLikeBiliVideo(input)) {
        const gen = ++spaceGenRef.current;
        const rows = await useStore.getState().biliVideoInfo(input);
        if (gen !== spaceGenRef.current) return;
        if (!rows.length) throw new Error(tr("未解析到视频", "No video found"));
        replaceResult({ type: "video", rows });
        clearInput = true;
      } else {
        await searchBili(input, "totalrank");
      }
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      setBiliBusy(false);
      if (clearInput) setBili("");
    }
  };

  const runHistorySearch = (kw: string) => {
    if (biliBusy) return;
    setBili(kw);
    setBiliBusy(true);
    searchBili(kw, "totalrank")
      .catch((e) => useStore.getState().toast(String(e), "error"))
      .finally(() => setBiliBusy(false));
  };

  const changeSearchOrder = async (order: BiliSearchOrder) => {
    if (!result || result.type !== "search" || result.order === order) return;
    const s = result;
    const gen = ++spaceGenRef.current;
    try {
      setResult({ ...s, order, rows: [], pn: 0, hasMore: false, loadingMore: true });
      setSelKeys(new Set());
      const r = await api.biliSearch(s.keyword, order, 1);
      if (gen !== spaceGenRef.current) return;
      setResult((cur) =>
        cur && cur.type === "search" && cur.keyword === s.keyword
          ? { ...cur, order, total: r.total, rows: r.items, pn: 1, hasMore: r.hasMore, loadingMore: false }
          : cur,
      );
    } catch (e) {
      if (gen !== spaceGenRef.current) return;
      setResult({ ...s, loadingMore: false });
      useStore.getState().toast(String(e), "error");
    }
  };

  const openFollowed = (f: BiliFollow) => {
    if (biliBusy) return;
    setBiliBusy(true);
    openSpace(f.mid)
      .catch((e) => useStore.getState().toast(String(e), "error"))
      .finally(() => setBiliBusy(false));
  };

  const changeOrder = async (order: "pubdate" | "click" | "stow") => {
    if (!result || result.type !== "space" || result.mid === "fav") return;
    const s = result;
    const gen = ++spaceGenRef.current;
    try {
      setResult({ ...s, order, rows: [], pn: 0, hasMore: false, loadingMore: true, activeCollection: null });
      setSelKeys(new Set());
      const r = await useStore.getState().biliSpaceMore(s.mid, order, 1);
      if (gen !== spaceGenRef.current) return;
      setResult((cur) =>
        cur && cur.type === "space" && cur.mid === s.mid
          ? { ...cur, order, rows: r.items, pn: 1, hasMore: r.hasMore, loadingMore: false }
          : cur,
      );
    } catch (e) {
      if (gen !== spaceGenRef.current) return;
      setResult({ ...s, loadingMore: false });
      useStore.getState().toast(String(e), "error");
    }
  };

  const loadMore = async (): Promise<BiliSpaceItem[] | null> => {
    if (!result) return null;
    if (result.type === "search") {
      const s = result;
      if (s.loadingMore || !s.hasMore) return null;
      const gen = spaceGenRef.current;
      setResult({ ...s, loadingMore: true });
      try {
        const r = await api.biliSearch(s.keyword, s.order, s.pn + 1);
        if (gen !== spaceGenRef.current) return null;
        let added: BiliSpaceItem[] = [];
        setResult((cur) => {
          if (!cur || cur.type !== "search" || cur.keyword !== s.keyword || cur.order !== s.order) {
            return cur;
          }
          const seen = new Set(cur.rows.map((y) => y.rid));
          added = r.items.filter((x) => !seen.has(x.rid));
          return {
            ...cur,
            total: Math.max(cur.total, r.total),
            rows: [...cur.rows, ...added],
            pn: cur.pn + 1,
            hasMore: r.hasMore && r.items.length > 0,
            loadingMore: false,
          };
        });
        return added;
      } catch (e) {
        if (gen !== spaceGenRef.current) return null;
        setResult({ ...s, loadingMore: false });
        useStore.getState().toast(String(e), "error");
      }
      return null;
    }
    if (result.type !== "space") return null;
    const s = result;
    const gen = spaceGenRef.current;
    if (s.activeCollection) {
      const c = s.activeCollection;
      if (c.loadingMore || !c.hasMore) return null;
      setResult({ ...s, activeCollection: { ...c, loadingMore: true } });
      try {
        const r = await useStore.getState().biliSpaceCollectionMore(s.mid, c.id, c.kind, c.pn + 1);
        if (gen !== spaceGenRef.current) return null;
        let added: BiliSpaceItem[] = [];
        setResult((cur) => {
          if (!cur || cur.type !== "space" || cur.activeCollection?.id !== c.id) return cur;
          const ac = cur.activeCollection;
          const seen = new Set(ac.rows.map((y) => y.rid));
          added = r.items.filter((x) => !seen.has(x.rid));
          return {
            ...cur,
            activeCollection: {
              ...ac,
              rows: [...ac.rows, ...added],
              pn: ac.pn + 1,
              hasMore: r.hasMore,
              loadingMore: false,
            },
          };
        });
        return added;
      } catch (e) {
        if (gen !== spaceGenRef.current) return null;
        setResult({ ...s, activeCollection: { ...c, loadingMore: false } });
        useStore.getState().toast(String(e), "error");
      }
    } else {
      if (s.loadingMore || !s.hasMore) return null;
      setResult({ ...s, loadingMore: true });
      try {
        const r = await useStore.getState().biliSpaceMore(s.mid, s.order, s.pn + 1);
        if (gen !== spaceGenRef.current) return null;
        let added: BiliSpaceItem[] = [];
        setResult((cur) => {
          if (!cur || cur.type !== "space" || cur.mid !== s.mid) return cur;
          const seen = new Set(cur.rows.map((y) => y.rid));
          added = r.items.filter((x) => !seen.has(x.rid));
          return {
            ...cur,
            rows: [...cur.rows, ...added],
            pn: cur.pn + 1,
            hasMore: r.hasMore,
            loadingMore: false,
          };
        });
        return added;
      } catch (e) {
        if (gen !== spaceGenRef.current) return null;
        setResult({ ...s, loadingMore: false });
        useStore.getState().toast(String(e), "error");
      }
    }
    return null;
  };

  const openCollection = async (c: BiliCollection) => {
    if (!result || result.type !== "space") return;
    const s = result;
    const gen = ++spaceGenRef.current;
    try {
      setResult({ ...s, activeCollection: { ...c, rows: [], pn: 0, hasMore: false, loadingMore: true } });
      setSelKeys(new Set());
      const r = await useStore.getState().biliSpaceCollection(s.mid, c.id, c.kind);
      if (gen !== spaceGenRef.current) return;
      setResult((cur) =>
        cur && cur.type === "space" && cur.mid === s.mid
          ? { ...cur, activeCollection: { ...c, rows: r.items, pn: 1, hasMore: r.hasMore, loadingMore: false } }
          : cur,
      );
    } catch (e) {
      if (gen !== spaceGenRef.current) return;
      setResult({ ...s, activeCollection: null });
      useStore.getState().toast(String(e), "error");
    }
  };

  const openFavs = async () => {
    if (favLoading) return;
    const gen = ++spaceGenRef.current;
    setFavLoading(true);
    try {
      const { folders, name, face } = await useStore.getState().biliFavFolders();
      if (gen !== spaceGenRef.current) return;
      const total = folders.reduce((a, f) => a + f.total, 0);
      replaceResult({
        type: "space",
        mid: "fav",
        name: name || tr("我的收藏夹", "My Favorites"),
        face,
        fans: "",
        total,
        order: "pubdate",
        rows: [],
        pn: 1,
        hasMore: false,
        loadingMore: false,
        collections: folders.map((f) => ({ id: f.id, kind: "fav", title: f.title, total: f.total })),
        activeCollection: null,
      });
      if (folders.length) {
        const first = folders[0];
        const r = await useStore.getState().biliSpaceCollection("fav", first.id, "fav");
        if (gen !== spaceGenRef.current) return;
        setResult((cur) =>
          cur && cur.type === "space" && cur.mid === "fav"
            ? {
                ...cur,
                activeCollection: {
                  id: first.id,
                  kind: "fav",
                  title: first.title,
                  total: first.total,
                  rows: r.items,
                  pn: 1,
                  hasMore: r.hasMore,
                  loadingMore: false,
                },
              }
            : cur,
        );
      }
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      if (gen === spaceGenRef.current) setFavLoading(false);
    }
  };

  // ---------- 多选批量 ----------
  const selRows = visibleRows.filter((r) => selKeys.has(r.rid));
  const toggleSel = (rid: string) => {
    setSelKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rid)) next.delete(rid);
      else next.add(rid);
      return next;
    });
  };
  const selectAll = () => {
    if (selRows.length === visibleRows.length) setSelKeys(new Set());
    else setSelKeys(new Set(visibleRows.map((r) => r.rid)));
  };
  const batchLike = () => {
    const targets = selRows.filter((r) => !rowLiked(r));
    if (!targets.length) {
      useStore.getState().toast(tr("所选都已收藏过", "All selected items are already favorited"), "info");
      return;
    }
    for (const r of targets) toggleLikeOnline(toOnlineRow(r));
    useStore
      .getState()
      .toast(
        tr(
          `正在收藏 ${targets.length} 首…`,
          `Favoriting ${targets.length} ${targets.length === 1 ? "track" : "tracks"}…`,
        ),
        "success",
      );
  };
  const batchDownload = async () => {
    const rows = [...selRows];
    if (!rows.length) return;
    useStore
      .getState()
      .toast(
        tr(
          `开始顺序下载 ${rows.length} 首…`,
          `Downloading ${rows.length} ${rows.length === 1 ? "track" : "tracks"} sequentially…`,
        ),
        "info",
      );
    for (const r of rows) {
      await downloadOnline(toOnlineRow(r));
    }
  };

  const renderRow = (r: BiliSpaceItem, extra?: { sourceId?: number }) => {
    const active = !selMode && rowActive(r);
    const checked = selMode && selKeys.has(r.rid);
    const removeRow = () => {
      setResult((cur) => {
        if (!cur) return cur;
        if (cur.type === "space") {
          if (cur.activeCollection) {
            return {
              ...cur,
              activeCollection: {
                ...cur.activeCollection,
                rows: cur.activeCollection.rows.filter((x) => x.rid !== r.rid),
              },
            };
          }
          return { ...cur, rows: cur.rows.filter((x) => x.rid !== r.rid) };
        }
        if (cur.type === "direct") {
          return { ...cur, rows: cur.rows.filter((x) => x.rid !== r.rid) };
        }
        if (cur.type === "search") {
          return { ...cur, rows: cur.rows.filter((x) => x.rid !== r.rid) };
        }
        return { ...cur, rows: cur.rows.filter((x) => x.rid !== r.rid) };
      });
    };
    return (
      <BiliSpaceCard
        key={r.rid}
        row={r}
        active={active}
        checked={checked}
        selMode={selMode}
        liked={rowLiked(r)}
        onPlay={(e) => {
          e.stopPropagation();
          playVisibleRow(r.rid, extra?.sourceId);
        }}
        onToggle={() => toggleSel(r.rid)}
        onRemove={removeRow}
        onContextMenu={(e) => {
          if (selMode) return;
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, row: r });
        }}
        onCardClick={() => {
          if (selMode) toggleSel(r.rid);
        }}
        onOpenArtist={r.mid ? openSpaceByMid : undefined}
      />
    );
  };

  const locatedKeyRef = useRef("");
  useEffect(() => {
    const key = result
      ? result.type === "space"
        ? `space:${result.mid}`
        : result.type === "search"
          ? `search:${result.keyword}:${result.order}`
          : result.type === "video"
            ? `video:${result.rows[0]?.rid ?? ""}`
            : `direct:${result.rows[0]?.sourceId ?? ""}`
      : "";
    if (!key || locatedKeyRef.current === key) return;
    locatedKeyRef.current = key;
    requestAnimationFrame(() => {
      listRef.current?.querySelector('[data-now-playing="1"]')?.scrollIntoView({ block: "center" });
    });
  }, [result]);

  async function submitDirect() {
    const u = url.trim();
    if (!/^https?:\/\//.test(u)) return;
    const t = title.trim();
    try {
      const id = await api.addSource(u, t);
      await useStore.getState().refreshSources();
      setUrl("");
      setTitle("");
      replaceResult({
        type: "direct",
        rows: [
          {
            rid: `direct-${id}`,
            title: t || u.split("/").pop() || tr("在线音源", "Online Source"),
            artist: tr("在线音源", "Online Source"),
            cover: "",
            durationMs: 0,
            play: 0,
            created: Date.now() / 1000,
            sourceId: id,
          },
        ],
      });
      useStore.getState().toast(tr("已添加并播放", "Added and playing"), "success");
      playSourceId(id);
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    }
  }

  const space = result && result.type === "space" ? result : null;
  const searchRes = result && result.type === "search" ? result : null;
  const spaceFollowed = space ? biliFollows.some((f) => f.mid === space.mid) : false;
  const listRows = selMode ? visibleRows : [];

  const tabResult =
    result &&
    ((tab === "bilibili" &&
      (result.type === "video" || result.type === "space" || result.type === "search")) ||
      (tab === "other" && result.type === "direct"))
      ? result
      : null;

  const pageContent = (
    <>
      <SourcesHeader
        tab={tab}
        setTab={setTab}
        isLiquid={isLiquid}
        bili={bili}
        setBili={setBili}
        biliInputRef={biliInputRef}
        biliInputMode={biliInputMode}
        biliBusy={biliBusy}
        submitBili={submitBili}
        favLoading={favLoading}
        openFavs={openFavs}
        biliLoggedIn={biliLoggedIn}
        biliNickname={biliNickname}
        onStartLogin={() => setQrOpen(true)}
        onLogout={() => biliLogout()}
        biliFollows={biliFollows}
        activeSpaceMid={space?.mid ?? null}
        onOpenFollowed={openFollowed}
        onToggleFollow={biliToggleFollow}
        onReorderFollows={biliReorderFollows}
        url={url}
        setUrl={setUrl}
        title={title}
        setTitle={setTitle}
        canAdd={canAdd}
        submitDirect={submitDirect}
      />

      {selMode && tabResult && (
        <BiliBatchBar
          selectedCount={selRows.length}
          allSelected={selRows.length === visibleRows.length && visibleRows.length > 0}
          onSelectAll={selectAll}
          onBatchLike={batchLike}
          onBatchDownload={batchDownload}
          onOpenPicker={() => {
            if (selRows.length) setPickerRows(selRows);
          }}
          onExit={() => {
            setSelMode(false);
            setSelKeys(new Set());
          }}
        />
      )}

      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto px-5 pb-4">
        {tab === "downloads" && <DownloadsPanel />}

        <div className={tab === "navidrome" ? "h-full" : "hidden"}>
          <NavidromePanel />
        </div>

        {tab !== "navidrome" &&
          tab !== "downloads" &&
          (!result || !tabResult ? (
            <SourcesEmptyState
              tab={tab}
              isLiquid={isLiquid}
              biliHistory={biliHistory}
              onRunHistory={runHistorySearch}
              onRemoveHistory={removeBiliHistory}
              onClearHistory={clearBiliHistory}
            />
          ) : (
            <div className="flex flex-col gap-2">
              <BiliResultHeader
                space={space}
                searchRes={searchRes}
                isLiquid={isLiquid}
                selMode={selMode}
                visibleCount={visibleRows.length}
                listRowsCount={listRows.length}
                spaceFollowed={spaceFollowed}
                onToggleFollow={biliToggleFollow}
                onEnterSelect={() => {
                  setSelMode(true);
                  setSelKeys(new Set());
                }}
                onCloseResult={() => {
                  replaceResult(null);
                  setSelMode(false);
                }}
                onChangeOrder={changeOrder}
                onOpenCollection={openCollection}
                onExitCollection={() => {
                  setResult((cur) =>
                    cur && cur.type === "space" ? { ...cur, activeCollection: null } : cur,
                  );
                  setSelKeys(new Set());
                }}
                onChangeSearchOrder={changeSearchOrder}
              />

              <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-x-3 gap-y-4">
                {result.type === "video" && result.rows.map((r) => renderRow(r))}
                {result.type === "search" && result.rows.map((r) => renderRow(r))}
                {result.type === "direct" &&
                  result.rows.map((r) => renderRow(r, { sourceId: r.sourceId }))}
                {space &&
                  (space.activeCollection ? space.activeCollection.rows : space.rows).map((r) =>
                    renderRow(r),
                  )}
              </div>

              {searchRes && searchRes.hasMore && searchRes.rows.length > 0 && (
                <button
                  className="h-10 rounded-xl text-[12.5px] text-[var(--ink-2)] hover:bg-[var(--shade)] border border-[var(--line)] flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                  disabled={searchRes.loadingMore}
                  onClick={loadMore}
                >
                  {searchRes.loadingMore ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Plus size={13} />
                  )}
                  {searchRes.loadingMore
                    ? tr("加载中…", "Loading…")
                    : tr(
                        `加载更多（已显示 ${searchRes.rows.length}/${searchRes.total}）`,
                        `Load More (${searchRes.rows.length}/${searchRes.total})`,
                      )}
                </button>
              )}

              {space &&
                (space.activeCollection ? space.activeCollection.hasMore : space.hasMore) && (
                  <button
                    className={`h-10 rounded-xl text-[12.5px] text-[var(--ink-2)] hover:bg-[var(--shade)] border ${isLiquid ? "border-[var(--line)]" : "border-white/[0.05]"} flex items-center justify-center gap-2 transition-colors disabled:opacity-50`}
                    disabled={
                      space.activeCollection ? space.activeCollection.loadingMore : space.loadingMore
                    }
                    onClick={loadMore}
                  >
                    <Plus size={13} />
                    {space.activeCollection
                      ? space.activeCollection.loadingMore
                        ? tr("加载中…", "Loading…")
                        : tr(
                            `加载更多（已显示 ${space.activeCollection.rows.length}/${space.activeCollection.total}）`,
                            `Load More (${space.activeCollection.rows.length}/${space.activeCollection.total})`,
                          )
                      : space.loadingMore
                        ? tr("加载中…", "Loading…")
                        : tr(
                            `加载更多（已显示 ${space.rows.length}/${space.total}）`,
                            `Load More (${space.rows.length}/${space.total})`,
                          )}
                  </button>
                )}
            </div>
          ))}
      </div>
    </>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <LocateCurrentPill
        show={pill.show}
        atTop={pill.atTop}
        atBottom={pill.atBottom}
        onTop={pill.toTop}
        onClick={pill.locate}
        onBottom={pill.toBottom}
        className="fixed inset-x-0 bottom-[92px]"
      />
      {isLiquid ? (
        <div className="flex-1 min-h-0 flex flex-col pl-3 pr-2 pt-2 pb-[90px]">
          <div className="track-panel liquid-panel flex-1 min-h-0 flex flex-col overflow-hidden">
            {pageContent}
          </div>
        </div>
      ) : (
        <div
          className={`flex-1 min-h-0 flex flex-col ${
            isSkeuo ? "pb-[96px]" : isSheep ? "pt-3 pb-[92px]" : "pb-[84px]"
          }`}
        >
          {pageContent}
        </div>
      )}

      <BiliContextMenu
        menu={menu}
        activeSpaceMid={space?.mid ?? null}
        liked={menu ? rowLiked(menu.row) : false}
        onClose={() => setMenu(null)}
        onPlay={(row) => playVisibleRow(row.rid, row.sourceId)}
        onPlayNext={(row) => {
          const item = menuEntryToQueueItem(row);
          if (item) playNext(item);
        }}
        onAddToQueue={(row) => {
          const item = menuEntryToQueueItem(row);
          if (item) addToQueue(item);
        }}
        onOpenSpace={openSpaceByMid}
        onAddToPlaylist={(row) => setPickerRows([row])}
        onToggleLike={(row) => toggleLikeOnline(toOnlineRow(row))}
        onDownload={(row) => downloadOnline(toOnlineRow(row))}
      />

      <PlaylistPickerModal rows={pickerRows} onClose={() => setPickerRows(null)} toEntry={toOnlineRow} />

      <BiliQrModal open={qrOpen} onClose={closeQr} />
    </div>
  );
}
