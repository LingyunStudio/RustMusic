import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Folder,
  Heart,
  Link2,
  ListMusic,
  Loader2,
  Play,
  Plus,
  Search,
  Server,
  Square,
  Star,
  Trash2,
  Tv,
  Users,
  X,
} from "lucide-react";
import { useStore } from "../store";
import { useI18n } from "../i18n";
import { api } from "../api";
import NavidromePanel from "./NavidromePanel";
import { UpFollowRow } from "./online/BiliFollowRow";
import { BiliPlaylistPickerModal } from "./online/BiliPlaylistPickerModal";
import { BiliSpaceCard } from "./online/BiliSpaceCard";
import Modal from "../components/Modal";
import CoverImg from "../components/CoverImg";
import { fmtDate, fmtTime, clampMenuPos } from "../utils";
import type {
  BiliCollection,
  BiliFollow,
  BiliSearchOrder,
  BiliSpaceItem,
  QueueItem,
  SourcesResult,
} from "../types";
import { useLocatePillEl } from "../hooks/useLocatePillEl";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import LocateCurrentPill from "../components/LocateCurrentPill";

const ORDERS: { key: "pubdate" | "click" | "stow"; zh: string; en: string }[] = [
  { key: "pubdate", zh: "最新发布", en: "Newest" },
  { key: "click", zh: "最多播放", en: "Most Played" },
  { key: "stow", zh: "最多收藏", en: "Most Favorited" },
];

const SEARCH_ORDERS: { key: BiliSearchOrder; zh: string; en: string }[] = [
  { key: "totalrank", zh: "综合排序", en: "Relevance" },
  { key: "click", zh: "最多播放", en: "Most Played" },
  { key: "pubdate", zh: "最新发布", en: "Newest" },
  { key: "stow", zh: "最多收藏", en: "Most Favorited" },
];

const BILI_HISTORY_KEY = "rustmusic_search_history_bilibili";

