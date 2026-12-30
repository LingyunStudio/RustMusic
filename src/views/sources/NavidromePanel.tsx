import { useEffect, useMemo, useRef, useState } from "react";
import { MenuSurface } from "../../components/MenuSurface";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Check,
  Download,
  ListPlus,
  Loader2,
  LogIn,
  MoreHorizontal,
  Play,
  Search,
  Server,
} from "lucide-react";
import { api } from "../../api";
import { useStore } from "../../store";
import { capOnlineCache, pinnedIdsOf } from "../../store/onlineCache";
import { useI18n } from "../../i18n";
import { useLocatePill } from "../../hooks/useLocatePill";
import { useVirtualWindow } from "../../hooks/useVirtualWindow";
import LocateCurrentPill from "../../components/LocateCurrentPill";
import type { NdAlbum, NdSong } from "../../types";
import { clampMenuPos, fmtTime } from "../../utils";
import Modal from "../../components/Modal";
import CoverImg from "../../components/CoverImg";

const LS_SERVER = "navidrome.ui.server";
const LS_USER = "navidrome.ui.username";
const ND_PAGE_SIZE = 500;
const ND_AUTO_LOAD_CAP = 20000;

type View =
  | { page: "albums" }
  | { page: "songs" }
  | { page: "album"; id: string; name: string; artist: string }
  | { page: "search"; query: string };

/** 模块级状态快照：本组件随主视图切换（去 QQ/网易云/资料库等页面）
 *  会被整体卸载，把面板状态存在这里，重新挂载时恢复——连接状态、
 *  当前页面、列表数据、搜索词全部保留，不再闪登录页重新自动连接 */
const ndSnapshot: {
  connected: boolean;
  view: View;
  albums: NdAlbum[];
  albumSongs: NdSong[];
  allSongs: NdSong[];
  rawOffset: number;
  total: number;
  hasMore: boolean;
  loadingMore: boolean;
  seg: "albums" | "songs";
  kw: string;
  searched: boolean;
  navStack: { view: View; albumSongs: NdSong[]; kw: string; searched: boolean }[];
} = {
  connected: false,
  view: { page: "albums" },
  albums: [],
  albumSongs: [],
  allSongs: [],
  rawOffset: 0,
  total: 0,
  hasMore: false,
  loadingMore: false,
  seg: "albums",
  kw: "",
  searched: false,
  navStack: [],
};

let ndSessionGen = 0;
let ndInflightPage: Promise<NdSong[] | null> | null = null;
let ndAutoLoopRunning = false;
let ndQueuedTailId: string | null = null;
let ndSnapshotListener: (() => void) | null = null;

function notifyNdSnapshot() {
  ndSnapshotListener?.();
}

function cacheAndOptionallyAppendQueue(fresh: NdSong[], appendToActiveQueue: boolean) {
  if (!fresh.length) return;
  useStore.setState((st) => {
    const ndCache = { ...st.ndCache };
    for (const s of fresh) {
      ndCache[s.id] = {
        title: s.title,
        artist: s.artist,
        album: s.album,
        cover: s.coverUrl,
        durationMs: s.duration * 1000,
      };
    }
    const last = st.queue[st.queue.length - 1];
    const shouldAppend =
      appendToActiveQueue &&
      ndQueuedTailId !== null &&
      !!last &&
      last.kind === "navidrome" &&
      String(last.id) === ndQueuedTailId;
    const nextQueue = shouldAppend
      ? [...st.queue, ...fresh.map((s) => ({ kind: "navidrome" as const, id: s.id }))]
      : st.queue;
    if (shouldAppend) {
      ndQueuedTailId = String(fresh[fresh.length - 1].id);
    }
    const pinned = pinnedIdsOf("navidrome", { queue: nextQueue, likedOnline: st.likedOnline });
    for (const song of fresh) pinned.add(song.id);
    return {
      ndCache: capOnlineCache("nd", ndCache, st.ndCache, pinned),
      ...(shouldAppend ? { queue: nextQueue } : {}),
    };
  });
}

