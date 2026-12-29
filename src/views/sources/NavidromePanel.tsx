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
  total: number;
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
  total: 0,
  seg: "albums",
  kw: "",
  searched: false,
  navStack: [],
};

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
    ndSnapshot.allSongs = allSongs;
    ndSnapshot.total = total;
    ndSnapshot.seg = seg;
    ndSnapshot.kw = kw;
    ndSnapshot.searched = searched;
  }, [connected, view, albums, albumSongs, allSongs, total, seg, kw, searched]);

  useEffect(() => {
    // 快照恢复了完整状态（连接过且有数据）：直接沿用，不重新连接拉取
    if (ndSnapshot.connected && albums.length) return;
    // 首次打开：用已保存的连接信息自动连接并拉取专辑列表
    if (!server || !username) return;
    let dead = false;
    (async () => {
      setLoading(true);
      try {
        const list = await api.navidromeAlbums(server, username);
        if (!dead) {
          setAlbums(list);
          setConnected(true);
          const r = await api.navidromeAllSongs(server, username, 0);
          if (!dead) {
            setAllSongs(r.songs);
            setTotal(r.total);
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
    try {
      await api.navidromeSave(server.trim(), username.trim(), password);
      const list = await api.navidromeAlbums(server.trim(), username.trim());
      localStorage.setItem(LS_SERVER, server.trim());
      localStorage.setItem(LS_USER, username.trim());
      setServer(server.trim());
      setAlbums(list);
      setConnected(true);
      try {
        const r = await api.navidromeAllSongs(server.trim(), username.trim(), 0);
        setAllSongs(r.songs);
        setTotal(r.total);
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
    try {
      await api.navidromeForget(server, username);
    } catch {
      /* 凭据可能已不存在 */
    }
    localStorage.removeItem(LS_SERVER);
    localStorage.removeItem(LS_USER);
    reqGen.current++;
    setServer("");
    setUsername("");
    setConnected(false);
    setAlbums([]);
    setAlbumSongs([]);
    setAllSongs([]);
    setTotal(0);
    setKw("");
    setSearched(false);
    setSeg("albums");
    navStack.current.length = 0; // 保持与 ndSnapshot.navStack 同引用并清空
    setView({ page: "albums" });
    toast(tr("已断开并清除保存的密码", "Disconnected and cleared saved password"), "success");
  };

  const playSong = (s: NdSong, list?: NdSong[]) => {
    if (!server || !username) return;
    const queueList = list && list.length > 0 ? list : [s];
    const idx = Math.max(0, queueList.findIndex((x) => x.id === s.id));
    useStore.getState().playNdList(queueList, idx);
    if (queueList === allSongs && allSongs.length > 0) {
      registerQueueExtender(String(allSongs[allSongs.length - 1].id));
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
    if (loading) return null;
    const gen = ++reqGen.current;
    setLoading(true);
    try {
      const r = await api.navidromeAllSongs(server, username, allSongs.length);
      if (gen !== reqGen.current) return null;
      setAllSongs((prev) => [...prev, ...r.songs]);
      setTotal(r.total);
      return r.songs;
    } catch (e) {
      if (gen === reqGen.current) toast(String(e), "error");
    } finally {
      if (gen === reqGen.current) setLoading(false);
    }
    return null;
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

  const registerQueueExtender = (expectedTail: string) => {
    let tail = expectedTail;
    let offset = allSongs.length;
    let count = total;
    const seen = new Set(allSongs.map(s => s.id));
    useStore.getState().setQueueExtender(async () => {
      const st = useStore.getState();
      const last = st.queue[st.queue.length - 1];
      if (!last || last.kind !== "navidrome" || String(last.id) !== tail) {
        return null; // 队列尾部已变：上下文过期
      }
      if (offset >= count) return null;
      const page = await api.navidromeAllSongs(server, username, offset);
      if (st.queueExtender !== useStore.getState().queueExtender) return null;
      count = page.total;
      offset += page.songs.length;
      const fresh = page.songs.filter(song => !seen.has(song.id) && seen.add(song.id));
      if (!fresh.length) return null;
      tail = String(fresh[fresh.length - 1].id);
      useStore.setState(st => {
        const ndCache = { ...st.ndCache };
        for (const s of fresh) ndCache[s.id] = {
          title: s.title, artist: s.artist, album: s.album, cover: s.coverUrl, durationMs: s.duration * 1000,
        };
        const pinned = pinnedIdsOf("navidrome", st);
        for (const song of fresh) pinned.add(song.id);
        return { ndCache: capOnlineCache("nd", ndCache, st.ndCache, pinned) };
      });
      return fresh.map(s => ({ kind: "navidrome" as const, id: s.id }));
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
                ["songs", tr(`歌曲 (${total || allSongs.length})`, `Songs (${total || allSongs.length})`)],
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
                      onDoubleClick={() => {
                        // 整表入队从该行开播（与其它列表一致）：播到最后一条时
                        // 由 queueExtender 自动加载更多并追加，无缝继续
                        const idx = allSongs.findIndex((x) => x.id === s.id);
                        useStore.getState().playNdList(allSongs, idx >= 0 ? idx : 0);
                        registerQueueExtender(String(allSongs[allSongs.length - 1].id));
                      }}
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
                  {allSongs.length < total && (
                    <div className="flex justify-center pt-2 pb-4">
                      <button className="btn-secondary !py-1.5 !px-4" onClick={loadMoreSongs}>
                        {loading ? <Loader2 size={13} className="animate-spin" /> : null}
                        {tr(`加载更多（${allSongs.length}/${total}）`, `Load More (${allSongs.length}/${total})`)}
                      </button>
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