function loadBiliHistory(): string[] {
  try {
    const raw = localStorage.getItem(BILI_HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveBiliHistory(list: string[]) {
  try {
    localStorage.setItem(BILI_HISTORY_KEY, JSON.stringify(list.slice(0, 10)));
  } catch {}
}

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

type SourceTab = "bilibili" | "navidrome" | "other" | "downloads";

const TABS: { key: SourceTab; zh: string; en: string }[] = [
  { key: "bilibili", zh: "Bilibili", en: "Bilibili" },
  { key: "navidrome", zh: "Navidrome", en: "Navidrome" },
  { key: "other", zh: "其它", en: "Other" },
  { key: "downloads", zh: "已下载", en: "Downloads" },
];

/** 下载历史：已下载到本地的在线曲目（后端 downloaded 标记） */
function DownloadsPanel() {
  const { tr } = useI18n();
  const [rows, setRows] = useState<import("../types").PlaylistEntryMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const playEntries = useStore((s) => s.playEntries);
  const refresh = () => {
    setLoading(true);
    api
      .downloadedOnlineList()
      .then(setRows)
      .catch(() => {})
      .finally(() => setLoading(false));
  };
  useEffect(refresh, []);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const DL_ROW_H = 56;
  const win = useVirtualWindow(rows.length, DL_ROW_H);
  const kindLabel: Record<string, string> = {
    netease: tr("网易云", "NetEase"),
    qq: tr("QQ音乐", "QQ Music"),
    kugou: tr("酷狗", "Kugou"),
    bilibili: tr("B站", "Bilibili"),
    navidrome: "Navidrome",
  };
  return (
    <div className={`${isLiquid ? "" : "glass rounded-3xl "}flex-1 min-h-0 flex flex-col overflow-hidden anim-fade`}>
      <div className={`${isLiquid ? "px-5 pt-4" : "px-6 pt-5"} pb-3 flex items-center justify-between shrink-0`}>
        <div>
          <div className="text-[15px] font-semibold">{tr("下载历史", "Download History")}</div>
          <div className="text-[11.5px] text-[var(--ink-3)] mt-1">
            {tr(
              `已下载到保存目录并入库的在线曲目（${rows.length} 首）`,
              `Online tracks saved to your download folder and added to library (${rows.length})`,
            )}
          </div>
        </div>
        <button className="btn-secondary" onClick={refresh}>
          {tr("刷新", "Refresh")}
        </button>
      </div>
      <div
        ref={win.containerRef}
        onScroll={win.onScroll}
        className={`flex-1 min-h-0 overflow-y-auto ${isLiquid ? "px-5 pb-4" : "px-3 pb-4"}`}
      >
        {loading && (
          <div className="text-[12.5px] text-[var(--ink-3)] text-center pt-10">
            {tr("加载中…", "Loading…")}
          </div>
        )}
        {!loading && !rows.length && (
          <div className="text-[12.5px] text-[var(--ink-3)] text-center pt-10">
            {tr(
              "还没有下载过在线曲目（列表右键 → 下载到本地）",
              "No downloaded online tracks yet (Right-click a track → Download to Library)",
            )}
          </div>
        )}
        {rows.length > 0 && <div style={{ height: win.start * DL_ROW_H }} aria-hidden />}
        {rows.slice(win.start, win.end).map((r, k) => {
          const i = win.start + k;
          return (
            <div
              key={`${r.kind}-${r.onlineId}-${i}`}
              className="group grid grid-cols-[36px_minmax(0,1fr)_140px_76px_135px] items-center gap-4 h-[56px] px-3 rounded-[13px] hover:bg-[var(--shade-hover)] transition-colors"
              onDoubleClick={() => playEntries(rows, i)}
            >
              <span className="text-[12px] text-[var(--ink-3)] tabular-nums text-center">
                {String(i + 1).padStart(2, "0")}
              </span>
              <div className="min-w-0">
                <div className="text-[13px] text-[var(--ink)] truncate">
                  {r.title || tr("未知曲目", "Unknown Track")}
                </div>
                <div className="text-[11.5px] text-[var(--ink-3)] truncate">{r.artist}</div>
              </div>
              <div className="text-[11px] px-2 py-0.5 rounded bg-[var(--shade)] text-[var(--ink-2)] w-fit">
                {kindLabel[r.kind] ?? r.kind}
              </div>
              <div className="text-[12px] text-[var(--ink-2)] tabular-nums text-right">
                {fmtTime(r.duration * 1000)}
              </div>
              <div className="text-right pr-1 text-[11px] text-[var(--ink-3)]">
                {tr("双击播放", "Double-click to play")}
              </div>
            </div>
          );
        })}
        {rows.length > 0 && (
          <div style={{ height: Math.max(0, rows.length - win.end) * DL_ROW_H }} aria-hidden />
        )}
      </div>
    </div>
  );
}

function fmtPlay(n: number, lang: "zh" | "en"): string {
  if (lang === "en") {
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
  }
  if (n >= 10000_0000) return `${(n / 10000_0000).toFixed(1)}亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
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
  const addOnlineToPlaylist = useStore((s) => s.addOnlineToPlaylist);
  const playlists = useStore((s) => s.playlists);
  const createPlaylist = useStore((s) => s.createPlaylist);
  const savedOnline = useStore((s) => s.savedOnline);
  const current = useStore((s) => s.current);
  const biliLoggedIn = useStore((s) => s.biliLoggedIn);
  const biliNickname = useStore((s) => s.biliNickname);
  const biliSetLogin = useStore((s) => s.biliSetLogin);
  const biliLogout = useStore((s) => s.biliLogout);
  const result = useStore((s) => s.sourcesResult);
  const setResult = useStore((s) => s.setSourcesResult);
  const tab = useStore((s) => s.sourcesTab);
  const setTab = useStore((s) => s.setSourcesTab);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const biliFollows = useStore((s) => s.biliFollows);
  const biliToggleFollow = useStore((s) => s.biliToggleFollow);
  const biliReorderFollows = useStore((s) => s.biliReorderFollows);

  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [bili, setBili] = useState("");
  const [biliBusy, setBiliBusy] = useState(false);
  const [biliHistory, setBiliHistory] = useState<string[]>(loadBiliHistory);
  /** 收藏夹列表加载中 */
  const [favLoading, setFavLoading] = useState(false);
  /** 多选模式与选中行（key = rid） */
  const [selMode, setSelMode] = useState(false);
  const [selKeys, setSelKeys] = useState<Set<string>>(new Set());
  /** 右键菜单 */
  const [menu, setMenu] = useState<{ x: number; y: number; row: BiliSpaceItem & { sourceId?: number } } | null>(null);
  /** “添加到播放列表”弹窗（支持批量） */
  const [pickerRows, setPickerRows] = useState<BiliSpaceItem[] | null>(null);
  const [newPlName, setNewPlName] = useState("");
  // “创建并添加”进行中：双击会创建两个同名歌单（后端不按名去重）
  const [creatingPl, setCreatingPl] = useState(false);
  /** B 站扫码登录弹窗 */
  const [qr, setQr] = useState<{ qr: string } | null>(null);
  const qrRunRef = useRef(0);
  // 组件卸载（切到其他视图）时终止扫码轮询：Modal 随卸载消失但不触发
  // onClose，轮询循环唯一的常规取消路径会漏掉这种情况
  useEffect(() => {
    return () => {
      qrRunRef.current++;
    };
  }, []);
  // UP 空间请求代次：切排序/进合集/换空间会使在途旧响应作废，
  // 防止慢的旧响应覆盖新结果或把已退出的合集装回 UI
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
      saveBiliHistory(next);
      return next;
    });
  };
  const removeBiliHistory = (kw: string) => {
    setBiliHistory((prev) => {
      const next = prev.filter((x) => x !== kw);
      saveBiliHistory(next);
      return next;
    });
  };
  const clearBiliHistory = () => {
    setBiliHistory([]);
    saveBiliHistory([]);
  };

  const rowKey = (r: BiliSpaceItem) => `bilibili-${r.rid}`;
  const rowActive = (r: BiliSpaceItem) =>
    current?.kind === "bilibili" && current.qid != null && current.qid === r.rid;

  // 「回到当前歌曲」药丸 + 队列自动续页（B 站空间列表，卡片网格用元素级定位）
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
  const resultRef = useRef(result);
  resultRef.current = result;
  const loadMoreRef = useRef<() => Promise<BiliSpaceItem[] | null>>(() =>
    Promise.resolve(null)
  );
  const registerQueueExtender = (expectedTail: string) => {
    let tail = expectedTail;
    useStore.getState().setQueueExtender(async () => {
      const st = useStore.getState();
      const last = st.queue[st.queue.length - 1];
      if (!last || last.kind !== "bilibili" || String(last.id) !== tail) {
        return null; // 队列尾部已变：上下文过期
      }
      const res = resultRef.current;
      const hasMore = !res
        ? false
        : res.type === "space"
          ? res.activeCollection
            ? res.activeCollection.hasMore
            : res.hasMore
          : res.type === "search"
            ? res.hasMore
            : false;
      if (!hasMore) return null;
      const fresh = await loadMoreRef.current();
      if (!fresh?.length) return null;
      tail = String(fresh[fresh.length - 1].rid);
      return fresh.map((r) => ({ kind: "bilibili", id: r.rid }) as QueueItem);
    });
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

  /** 当前结果区的行（多选/全选操作对象） */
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

  /** 解析 UP 主空间（输入可为 space 链接或纯 UID），写入结果区 */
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

  /** 关键词搜索 B 站视频 */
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
      setResult({
        ...s,
        order,
        rows: [],
        pn: 0,
        hasMore: false,
        loadingMore: true,
      });
      setSelKeys(new Set());
      const r = await api.biliSearch(s.keyword, order, 1);
      if (gen !== spaceGenRef.current) return;
      setResult((cur) =>
        cur && cur.type === "search" && cur.keyword === s.keyword
          ? {
              ...cur,
              order,
              total: r.total,
              rows: r.items,
              pn: 1,
              hasMore: r.hasMore,
              loadingMore: false,
            }
          : cur
      );
    } catch (e) {
      if (gen !== spaceGenRef.current) return;
      setResult({ ...s, loadingMore: false });
      useStore.getState().toast(String(e), "error");
    }
  };

  /** 点击收藏的 UP 主：直接打开其空间（搜索框置为空，走 UID 解析） */
  const openFollowed = (f: BiliFollow) => {
    if (biliBusy) return;
    setBiliBusy(true);
    openSpace(f.mid)
      .catch((e) => useStore.getState().toast(String(e), "error"))
      .finally(() => setBiliBusy(false));
  };

  const changeOrder = async (order: "pubdate" | "click" | "stow") => {
    if (!result || result.type !== "space") return;
    const s = result;
    // 收藏夹伪空间没有投稿排序概念
    if (s.mid === "fav") return;
    const gen = ++spaceGenRef.current;
    try {
      setResult({
        ...s,
        order,
        rows: [],
        pn: 0,
        hasMore: false,
        loadingMore: true,
        activeCollection: null,
      });
      setSelKeys(new Set());
      const r = await useStore.getState().biliSpaceMore(s.mid, order, 1);
      if (gen !== spaceGenRef.current) return;
      setResult((cur) =>
        cur && cur.type === "space" && cur.mid === s.mid
          ? { ...cur, order, rows: r.items, pn: 1, hasMore: r.hasMore, loadingMore: false }
          : cur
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
          if (
            !cur ||
            cur.type !== "search" ||
            cur.keyword !== s.keyword ||
            cur.order !== s.order
          ) {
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
        const r = await useStore
          .getState()
          .biliSpaceCollectionMore(s.mid, c.id, c.kind, c.pn + 1);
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
              // 追加按 rid 去重：分页接口数据变动会返回重叠条目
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
  loadMoreRef.current = loadMore;

  const openCollection = async (c: BiliCollection) => {
    if (!result || result.type !== "space") return;
    const s = result;
    const gen = ++spaceGenRef.current;
    try {
      setResult({
        ...s,
        activeCollection: { ...c, rows: [], pn: 0, hasMore: false, loadingMore: true },
      });
      setSelKeys(new Set());
      const r = await useStore.getState().biliSpaceCollection(s.mid, c.id, c.kind);
      if (gen !== spaceGenRef.current) return;
      setResult((cur) =>
        cur && cur.type === "space" && cur.mid === s.mid
          ? {
              ...cur,
              activeCollection: {
                ...c,
                rows: r.items,
                pn: 1,
                hasMore: r.hasMore,
                loadingMore: false,
              },
            }
          : cur
      );
    } catch (e) {
      if (gen !== spaceGenRef.current) return;
      setResult({ ...s, activeCollection: null });
      useStore.getState().toast(String(e), "error");
    }
  };

  /** 打开登录用户的收藏夹：装载成伪空间（mid="fav"），收藏夹作为
   *  kind="fav" 的合集 chips 展示，内容走 biliSpaceCollection 的 fav 分支 */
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
        collections: folders.map((f) => ({
          id: f.id,
          kind: "fav",
          title: f.title,
          total: f.total,
        })),
        activeCollection: null,
      });
      // 自动展开第一个收藏夹（openCollection 读渲染闭包的 result，
      // 这里是刚 replace 的，直接拉内容回填）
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
            : cur
        );
      }
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      if (gen === spaceGenRef.current) setFavLoading(false);
    }
  };

  /** 打开扫码登录：过期自动换新码循环，直到成功或关闭弹窗 */
  const startBiliLogin = async () => {
    const runId = ++qrRunRef.current;
    const { api } = await import("../api");
    try {
      for (;;) {
        if (qrRunRef.current !== runId) return;
        const { key, qr } = await api.biliQrCreate();
        if (qrRunRef.current !== runId) return;
        setQr({ qr });
        let scanned = false;
        const t0 = Date.now();
        for (;;) {
          await new Promise((r) => setTimeout(r, 1000));
          if (qrRunRef.current !== runId) return;
          if (Date.now() - t0 > 100_000 && !scanned) break;
          let status = "";
          let nickname: string | undefined;
          try {
            const r = await api.biliQrCheck(key);
            status = r.status;
            nickname = r.nickname;
          } catch {
            continue;
          }
          if (status === "success") {
            biliSetLogin(true, nickname ?? "");
            useStore
              .getState()
              .toast(
                nickname
                  ? tr(`B 站登录成功：${nickname}`, `Signed in to Bilibili: ${nickname}`)
                  : tr("B 站登录成功", "Signed in to Bilibili"),
                "success",
              );
            setQr(null);
            return;
          }
          if (status === "scanned") scanned = true;
          if (status === "expired") {
            if (scanned) {
              useStore
                .getState()
                .toast(tr("确认超时，已刷新二维码", "Confirmation timed out; QR code refreshed"), "info");
            }
            break;
          }
        }
      }
    } catch (e) {
      if (qrRunRef.current === runId) setQr(null);
      useStore.getState().toast(String(e), "error");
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

  /** 渲染一张结果卡片（16:9 封面网格） */
  const renderRow = (r: BiliSpaceItem, extra?: { sourceId?: number }) => {
    const active = !selMode && rowActive(r);
    const checked = selMode && selKeys.has(r.rid);
    const removeRow = () => {
      setResult((cur) => {
        if (!cur) return cur;
        if (cur.type === "video")
          return { ...cur, rows: cur.rows.filter((x) => x.rid !== r.rid) };
        if (cur.type === "search")
          return { ...cur, rows: cur.rows.filter((x) => x.rid !== r.rid) };
        if (cur.type === "space") {
          if (cur.activeCollection)
            return {
              ...cur,
              activeCollection: {
                ...cur.activeCollection,
                rows: cur.activeCollection.rows.filter((x) => x.rid !== r.rid),
              },
            };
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
          if (extra?.sourceId != null) playSourceId(extra.sourceId);
          else {
            const idx = visibleRows.findIndex((x) => x.rid === r.rid);
            playBilibiliList(visibleRows, idx >= 0 ? idx : 0);
            registerQueueExtender(String(visibleRows[visibleRows.length - 1].rid));
          }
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
    // 新解析结果：正在播放的 B 站歌曲若在列表中，定位到它
    requestAnimationFrame(() => {
      listRef.current
        ?.querySelector('[data-now-playing="1"]')
        ?.scrollIntoView({ block: "center" });
    });
  }, [result]);

  const space = result && result.type === "space" ? result : null;
  const searchRes = result && result.type === "search" ? result : null;
  const spaceFollowed = space ? biliFollows.some((f) => f.mid === space.mid) : false;
  const listRows = selMode ? visibleRows : [];

  /** 当前页签下结果区显示的结果（页签与结果类型不匹配时显示空态；切回页签即还原） */
  const tabResult =
    result &&
    ((tab === "bilibili" &&
      (result.type === "video" || result.type === "space" || result.type === "search")) ||
      (tab === "other" && result.type === "direct"))
      ? result
      : null;

  const pageContent = (
    <>
      <header className={isLiquid ? "px-5 pt-4 pb-3 shrink-0" : "pt-5 pb-3 px-5"}>
        {/* 音源页签 */}
        <div className="flex items-center gap-1.5">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={`h-8 px-4 rounded-full text-[12.5px] transition-colors ${
                tab === t.key
                  ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                  : "text-[var(--ink-2)] hover:bg-[var(--shade)]"
              }`}
              onClick={() => setTab(t.key)}
            >
              {tr(t.zh, t.en)}
            </button>
          ))}
        </div>

        {tab === "bilibili" && (
          <>
            <div className="flex gap-2 mt-3">
              <div className="relative flex-1 max-w-[520px]">
                {biliInputMode === "parse" ? (
                  <Tv
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[#fb7299]"
                  />
                ) : (
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[#fb7299]"
                  />
                )}
                <input
                  ref={biliInputRef}
                  type="text"
                  value={bili}
                  onChange={(e) => setBili(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && bili.trim() && !biliBusy) submitBili();
                  }}
                  placeholder={tr(
                    "搜索 B 站视频关键词，或粘贴视频链接 / BV号 / UP主UID",
                    "Search Bilibili videos, or paste video URL / BV ID / creator UID",
                  )}
                  className={
                    isLiquid
                      ? "w-full h-9 rounded-xl liquid-input pl-8 pr-8 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
                      : "w-full h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] pl-8 pr-8 text-[12.5px] focus:border-[var(--line)] transition-colors"
                  }
                />
                {bili && (
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)] transition-colors"
                    title={tr("清空输入", "Clear")}
                    onClick={() => {
                      setBili("");
                      biliInputRef.current?.focus();
                    }}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              <button
                className="btn-primary shrink-0 whitespace-nowrap"
                disabled={!bili.trim() || biliBusy}
                style={{ opacity: bili.trim() && !biliBusy ? 1 : 0.45 }}
                onClick={submitBili}
              >
                {biliBusy ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : biliInputMode === "parse" ? (
                  <Tv size={14} />
                ) : (
                  <Search size={14} />
                )}
                {biliInputMode === "parse" ? tr("解析", "Parse") : tr("搜索", "Search")}
              </button>
              <button
                className="btn-secondary h-9 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                disabled={favLoading}
                onClick={openFavs}
                title={tr("查看登录用户创建的收藏夹", "Browse your Bilibili favorite folders")}
              >
                {favLoading ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Folder size={13} />
                )}
                {tr("我的收藏夹", "Favorites")}
              </button>
              <button
                className="btn-secondary h-9 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                onClick={() => (biliLoggedIn ? undefined : startBiliLogin())}
                title={
                  biliLoggedIn
                    ? ""
                    : tr(
                        "登录 B 站后可显示视频字幕（作歌词）、按收藏排序",
                        "Sign in to Bilibili to load video subtitles as lyrics and sort by favorites",
                      )
                }
              >
                <Tv size={13} className={biliLoggedIn ? "text-[#fb7299]" : ""} />
                {biliLoggedIn
                  ? biliNickname || tr("已登录", "Signed in")
                  : tr("B站登录", "Sign In")}
              </button>
              {biliLoggedIn && (
                <button
                  className="btn-secondary h-9 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                  onClick={() => biliLogout()}
                  title={tr("退出 B 站登录", "Sign out of Bilibili")}
                >
                  {tr("退出", "Sign Out")}
                </button>
              )}
            </div>
            {/* 收藏的 UP 主：头像+名字一行，右侧箭头滚动 */}
            <UpFollowRow
              follows={biliFollows}
              activeMid={space?.mid ?? null}
              busy={biliBusy}
              onOpen={openFollowed}
              onRemove={biliToggleFollow}
              onReorder={biliReorderFollows}
            />
          </>
        )}

        {tab === "other" && (
          <div className="flex gap-2 mt-3">
            <div className="relative flex-1 max-w-[480px]">
              <Link2
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-2)]"
              />
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && canAdd) submitDirect();
                }}
                placeholder={tr(
                  "https://example.com/song.mp3（添加后立即播放）",
                  "https://example.com/song.mp3 (plays immediately)",
                )}
                className={
                  isLiquid
                    ? "liquid-input w-full h-9 rounded-lg pl-8 pr-3 text-[12.5px]"
                    : "w-full h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] pl-8 pr-3 text-[12.5px] focus:border-[var(--line)] transition-colors"
                }
              />
            </div>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canAdd) submitDirect();
              }}
              placeholder={tr("名称（可选）", "Title (optional)")}
              className={
                isLiquid
                  ? "liquid-input w-[160px] h-9 rounded-lg px-3 text-[12.5px]"
                  : "w-[160px] h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] px-3 text-[12.5px] focus:border-[var(--line)] transition-colors"
              }
            />
            <button
              className="btn-primary shrink-0 whitespace-nowrap"
              disabled={!canAdd}
              style={{ opacity: canAdd ? 1 : 0.45 }}
              onClick={submitDirect}
            >
              <Plus size={14} />
              {tr("添加", "Add")}
            </button>
          </div>
        )}
      </header>

      {/* 多选操作条（仅当当前页签下有对应结果时显示） */}
      {selMode && tabResult && (
        <div className="mx-5 mb-2 h-10 px-3 rounded-xl glass-strong flex items-center gap-1.5 shrink-0">
          <Square size={13} className="text-[var(--accent)] shrink-0" />
          <span className="text-[12px] text-[var(--ink)] mr-1 shrink-0">
            {tr(`已选 ${selRows.length}`, `${selRows.length} selected`)}
          </span>
          <button className="btn-ghost h-7 px-2.5 text-[11.5px] whitespace-nowrap" onClick={selectAll}>
            {selRows.length === visibleRows.length && visibleRows.length > 0
              ? tr("全不选", "Select None")
              : tr("全选", "Select All")}
          </button>
          <button
            className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1 whitespace-nowrap"
            disabled={!selRows.length}
            onClick={batchLike}
          >
            <Heart size={12} /> {tr("收藏", "Favorite")}
          </button>
          <button
            className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1 whitespace-nowrap"
            disabled={!selRows.length}
            onClick={batchDownload}
          >
            <Download size={12} /> {tr("下载", "Download")}
          </button>
          <button
            className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1 whitespace-nowrap"
            disabled={!selRows.length}
            onClick={() => {
              if (selRows.length) setPickerRows(selRows);
            }}
          >
            <ListMusic size={12} /> {tr("加歌单", "Add to Playlist")}
          </button>
          <div className="flex-1" />
          <button
            className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1 whitespace-nowrap"
            onClick={() => {
              setSelMode(false);
              setSelKeys(new Set());
            }}
          >
            <X size={12} /> {tr("完成", "Done")}
          </button>
        </div>
      )}

      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto px-5 pb-4">
        {/* Navidrome 常驻挂载：切 Tab 用 display:none 隐藏而非卸载——
            保留连接状态、当前页面（导航栈）与滚动位置，
            切回来不再闪登录页重新自动连接 */}
        {tab === "downloads" && <DownloadsPanel />}




        <div className={tab === "navidrome" ? "h-full" : "hidden"}>
          <NavidromePanel />
        </div>
        {tab !== "navidrome" &&
          tab !== "downloads" &&
          (!result || !tabResult ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 text-[var(--ink-3)]">
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center"
              style={
                isLiquid
                  ? { background: "var(--shade)", border: "1px solid var(--line)" }
                  : { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.06)" }
              }
            >
              {tab === "other" ? (
                <Link2 size={26} className="text-[var(--ink-3)]" />
              ) : (
                <Search size={26} className="text-[var(--ink-3)]" />
              )}
            </div>
            <div className="text-[13.5px] text-center">
              {tab === "other"
                ? tr("粘贴音频文件直链开始", "Paste a direct audio URL to get started")
                : tr(
                    "输入关键词直接搜索 B 站视频，或粘贴链接 / BV号 / UP 主 UID 解析",
                    "Search Bilibili videos by keyword, or paste a video / creator URL or UID",
                  )}
            </div>
            {tab === "bilibili" && biliHistory.length > 0 && (
              <div className="mt-2 max-w-[520px] w-full flex flex-col items-center gap-2">
                <div className="flex items-center gap-2 text-[11.5px] text-[var(--ink-3)]">
                  <Clock size={11} />
                  <span>{tr("最近搜索", "Recent Searches")}</span>
                  <button
                    type="button"
                    className="hover:text-[var(--ink)] transition-colors ml-1"
                    onClick={clearBiliHistory}
                  >
                    {tr("清空", "Clear")}
                  </button>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {biliHistory.map((kw) => (
                    <span
                      key={kw}
                      className={`group inline-flex items-center gap-1 h-7 pl-2.5 pr-1.5 rounded-full text-[12px] text-[var(--ink-2)] transition-colors cursor-pointer ${
                        isLiquid
                          ? "bg-[var(--shade)] border border-[var(--line)] hover:bg-[var(--shade-hover)] hover:text-[var(--ink)]"
                          : "bg-[var(--shade)] hover:bg-[var(--shade-hover)] hover:text-[var(--ink)]"
                      }`}
                      onClick={() => runHistorySearch(kw)}
                    >
                      <span className="max-w-[160px] truncate">{kw}</span>
                      <button
                        type="button"
                        className="w-4 h-4 rounded-full flex items-center justify-center opacity-60 hover:opacity-100 hover:bg-[var(--shade-strong)]"
                        title={tr("删除记录", "Remove")}
                        onClick={(e) => {
                          e.stopPropagation();
                          removeBiliHistory(kw);
                        }}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {space && (
              <>
                <div className={`flex items-center gap-3 px-3.5 py-3 rounded-xl ${isLiquid ? "bg-[var(--shade)] border border-[var(--line)]" : "bg-white/[0.03] border border-white/[0.05]"}`}>
                  <CoverImg
                    src={space.face}
                    seed={space.name}
                    className="w-14 h-14 rounded-full shrink-0"
                    iconSize={18}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14.5px] font-bold text-[var(--ink)] truncate flex items-center gap-2">
                      <Tv size={13} className="text-[#fb7299] shrink-0" />
                      {space.name}
                    </div>
                    <div className="text-[11.5px] text-[var(--ink-2)] flex items-center gap-1.5 mt-0.5">
                      <Users size={10} />
                      {space.mid === "fav"
                        ? tr(
                            `共 ${space.total} 个视频`,
                            `${space.total} ${space.total === 1 ? "video" : "videos"}`,
                          )
                        : tr(
                            `${space.fans} · 共 ${space.total} 个视频`,
                            `${space.fans} · ${space.total} ${space.total === 1 ? "video" : "videos"}`,
                          )}
                    </div>
                  </div>
                  {!selMode && space.mid !== "fav" && (
                    <button
                      className={`btn-ghost h-8 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap ${
                        spaceFollowed ? "text-[#fb7299]" : ""
                      }`}
                      onClick={() =>
                        biliToggleFollow({
                          mid: space.mid,
                          name: space.name,
                          face: space.face,
                        })
                      }
                      title={
                        spaceFollowed
                          ? tr("取消收藏该 UP 主", "Unfollow creator")
                          : tr("收藏该 UP 主（显示在顶部横排）", "Follow creator (pins to top bar)")
                      }
                    >
                      <Star size={12} className={spaceFollowed ? "fill-current" : ""} />
                      {spaceFollowed ? tr("已收藏", "Following") : tr("收藏UP主", "Follow")}
                    </button>
                  )}
                  {!selMode && (
                    <button
                      className="btn-ghost h-8 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                      onClick={() => {
                        setSelMode(true);
                        setSelKeys(new Set());
                      }}
                    >
                      <Square size={12} /> {tr("多选", "Select")}
                    </button>
                  )}
                  <button
                    className="btn-ghost h-8 px-3 text-[12px] shrink-0 whitespace-nowrap"
                    onClick={() => {
                      replaceResult(null);
                      setSelMode(false);
                    }}
                  >
                    {tr("关闭", "Close")}
                  </button>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {/* 收藏夹伪空间没有投稿排序 */}
                  {space.mid !== "fav" &&
                    ORDERS.map((o) => (
                      <button
                        key={o.key}
                        className={`h-7 px-3 rounded-full text-[11.5px] transition-colors ${
                          !space.activeCollection && space.order === o.key
                            ? "bg-[#fb7299]/15 text-[#fb7299] font-semibold"
                            : "text-[var(--ink-2)] hover:bg-[var(--shade)]"
                        }`}
                        onClick={() => changeOrder(o.key)}
                      >
                        {tr(o.zh, o.en)}
                      </button>
                    ))}
                  {space.collections.map((c) => (
                    <button
                      key={`${c.kind}-${c.id}`}
                      className={`h-7 px-3 rounded-full text-[11.5px] transition-colors max-w-[220px] truncate ${
                        space.activeCollection?.id === c.id
                          ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                          : "text-[var(--ink-2)] hover:bg-[var(--shade)]"
                      }`}
                      title={`${c.title} (${c.total})`}
                      onClick={() => openCollection(c)}
                    >
                      <ListMusic size={10} className="inline mr-1 -mt-px" />
                      {c.title}
                    </button>
                  ))}
                  {/* 多选时非 space 结果也要能进多选：video/direct 的入口在列表上方 */}
                </div>
                {space.activeCollection && (
                  <div className="text-[12px] text-[var(--ink-2)] px-1 flex items-center gap-2">
                    <span className="text-[var(--ink)] font-medium">
                      {space.activeCollection.title}
                    </span>
                    <span>
                      {tr(
                        `${space.activeCollection.total} 个视频`,
                        `${space.activeCollection.total} ${space.activeCollection.total === 1 ? "video" : "videos"}`,
                      )}
                    </span>
                    <button
                      className="text-[var(--accent)] hover:underline"
                      onClick={() => {
                        setResult((cur) =>
                          cur && cur.type === "space"
                            ? { ...cur, activeCollection: null }
                            : cur
                        );
                        setSelKeys(new Set());
                      }}
                    >
                      {tr("返回全部投稿", "Back to all uploads")}
                    </button>
                  </div>
                )}
              </>
            )}
            {searchRes && (
              <>
                <div
                  className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl ${
                    isLiquid
                      ? "bg-[var(--shade)] border border-[var(--line)]"
                      : "bg-[var(--shade)] border border-[var(--line)]"
                  }`}
                >
                  <div className="w-9 h-9 rounded-full bg-[#fb7299]/15 text-[#fb7299] flex items-center justify-center shrink-0">
                    <Search size={16} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold text-[var(--ink)] truncate">
                      {tr(`搜索「${searchRes.keyword}」`, `Search "${searchRes.keyword}"`)}
                    </div>
                    <div className="text-[11.5px] text-[var(--ink-2)] mt-0.5">
                      {tr(
                        `共 ${searchRes.total} 个视频 · 点击 UP 主名称可直达空间`,
                        `${searchRes.total} ${searchRes.total === 1 ? "video" : "videos"} · Click a creator to open their space`,
                      )}
                    </div>
                  </div>
                  {!selMode && searchRes.rows.length > 0 && (
                    <button
                      className="btn-ghost h-8 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                      onClick={() => {
                        setSelMode(true);
                        setSelKeys(new Set());
                      }}
                    >
                      <Square size={12} /> {tr("多选", "Select")}
                    </button>
                  )}
                  <button
                    className="btn-ghost h-8 px-3 text-[12px] shrink-0 whitespace-nowrap"
                    onClick={() => {
                      replaceResult(null);
                      setSelMode(false);
                    }}
                  >
                    {tr("关闭", "Close")}
                  </button>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {SEARCH_ORDERS.map((o) => (
                    <button
                      key={o.key}
                      className={`h-7 px-3 rounded-full text-[11.5px] transition-colors ${
                        searchRes.order === o.key
                          ? "bg-[#fb7299]/15 text-[#fb7299] font-semibold"
                          : "text-[var(--ink-2)] hover:bg-[var(--shade)]"
                      }`}
                      onClick={() => changeSearchOrder(o.key)}
                    >
                      {tr(o.zh, o.en)}
                    </button>
                  ))}
                </div>
                {searchRes.loadingMore && searchRes.rows.length === 0 && (
                  <div className="flex items-center justify-center gap-2 py-12 text-[12.5px] text-[var(--ink-3)]">
                    <Loader2 size={15} className="animate-spin text-[#fb7299]" />
                    <span>{tr("正在搜索 B 站视频…", "Searching Bilibili videos…")}</span>
                  </div>
                )}
                {!searchRes.loadingMore && searchRes.rows.length === 0 && (
                  <div className="text-center py-12 text-[12.5px] text-[var(--ink-3)]">
                    {tr("未找到相关 B 站视频，换个关键词试试", "No matching Bilibili videos found")}
                  </div>
                )}
              </>
            )}
            {!space && !searchRes && !selMode && visibleRows.length > 0 && (
              <div className="flex items-center justify-between px-1">
                <span className="text-[11.5px] text-[var(--ink-3)]">
                  {tr(
                    `${visibleRows.length} 个结果`,
                    `${visibleRows.length} ${visibleRows.length === 1 ? "result" : "results"}`,
                  )}
                </span>
                <button
                  className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1.5 whitespace-nowrap"
                  onClick={() => {
                    setSelMode(true);
                    setSelKeys(new Set());
                  }}
                >
                  <Square size={12} /> {tr("多选", "Select")}
                </button>
              </div>
            )}
            {!space && !searchRes && selMode && listRows.length === 0 && (
              <div className="text-[12px] text-[var(--ink-3)] text-center py-2">
                {tr("当前结果为空", "No results")}
              </div>
            )}

            <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-x-3 gap-y-4">
              {result.type === "video" && result.rows.map((r) => renderRow(r))}
              {result.type === "search" && result.rows.map((r) => renderRow(r))}
              {result.type === "direct" &&
                result.rows.map((r) => renderRow(r, { sourceId: r.sourceId }))}
              {space &&
                (space.activeCollection ? space.activeCollection.rows : space.rows).map(
                  (r) => renderRow(r)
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
                    space.activeCollection
                      ? space.activeCollection.loadingMore
                      : space.loadingMore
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
        onClick={pill.locate}
        className="fixed bottom-[92px] left-1/2 -translate-x-1/2"
      />
      {isLiquid ? (
        <div className="flex-1 min-h-0 flex flex-col pl-3 pr-2 pt-2 pb-[90px]">
          <div className="liquid-panel flex-1 min-h-0 flex flex-col overflow-hidden">
            {pageContent}
          </div>
        </div>
      ) : (
        <div className={`flex-1 min-h-0 flex flex-col ${isSkeuo ? "pb-[96px]" : "pb-[84px]"}`}>
          {pageContent}
        </div>
      )}

      {/* 右键菜单（Portal 到 body：fixed 相对视口定位） */}
      {menu &&
        createPortal(
          <div
            className="fixed z-[75] w-[215px] glass-strong rounded-xl p-1.5 shadow-2xl anim-menu"
            style={(() => {
              const p = clampMenuPos(menu.x, menu.y, 215, menu.row.mid ? 236 : 200);
              return { left: p.x, top: p.y };
            })()}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseLeave={() => setMenu(null)}
          >
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                if (menu.row.sourceId != null) {
                  playSourceId(menu.row.sourceId);
                } else {
                  const idx = visibleRows.findIndex((x) => x.rid === menu.row.rid);
                  playBilibiliList(visibleRows, idx >= 0 ? idx : 0);
                }
                setMenu(null);
              }}
            >
              <Play size={13} /> {tr("播放", "Play")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                const item = menuEntryToQueueItem(menu.row);
                if (item) playNext(item);
                setMenu(null);
              }}
            >
              <Play size={13} /> {tr("下一首播放", "Play Next")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                const item = menuEntryToQueueItem(menu.row);
                if (item) addToQueue(item);
                setMenu(null);
              }}
            >
              <Play size={13} /> {tr("加入队列", "Add to Queue")}
            </button>
            {menu.row.sourceId == null && (
              <>
                <div className="my-1 mx-2 border-t border-[var(--line)]" />
                {menu.row.mid && (!space || space.mid !== menu.row.mid) && (
                  <button
                    className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
                    onClick={() => {
                      const mid = menu.row.mid!;
                      setMenu(null);
                      openSpaceByMid(mid);
                    }}
                  >
                    <Users size={13} /> {tr("查看 UP 主空间", "Open Creator Space")}
                  </button>
                )}
                <button
                  className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
                  onClick={() => {
                    setPickerRows([menu.row]);
                    setMenu(null);
                  }}
                >
                  <ListMusic size={13} /> {tr("添加到播放列表…", "Add to Playlist…")}
                </button>
                <button
                  className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
                  onClick={() => {
                    toggleLikeOnline(toOnlineRow(menu.row));
                    setMenu(null);
                  }}
                >
                  <Heart size={13} />{" "}
                  {rowLiked(menu.row)
                    ? tr("取消喜欢", "Remove Favorite")
                    : tr("收藏到“我喜欢”", "Add to Favorites")}
                </button>
                <button
                  className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
                  onClick={() => {
                    downloadOnline(toOnlineRow(menu.row));
                    setMenu(null);
                  }}
                >
                  <ListMusic size={13} /> {tr("下载到本地", "Download to Library")}
                </button>
              </>
            )}
          </div>,
          document.body
        )}

      {/* 添加到播放列表弹窗（单行/批量共用） */}
      <BiliPlaylistPickerModal
        rows={pickerRows}
        onClose={() => setPickerRows(null)}
        toRow={toOnlineRow}
      />

      {/* B 站扫码登录弹窗 */}
      <Modal
        open={!!qr}
        onClose={() => {
          qrRunRef.current++;
          setQr(null);
        }}
        title={tr("B 站登录", "Bilibili Sign In")}
        width={300}
      >
        <div className="flex flex-col items-center gap-3 py-2">
          {qr && (
            <img
              src={qr.qr}
              alt={tr("B站登录二维码", "Bilibili QR Code")}
              className="w-[220px] h-[220px] rounded-xl bg-white p-2"
            />
          )}
          <div className="text-[12.5px] text-[var(--ink-2)] text-center leading-relaxed">
            {tr("用 ", "Scan with the ")}
            <span className="text-[#fb7299] font-medium">
              {tr("哔哩哔哩 App", "Bilibili app")}
            </span>
            {tr(" 扫码登录", "")}
            <br />
            {tr(
              "登录后可显示视频字幕（作歌词）、按收藏排序",
              "Enables video subtitles as lyrics and sorting by favorites",
            )}
          </div>
        </div>
      </Modal>
    </div>
  );

  /** 直链：入库（供 playSource 播放）+ 作为当前结果展示 */
  async function submitDirect() {
    const u = url.trim();
    if (!/^https?:\/\//.test(u)) return;
    const t = title.trim();
    try {
      const { api } = await import("../api");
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
}