function fetchNextNdSongsPage(
  server: string,
  username: string,
  expectedGen: number,
  appendToActiveQueue: boolean,
): Promise<NdSong[] | null> {
  if (expectedGen !== ndSessionGen || !ndSnapshot.hasMore) {
    return Promise.resolve(null);
  }
  if (ndInflightPage) return ndInflightPage;

  const offset = ndSnapshot.rawOffset;
  ndSnapshot.loadingMore = true;
  notifyNdSnapshot();

  const p = api
    .navidromeAllSongs(server, username, offset)
    .then((r) => {
      if (expectedGen !== ndSessionGen) return null;
      const seen = new Set(ndSnapshot.allSongs.map((s) => s.id));
      const fresh = r.songs.filter((s) => !seen.has(s.id) && seen.add(s.id));
      ndSnapshot.rawOffset = offset + r.songs.length;
      if (fresh.length > 0) {
        ndSnapshot.allSongs = [...ndSnapshot.allSongs, ...fresh];
      }
      const pageHasMore =
        (r.hasMore ?? r.songs.length >= ND_PAGE_SIZE) && r.songs.length > 0 && fresh.length > 0;
      ndSnapshot.hasMore = pageHasMore;
      const nextTotal = Math.max(
        r.total || 0,
        ndSnapshot.total,
        ndSnapshot.allSongs.length,
      );
      ndSnapshot.total = pageHasMore ? Math.max(r.total || 0, ndSnapshot.total) : nextTotal;
      if (fresh.length > 0) {
        cacheAndOptionallyAppendQueue(fresh, appendToActiveQueue);
      }
      notifyNdSnapshot();
      return fresh;
    })
    .finally(() => {
      if (ndInflightPage === p) {
        ndInflightPage = null;
      }
      if (expectedGen === ndSessionGen) {
        ndSnapshot.loadingMore = false;
        notifyNdSnapshot();
      }
    });

  ndInflightPage = p;
  return p;
}

async function autoLoadRemainingNdSongs(server: string, username: string, expectedGen: number) {
  if (ndAutoLoopRunning) return;
  ndAutoLoopRunning = true;
  try {
    while (
      expectedGen === ndSessionGen &&
      ndSnapshot.connected &&
      ndSnapshot.hasMore &&
      ndSnapshot.allSongs.length < ND_AUTO_LOAD_CAP
    ) {
      const fresh = await fetchNextNdSongsPage(server, username, expectedGen, true);
      if (!fresh || fresh.length === 0) break;
    }
  } catch {
    // 网络波动时保留已加载分页与手动「加载更多」按钮，不打断已加载列表
  } finally {
    ndAutoLoopRunning = false;
    if (expectedGen === ndSessionGen) {
      ndSnapshot.loadingMore = false;
      notifyNdSnapshot();
    }
  }
}

export default function NavidromePanel() {
  const { tr } = useI18n();
  const toast = useStore((s) => s.toast);
  const playNext = useStore((s) => s.playNext);
  const addToQueue = useStore((s) => s.addToQueue);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const addOnlineToPlaylist = useStore((s) => s.addOnlineToPlaylist);
  const playlists = useStore((s) => s.playlists);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";

  const [server, setServer] = useState(localStorage.getItem(LS_SERVER) ?? "");
  const [username, setUsername] = useState(localStorage.getItem(LS_USER) ?? "");
  const [password, setPassword] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(ndSnapshot.connected);

  const [view, setView] = useState<View>(ndSnapshot.view);
  const [albums, setAlbums] = useState<NdAlbum[]>(ndSnapshot.albums);
  const [albumSongs, setAlbumSongs] = useState<NdSong[]>(ndSnapshot.albumSongs);
  const [loading, setLoading] = useState(false);
  const [seg, setSeg] = useState<"albums" | "songs">(ndSnapshot.seg);
  const [allSongs, setAllSongs] = useState<NdSong[]>(ndSnapshot.allSongs);
  const [total, setTotal] = useState(ndSnapshot.total);
  const [hasMore, setHasMore] = useState(ndSnapshot.hasMore);
  const [loadingMore, setLoadingMore] = useState(ndSnapshot.loadingMore);

  const [kw, setKw] = useState(ndSnapshot.kw);
  const [searched, setSearched] = useState(ndSnapshot.searched);

  const [menu, setMenu] = useState<{ x: number; y: number; song: NdSong } | null>(null);
  const [pickerSong, setPickerSong] = useState<NdSong | null>(null);
  const [downloading, setDownloading] = useState(false);

  // 导航栈带数据快照：goBack 时标题与列表必须一起回退，
  // 否则"专辑 A → 搜索 → 返回"会显示专辑 A 的标题配搜索结果的列表。
  // 栈数组本体存快照里，跨卸载保留
  const navStack = useRef(ndSnapshot.navStack);
  const listRef = useRef<HTMLDivElement | null>(null);
  // 请求代次：新导航（开专辑/搜索/加载更多）使在途旧响应全部作废，
  // 防止慢的旧响应后到覆盖新结果
  const reqGen = useRef(0);

  // 仅在关联状态变化时同步进模块级快照（避免每次滚动/重渲染空跑 effect）
  useEffect(() => {
    ndSnapshot.connected = connected;
    ndSnapshot.view = view;
    ndSnapshot.albums = albums;
    ndSnapshot.albumSongs = albumSongs;
    ndSnapshot.seg = seg;
    ndSnapshot.kw = kw;
    ndSnapshot.searched = searched;
  }, [connected, view, albums, albumSongs, seg, kw, searched]);

  useEffect(() => {
    const syncFromSnapshot = () => {
      setAllSongs(ndSnapshot.allSongs);
      setTotal(ndSnapshot.total);
      setHasMore(ndSnapshot.hasMore);
      setLoadingMore(ndSnapshot.loadingMore);
    };
    ndSnapshotListener = syncFromSnapshot;
    syncFromSnapshot();
    return () => {
      if (ndSnapshotListener === syncFromSnapshot) {
        ndSnapshotListener = null;
      }
    };
  }, []);

  const applyFirstSongsPage = (
    srv: string,
    usr: string,
    gen: number,
    r: { songs: NdSong[]; total: number; hasMore?: boolean },
  ) => {
    const pageHasMore = (r.hasMore ?? r.songs.length >= ND_PAGE_SIZE) && r.songs.length > 0;
    ndSnapshot.allSongs = r.songs;
    ndSnapshot.rawOffset = r.songs.length;
    ndSnapshot.hasMore = pageHasMore;
    ndSnapshot.total = pageHasMore ? r.total || 0 : Math.max(r.total || 0, r.songs.length);
    ndSnapshot.connected = true;
    notifyNdSnapshot();
    if (pageHasMore) {
      void autoLoadRemainingNdSongs(srv, usr, gen);
    }
  };

  useEffect(() => {
    // 快照恢复了完整状态（连接过且有数据）：直接沿用，若后台自动拉取未完则继续补齐
    if (ndSnapshot.connected && (albums.length || ndSnapshot.allSongs.length)) {
      if (ndSnapshot.hasMore && ndSnapshot.allSongs.length < ND_AUTO_LOAD_CAP && server && username) {
        void autoLoadRemainingNdSongs(server, username, ndSessionGen);
      }
      return;
    }
    // 首次打开：用已保存的连接信息自动连接并拉取专辑列表
    if (!server || !username) return;
    let dead = false;
    const gen = ++ndSessionGen;
    (async () => {
      setLoading(true);
      try {
        const list = await api.navidromeAlbums(server, username);
        if (!dead && gen === ndSessionGen) {
          setAlbums(list);
          setConnected(true);
          const r = await api.navidromeAllSongs(server, username, 0);
          if (!dead && gen === ndSessionGen) {
            applyFirstSongsPage(server, username, gen, r);
          }
        }
      } catch {
        /* 未连接或失效：保持连接表单 */
      } finally {
        if (!dead) setLoading(false);
      }
    })();
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async () => {
    if (!server.trim() || !username.trim() || !password) {
      toast(
        tr(
          "服务器地址、用户名、密码均不能为空",
          "Server URL, username, and password are all required",
        ),
        "error",
      );
      return;
    }
    setConnecting(true);
    const srv = server.trim();
    const usr = username.trim();
    const gen = ++ndSessionGen;
    ndQueuedTailId = null;
    try {
      await api.navidromeSave(srv, usr, password);
      const list = await api.navidromeAlbums(srv, usr);
      if (gen !== ndSessionGen) return;
      localStorage.setItem(LS_SERVER, srv);
      localStorage.setItem(LS_USER, usr);
      setServer(srv);
      setAlbums(list);
      setConnected(true);
      ndSnapshot.connected = true;
      try {
        const r = await api.navidromeAllSongs(srv, usr, 0);
        if (gen === ndSessionGen) {
          applyFirstSongsPage(srv, usr, gen, r);
        }
      } catch {
        /* 全曲库拉取失败不阻塞连接 */
      }
      setPassword("");
      setView({ page: "albums" });
      toast(tr("Navidrome 已连接", "Connected to Navidrome"), "success");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setConnecting(false);
    }
  };

  const forget = async () => {
    ndSessionGen++;
    ndInflightPage = null;
    ndQueuedTailId = null;
    try {
      await api.navidromeForget(server, username);
    } catch {
      /* 凭据可能已不存在 */
    }
    localStorage.removeItem(LS_SERVER);
    localStorage.removeItem(LS_USER);
    reqGen.current++;
    ndSnapshot.connected = false;
    ndSnapshot.albums = [];
    ndSnapshot.albumSongs = [];
    ndSnapshot.allSongs = [];
    ndSnapshot.rawOffset = 0;
    ndSnapshot.total = 0;
    ndSnapshot.hasMore = false;
    ndSnapshot.loadingMore = false;
    setServer("");
    setUsername("");
    setConnected(false);
    setAlbums([]);
    setAlbumSongs([]);
    setAllSongs([]);
    setTotal(0);
    setHasMore(false);
    setLoadingMore(false);
    setKw("");
    setSearched(false);
    setSeg("albums");
    navStack.current.length = 0; // 保持与 ndSnapshot.navStack 同引用并清空
    setView({ page: "albums" });
    toast(tr("已断开并清除保存的密码", "Disconnected and cleared saved password"), "success");
  };

  const playSong = (s: NdSong, list?: NdSong[]) => {
    if (!server || !username) return;
    const isAllSongs = list === allSongs;
    const sourceList = isAllSongs ? ndSnapshot.allSongs : list;
    const queueList = sourceList && sourceList.length > 0 ? sourceList : [s];
    const idx = Math.max(0, queueList.findIndex((x) => x.id === s.id));
    useStore.getState().playNdList(queueList, idx);
    if (isAllSongs && queueList.length > 0) {
      const tailId = String(queueList[queueList.length - 1].id);
      ndQueuedTailId = tailId;
      registerQueueExtender(tailId);
    } else {
      ndQueuedTailId = null;
    }
  };

  const queueItemOf = (s: NdSong) => {
    useStore.setState((st) => ({
      ndCache: {
        ...st.ndCache,
        [s.id]: {
          title: s.title,
          artist: s.artist,
          album: s.album,
          cover: s.coverUrl,
          durationMs: s.duration * 1000,
        },
      },
    }));
    return { kind: "navidrome" as const, id: s.id };
  };

  const likeRowOf = (s: NdSong) => ({
    kind: "navidrome",
    id: s.id,
    name: s.title,
    artist: s.artist,
    album: s.album,
    cover: s.coverUrl,
    durationMs: s.duration * 1000,
    mediaMid: "",
    vip: false,
  });

  const openAlbum = async (a: NdAlbum) => {
    navStack.current.push({ view, albumSongs, kw, searched });
    const gen = ++reqGen.current;
    setLoading(true);
    try {
      const r = await api.navidromeAlbumSongs(server, username, a.id);
      if (gen !== reqGen.current) return;
      setAlbumSongs(r.songs);
      setView({ page: "album", id: a.id, name: r.name, artist: r.artist });
    } catch (e) {
      if (gen === reqGen.current) toast(String(e), "error");
    } finally {
      if (gen === reqGen.current) setLoading(false);
    }
  };

  const submitSearch = async () => {
    const q = kw.trim();
    if (!q) return;
    navStack.current.push({ view, albumSongs, kw, searched });
    const gen = ++reqGen.current;
    setLoading(true);
    try {
      const r = await api.navidromeSearch(server, username, q);
      if (gen !== reqGen.current) return;
      setAlbumSongs(r);
      setView({ page: "search", query: q });
      setSearched(true);
    } catch (e) {
      if (gen === reqGen.current) toast(String(e), "error");
    } finally {
      if (gen === reqGen.current) setLoading(false);
    }
  };

  const loadMoreSongs = async (): Promise<NdSong[] | null> => {
    if (!ndSnapshot.hasMore) return null;
    try {
      return await fetchNextNdSongsPage(server, username, ndSessionGen, true);
    } catch (e) {
      toast(String(e), "error");
      return null;
    }
  };

  const goBack = () => {
    const prev = navStack.current.pop();
    if (!prev) return;
    reqGen.current++; // 作废在途响应
    setAlbumSongs(prev.albumSongs);
    setKw(prev.kw);
    setSearched(prev.searched);
    setView(prev.view);
  };

  const downloadSong = (s: NdSong) => {
    void useStore.getState().downloadOnline(likeRowOf(s));
  };

  const rows = useMemo(
    () => albumSongs.map((s, i) => ({ s, i })),
    [albumSongs]
  );

  // 「回到当前歌曲」药丸 + 队列自动续页（Navidrome 全部歌曲列表）
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onFocusSearch = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("rm:focus-search", onFocusSearch);
    return () => window.removeEventListener("rm:focus-search", onFocusSearch);
  }, []);
  // “歌曲”页窗口化（此前全量渲染，大曲库 Navidrome DOM 行数线性增长）。
  // 与 scrollRef 共指同一容器：ref 合并挂载 + 滚动事件双订阅
  const ND_ROW_H = 56;
  const songsWin = useVirtualWindow(allSongs.length, ND_ROW_H);
  const current = useStore((s) => s.current);
  // 当前播放曲在歌曲页列表中的下标（数学定位：虚拟窗口化后元素不常驻
  // DOM，元素版 querySelector 定位失效）
  const currentSongIdx = useMemo(() => {
    if (current?.kind !== "navidrome" || current.qid == null) return -1;
    return allSongs.findIndex((s) => s.id === current.qid);
  }, [allSongs, current]);
  const activePillIdx = useMemo(() => {
    if (current?.kind !== "navidrome" || current.qid == null) return -1;
    if (view.page === "songs") return currentSongIdx;
    if (view.page === "album" || view.page === "search") {
      return rows.findIndex((r) => r.s.id === current.qid);
    }
    return -1;
  }, [current, view.page, currentSongIdx, rows]);
  const pill = useLocatePill({
    containerRef: scrollRef,
    rowHeight: ND_ROW_H,
    currentIndex: activePillIdx,
  });
  const allSongsLenRef = useRef(allSongs.length);
  allSongsLenRef.current = allSongs.length;
  const locatedRef = useRef(false);

  // 首页歌曲加载完成后：正在播放的 Navidrome 歌曲若在列表中，定位到它
  useEffect(() => {
    if (locatedRef.current || !allSongsLenRef.current) return;
    locatedRef.current = true;
    requestAnimationFrame(() => {
      if (currentSongIdx >= 0) songsWin.scrollToIndex(currentSongIdx);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allSongs.length]);

  const registerQueueExtender = (initialTail: string) => {
    const boundGen = ndSessionGen;
    ndQueuedTailId = initialTail;
    useStore.getState().setQueueExtender(async () => {
      if (boundGen !== ndSessionGen) return null;
      const st = useStore.getState();
      const last = st.queue[st.queue.length - 1];
      if (!last || last.kind !== "navidrome" || !ndQueuedTailId || String(last.id) !== ndQueuedTailId) {
        return null; // 队列尾部已变：上下文过期
      }
      if (!ndSnapshot.hasMore) return null;
      const fresh = await fetchNextNdSongsPage(server, username, boundGen, false);
      if (st.queueExtender !== useStore.getState().queueExtender) return null;
      if (!fresh?.length) return null;
      ndQueuedTailId = String(fresh[fresh.length - 1].id);
      return fresh.map((s) => ({ kind: "navidrome" as const, id: s.id }));
    });
  };

  const inputClass = isLiquid
    ? "w-full h-10 rounded-xl liquid-input px-3.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
    : "w-full h-10 rounded-xl bg-[var(--shade)] border border-[var(--line)] px-3.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)]";

  const searchInputClass = isLiquid
    ? "w-full h-10 rounded-xl liquid-input pl-9 pr-3 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
    : "w-full h-10 rounded-xl bg-[var(--shade)] border border-[var(--line)] pl-9 pr-3 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)]";

  const serverIconStyle = isLiquid
    ? { background: "var(--shade)", border: "1px solid var(--line)" }
    : { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.06)" };

  return (
    <div className="h-full flex flex-col min-h-0" ref={listRef}>
      <LocateCurrentPill
        show={pill.show}
        atTop={pill.atTop}
        atBottom={pill.atBottom}
        onTop={pill.toTop}
        onClick={pill.locate}
        onBottom={pill.toBottom}
        className="fixed inset-x-0 bottom-[92px]"
      />
      {!connected ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <div
            className="w-16 h-16 rounded-2xl flex items-center justify-center"
            style={serverIconStyle}
          >
            <Server size={26} className="text-[var(--ink-3)]" />
          </div>
          <div className="text-[13.5px] text-[var(--ink-2)]">
            {tr("连接你的 Navidrome 服务器", "Connect to Your Navidrome Server")}
          </div>
          <div className="flex flex-col gap-2.5 w-[360px]">
            <input
              type="text"
              value={server}
              onChange={(e) => setServer(e.target.value)}
              placeholder={tr(
                "服务器地址（如 music.example.com 或 192.168.1.10:4533）",
                "Server URL (e.g. music.example.com or 192.168.1.10:4533)",
              )}
              className={inputClass}
            />
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={tr("用户名", "Username")}
              className={inputClass}
            />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && connect()}
              placeholder={tr("密码（保存在系统凭据管理器）", "Password (stored in OS credential manager)")}
              className={inputClass}
            />
            <button className="btn-primary h-10" onClick={connect} disabled={connecting}>
              {connecting ? <Loader2 size={14} className="animate-spin" /> : <LogIn size={14} />}
              {tr("连接", "Connect")}
            </button>
          </div>
          <div className="text-[11px] text-[var(--ink-3)] max-w-[360px] text-center leading-relaxed">
            {tr(
              "兼容 Navidrome 及所有 Subsonic API 服务器。密码仅保存在本机系统凭据管理器中（Windows 凭据管理器 / Linux Secret Service），不上传、不落明文。",
              "Compatible with Navidrome and Subsonic API servers. Passwords are stored locally in your OS credential store (Windows Credential Manager / Linux Secret Service) and never saved in plaintext.",
            )}
          </div>
        </div>
      ) : (
        <>
          {/* 头部：标题 + 搜索 + 断开 */}
          <div className="flex items-center gap-2.5 mb-3 shrink-0">
            {navStack.current.length > 0 && (
              <button
                className="btn-ghost w-10 h-10 shrink-0"
                onClick={goBack}
                title={tr("返回上一页", "Back")}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <span className="text-[12.5px] text-[var(--ink-2)] truncate max-w-[220px]" title={`${server} · ${username}`}>
              <Server size={13} className="inline mr-1.5 -mt-0.5" />
              {view.page === "album"
                ? view.name
                : view.page === "search"
                  ? tr(`搜索：${view.query}`, `Search: ${view.query}`)
                  : tr(`专辑库 · ${username}`, `Albums · ${username}`)}
            </span>
            <div className="relative flex-1 max-w-[380px] ml-auto">
              <Search
                size={14}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--ink-3)]"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={kw}
                onChange={(e) => setKw(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && submitSearch()}
                placeholder={tr("搜索服务器曲库…", "Search server library…")}
                className={searchInputClass}
              />
            </div>
            <button className="btn-primary h-10 shrink-0 whitespace-nowrap" onClick={submitSearch} disabled={loading}>
              {loading ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
              {tr("搜索", "Search")}
            </button>
            <button
              className="btn-secondary h-9 !px-3 text-[12px] shrink-0 whitespace-nowrap"
              onClick={forget}
              title={tr("断开并清除保存的密码", "Disconnect and clear saved password")}
            >
              {tr("断开", "Disconnect")}
            </button>
          </div>

          {/* 分段：专辑 / 歌曲 */}
          <div className="flex items-center gap-1.5 mb-3 shrink-0">
            {(
              [
                ["albums", tr(`专辑 (${albums.length})`, `Albums (${albums.length})`)],
                [
                  "songs",
                  (() => {
                    const countLabel =
                      total > allSongs.length
                        ? hasMore && loadingMore
                          ? `${allSongs.length}/${total}`
                          : `${total}`
                        : hasMore
                          ? `${allSongs.length}+`
                          : `${total || allSongs.length}`;
                    return tr(`歌曲 (${countLabel})`, `Songs (${countLabel})`);
                  })(),
                ],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => {
                  setSeg(k);
                  setView({ page: k });
                  navStack.current.length = 0;
                }}
                className={`px-3.5 py-1.5 rounded-full text-[12px] transition-colors ${
                  seg === k
                    ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                    : "text-[var(--ink-2)] hover:bg-[var(--shade-hover)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* 内容区 */}
          <div
            ref={(el) => {
              scrollRef.current = el;
              songsWin.containerRef.current = el;
            }}
            onScroll={songsWin.onScroll}
            className="flex-1 min-h-0 overflow-y-auto pb-4"
            style={isSkeuo ? undefined : { scrollbarWidth: "thin" }}
          >
            {loading && !(view.page === "songs" && allSongs.length > 0) && (
              <div className="flex items-center justify-center gap-2.5 text-[var(--ink-3)] text-[13px] pt-16">
                <Loader2 size={15} className="animate-spin" />
                {tr("加载中…", "Loading…")}
              </div>
            )}
            {view.page === "songs" && (!loading || allSongs.length > 0) && (
              <>
                <div className="pb-4">
                  <div style={{ height: songsWin.start * ND_ROW_H }} aria-hidden />
                  {allSongs.slice(songsWin.start, songsWin.end).map((s, k) => {
                    return (
                    <div
                      key={s.id}
                      data-now-playing={
                        current?.kind === "navidrome" && current.qid === s.id ? "1" : undefined
                      }
                      className="group grid grid-cols-[36px_minmax(0,1fr)_160px_70px_120px] items-center gap-4 h-[56px] px-3 rounded-[13px] hover:bg-[var(--shade-hover)] transition-colors"
                      onDoubleClick={() => playSong(s, allSongs)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({ x: e.clientX, y: e.clientY, song: s });
                      }}
                    >
                      <button
                        className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--ink-3)] group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-on)] transition-colors"
                        onClick={() => playSong(s, allSongs)}
                        title={tr("播放", "Play")}
                      >
                        <Play size={14} className="fill-current ml-px" />
                      </button>
                      <div className="min-w-0">
                        <div className="text-[13.5px] text-[var(--ink)] truncate">{s.title}</div>
                        <div className="text-[11.5px] text-[var(--ink-3)] truncate">{s.artist}</div>
                      </div>
                      <div className="text-[12.5px] text-[var(--ink-3)] truncate">{s.album}</div>
                      <div className="text-[12.5px] text-[var(--ink-2)] tabular-nums text-right">
                        {fmtTime(s.duration * 1000)}
                      </div>
                      <div className="flex items-center justify-end gap-1 pr-1">
                        <button
                          className="btn-ghost w-8 h-8"
                          onClick={() => downloadSong(s)}
                          title={tr("下载到资料库", "Download to Library")}
                        >
                          <Download size={14} />
                        </button>
                        <button
                          className="btn-ghost w-8 h-8"
                          onClick={(ev) => {
                            const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
                            setMenu({ x: r.right - 215, y: r.bottom + 4, song: s });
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
                  })}
                  <div
                    style={{
                      height:
                        Math.max(0, allSongs.length - songsWin.end) * ND_ROW_H,
                    }}
                    aria-hidden
                  />
                  {hasMore && (
                    <div className="flex justify-center pt-2 pb-4">
                      {loadingMore ? (
                        <div className="inline-flex items-center gap-2 text-[12px] text-[var(--ink-3)] py-1.5 px-4">
                          <Loader2 size={13} className="animate-spin" />
                          {total > allSongs.length
                            ? tr(
                                `正在加载曲库（${allSongs.length}/${total}）…`,
                                `Loading library (${allSongs.length}/${total})…`
                              )
                            : tr(
                                `正在加载曲库（已加载 ${allSongs.length} 首）…`,
                                `Loading library (${allSongs.length} loaded)…`
                              )}
                        </div>
                      ) : (
                        <button className="btn-secondary !py-1.5 !px-4" onClick={() => void loadMoreSongs()}>
                          {total > allSongs.length
                            ? tr(
                                `加载更多（${allSongs.length}/${total}）`,
                                `Load More (${allSongs.length}/${total})`
                              )
                            : tr(
                                `加载更多（已加载 ${allSongs.length} 首）`,
                                `Load More (${allSongs.length} loaded)`
                              )}
                        </button>
                      )}
                    </div>
                  )}
                  {!allSongs.length && (
                    <div className="text-center text-[var(--ink-3)] text-[13px] pt-10">
                      {tr("服务器曲库为空", "Server library is empty")}
                    </div>
                  )}
                </div>
              </>
            )}
            {!loading && view.page === "albums" && (
              <div className="grid grid-cols-4 gap-3.5 pb-4">
                {albums.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => openAlbum(a)}
                    className="text-left group"
                    title={`${a.name} · ${a.artist}`}
                  >
                    <div className="aspect-square rounded-xl overflow-hidden mb-2 bg-[var(--shade)]">
                      {a.coverUrl ? (
                        <CoverImg
                          src={a.coverUrl}
                          seed={a.name}
                          className="w-full h-full group-hover:scale-[1.04] transition-transform duration-200"
                          iconSize={22}
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Server size={22} className="text-[var(--ink-3)]" />
                        </div>
                      )}
                    </div>
                    <div className="text-[13px] text-[var(--ink)] truncate font-medium">{a.name}</div>
                    <div className="text-[11.5px] text-[var(--ink-3)] truncate">
                      {a.artist} · {tr(`${a.songCount} 首`, `${a.songCount} ${a.songCount === 1 ? "song" : "songs"}`)}
                    </div>
                  </button>
                ))}
                {!albums.length && (
                  <div className="col-span-4 text-center text-[var(--ink-3)] text-[13px] pt-10">
                    {tr("服务器曲库为空", "Server library is empty")}
                  </div>
                )}
              </div>
            )}
            {/* 专辑详情 / 搜索结果共用此块 */}
            {!loading && (view.page === "album" || view.page === "search") && (
              <>
                {view.page === "album" && (
                  <div className="flex items-end gap-4 mb-4">
                    <div className="text-[22px] font-extrabold text-[var(--ink)]">{view.name}</div>
                    <div className="text-[12.5px] text-[var(--ink-3)] pb-1">
                      {view.artist} · {tr(`${rows.length} 首`, `${rows.length} ${rows.length === 1 ? "song" : "songs"}`)}
                    </div>
                  </div>
                )}
                <div className="pb-4">
                  {rows.map(({ s }) => (
                    <div
                      key={s.id}
                      data-now-playing={
                        current?.kind === "navidrome" && current.qid === s.id ? "1" : undefined
                      }
                      className="group grid grid-cols-[36px_minmax(0,1fr)_160px_70px_120px] items-center gap-4 h-[56px] px-3 rounded-[13px] hover:bg-[var(--shade-hover)] transition-colors"
                      onDoubleClick={() => playSong(s, albumSongs)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({ x: e.clientX, y: e.clientY, song: s });
                      }}
                    >
                      <button
                        className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--ink-3)] group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-on)] transition-colors"
                        onClick={() => playSong(s, albumSongs)}
                        title={tr("播放", "Play")}
                      >
                        <Play size={14} className="fill-current ml-px" />
                      </button>
                      <div className="min-w-0">
                        <div className="text-[13.5px] text-[var(--ink)] truncate">{s.title}</div>
                        <div className="text-[11.5px] text-[var(--ink-3)] truncate">{s.artist}</div>
                      </div>
                      <div className="text-[12.5px] text-[var(--ink-3)] truncate">{s.album}</div>
                      <div className="text-[12.5px] text-[var(--ink-2)] tabular-nums text-right">
                        {fmtTime(s.duration * 1000)}
                      </div>
                      <div className="flex items-center justify-end gap-1 pr-1">
                        <button
                          className="btn-ghost w-8 h-8"
                          onClick={() => downloadSong(s)}
                          title={tr("下载到资料库", "Download to Library")}
                        >
                          <Download size={14} />
                        </button>
                        <button
                          className="btn-ghost w-8 h-8"
                          onClick={(ev) => {
                            const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
                            setMenu({ x: r.right - 215, y: r.bottom + 4, song: s });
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
                  ))}
                  {!rows.length && (
                    <div className="text-center text-[var(--ink-3)] text-[13px] pt-10">
                      {view.page === "search" && searched
                        ? tr("没有找到相关歌曲", "No matching tracks found")
                        : tr("专辑暂无曲目", "No tracks in this album")}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </>
      )}

      {/* 右键菜单 */}
      {menu &&
        createPortal(
          <MenuSurface
            className="fixed z-[75] w-[215px] glass-strong rounded-xl p-1.5 shadow-2xl anim-menu"
            style={(() => {
              const p = clampMenuPos(menu.x, menu.y, 215, 220);
              return { left: p.x, top: p.y };
            })()}
            onMouseDown={(e) => e.stopPropagation()}
            onDismiss={() => setMenu(null)}
          >
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                playSong(menu.song, view.page === "songs" ? allSongs : albumSongs);
                setMenu(null);
              }}
            >
              <Play size={13} /> {tr("播放", "Play")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                playNext(queueItemOf(menu.song));
                setMenu(null);
              }}
            >
              <ListPlus size={13} /> {tr("下一首播放", "Play Next")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                addToQueue(queueItemOf(menu.song));
                setMenu(null);
              }}
            >
              <ListPlus size={13} /> {tr("加入队列", "Add to Queue")}
            </button>
            <div className="my-1 mx-2 border-t border-[var(--line)]" />
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                toggleLikeOnline(likeRowOf(menu.song));
                setMenu(null);
              }}
            >
              <Check size={13} /> {tr("收藏到“我喜欢”", "Add to Favorites")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                setPickerSong(menu.song);
                setMenu(null);
              }}
            >
              <ListPlus size={13} /> {tr("添加到播放列表…", "Add to Playlist…")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                downloadSong(menu.song);
                setMenu(null);
              }}
            >
              <Download size={13} /> {tr("下载到资料库", "Download to Library")}
            </button>
          </MenuSurface>,
          document.body
        )}

      {/* 添加到播放列表 */}
      {pickerSong && (
        <Modal open onClose={() => setPickerSong(null)} title={tr("添加到播放列表", "Add to Playlist")} width={380}>
          <div className="flex flex-col gap-1.5 max-h-[260px] overflow-y-auto">
            {playlists.map((p) => (
              <button
                key={p.id}
                className="h-10 px-3 rounded-lg text-left text-[13px] text-[var(--ink)] hover:bg-[var(--shade)] flex items-center justify-between transition-colors"
                onClick={async () => {
                  await addOnlineToPlaylist(p.id, likeRowOf(pickerSong));
                  setPickerSong(null);
                }}
              >
                <span className="truncate">{p.name}</span>
                <span className="text-[11px] text-[var(--ink-2)]">
                  {tr(`${p.entryCount ?? p.entries.length} 首`, `${p.entryCount ?? p.entries.length} ${(p.entryCount ?? p.entries.length) === 1 ? "track" : "tracks"}`)}
                </span>
              </button>
            ))}
            {!playlists.length && (
              <div className="text-[12.5px] text-[var(--ink-2)] py-2">
                {tr("还没有播放列表，请先在侧边栏创建", "No playlists yet. Create one in the sidebar first.")}
              </div>
            )}
          </div>
          <div className="flex justify-end mt-2">
            <button className="btn-secondary" onClick={() => setPickerSong(null)}>
              {tr("关闭", "Close")}
            </button>
          </div>
        </Modal>
      )}

      {/* 下载中提示 */}
      {downloading && (
        <div className="fixed bottom-24 right-8 z-[70]">
          <span className="chip text-[var(--ink-2)]" style={{ background: "var(--shade-strong)" }}>
            <Loader2 size={12} className="animate-spin" />
            {tr("正在下载…", "Downloading…")}
          </span>
        </div>
      )}
    </div>
  );
}
