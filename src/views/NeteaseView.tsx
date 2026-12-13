import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Cloud,
  Disc3,
  FileText,
  Home,
  ListChecks,
  ListMusic,
  ListPlus,
  LogOut,
  MoreHorizontal,
  Music2,
  Play,
  Search,
  ShieldCheck,
  Loader2,
  Shuffle,
  User,
  X,
  Download,
  History,
} from "lucide-react";
import { useStore } from "../store";
import { capOnlineCache, pinnedIdsOf } from "../store/onlineCache";
import { useI18n } from "../i18n";
import { api } from "../api";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import { useLocatePill } from "../hooks/useLocatePill";
import LocateCurrentPill from "../components/LocateCurrentPill";
import CoverImg from "../components/CoverImg";
import type {
  NeteaseTrack,
  OnlineAlbumItem,
  OnlineArtistItem,
  OnlineNavSnapshot,
  OnlinePlaylistItem,
  OnlineRecState,
  OnlineSearchCategory,
  OnlineSuggestItem,
  QqSong,
  QueueItem,
} from "../types";
import { fmtTime } from "../utils";
import { ImportPlaylistModal } from "./online/ImportPlaylistModal";
import { PlaylistPickerModal } from "./online/PlaylistPickerModal";
import { PlaylistDownloadConfirmModal } from "../components/Dialogs";
import { QrLoginModal } from "./online/QrLoginModal";
import { RowMenu } from "./online/RowMenu";
import { TrackRowItem } from "./online/TrackRowItem";
import {
  AlbumSearchGrid,
  ArtistSearchGrid,
  LyricSearchList,
  PlaylistSearchGrid,
  type LyricResultRow,
} from "./online/SearchCategoryResults";
import {
  SearchSuggestDropdown,
  type SearchSuggestHandle,
} from "./online/SearchSuggestDropdown";
import ViewShell from "../components/ViewShell";
import {
  loadSearchHistory,
  searchHistoryKeyOf,
  qqCover,
  type OnlineRow,
  type Source,
} from "./online/shared";


export default function OnlineLibraryView({ source }: { source: Source }) {
  const { tr } = useI18n();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const suggestHandleRef = useRef<SearchSuggestHandle | null>(null);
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
  const playing = useStore((s) => s.playing);
  const savedOnline = useStore((s) => s.savedOnline);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const downloadPlaylistBatch = useStore((s) => s.downloadPlaylistBatch);
  const batchDownloadState = useStore((s) => s.batchDownload);
  const addOnlineToPlaylist = useStore((s) => s.addOnlineToPlaylist);
  const neteaseLiked = useStore((s) => s.neteaseLiked);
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
  const playlists = useStore((s) => s.playlists);
  const createPlaylist = useStore((s) => s.createPlaylist);
  const importNeteasePlaylist = useStore((s) => s.importNeteasePlaylist);
  const importQqPlaylist = useStore((s) => s.importQqPlaylist);
  const importKugouPlaylist = useStore((s) => s.importKugouPlaylist);
  const importAllPlaylists = useStore((s) => s.importAllPlaylists);
  const openDetailPage = useStore((s) => s.openDetailPage);
  const toast = useStore((s) => s.toast);

  const [kw, setKw] = useState(useStore.getState().lastKw[source] ?? "");
  const [menu, setMenu] = useState<{ x: number; y: number; row: OnlineRow } | null>(
    null
  );
  // 推荐态：随机歌单/榜单加载后接管列表展示，搜索时清空回到搜索态。
  // 存在 store（按源）：跳转歌手/专辑页再返回时还原当时的推荐列表
  const rec = useStore((s) => s.onlineRec[source]);
  const setRec = (r: OnlineRecState | null) =>
    useStore.getState().setOnlineRec(source, r);
  const [recLoading, setRecLoading] = useState(false);
  // 推荐/榜单异步请求代际号：切搜索、返回或卸载时递增，丢弃晚到的旧响应
  const recGenRef = useRef(0);
  useEffect(() => {
    return () => {
      recGenRef.current += 1;
    };
  }, []);
  const [toplists, setToplists] = useState<
    { id: number; name: string; cover: string }[]
  >([]);
  // 批量选择：key = `${kind}-${id}`，与行渲染 key 一致
  const [sel, setSel] = useState<Set<string>>(new Set());
  // 批量加入播放列表的待选行（非空时打开歌单选择弹窗）
  const [pickerRows, setPickerRows] = useState<OnlineRow[] | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [recDlConfirmOpen, setRecDlConfirmOpen] = useState(false);
  const [searchHistory, setSearchHistory] = useState<string[]>(() => loadSearchHistory(source));

  // ---------- 视图内导航历史（点歌手/专辑/搜索后可返回上一页） ----------
  // 栈存 store（按源）：跳转歌手/专辑页往返后，之前的搜索历史依然可逐步返回
  const navStack = useStore((s) => s.onlineNav[source]);
  const [qrSource, setQrSource] = useState<Source | null>(null);
  const [newPlName, setNewPlName] = useState("");
  // “创建并添加”进行中：双击会创建两个同名歌单（后端不按名去重）
  const [creatingPl, setCreatingPl] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importList, setImportList] = useState<
    { id: number | string; name: string; trackCount: number }[] | null
  >(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{
    done: number;
    total: number;
    name: string;
  } | null>(null);

  const songSearching =
    source === "netease"
      ? neteaseSearching
      : source === "qq"
        ? qqSearching
        : kugouSearching;
  const songSearched =
    source === "netease"
      ? neteaseSearched
      : source === "qq"
        ? qqSearched
        : kugouSearched;
  const searching = category === "song" ? songSearching : typed.searching;
  const searched = category === "song" ? songSearched : typed.searched;
  // 酷狗搜索/播放匿名可用；登录用于 VIP 曲目按会员权益播放
  const loggedIn =
    source === "netease"
      ? neteaseLoggedIn
      : source === "qq"
        ? qqLoggedIn
        : kugouLoggedIn;
  const nickname =
    source === "netease"
      ? neteaseNickname
      : source === "qq"
        ? qqNickname
        : kugouNickname;
  const sourceName =
    source === "netease"
      ? tr("网易云", "NetEase")
      : source === "qq"
        ? tr("QQ 音乐", "QQ Music")
        : tr("酷狗", "Kugou");
  // 推荐入口（榜单/随便听听）三源都接了：酷狗为匿名接口
  const recommendable = true;

  // 推荐接口预取：榜单 chip 数据量小、匿名可拉，进视图静默加载；
  // 失败只影响推荐入口，不打扰搜索主流程。
  // 注意：此 effect 只在挂载时执行一次（App 对三个源是独立挂载的实例）。
  // 不要在这里清导航栈/推荐内容——它们按源存 store，清掉会毁掉
  // 「跳转歌手/专辑页 → 返回」的还原链（此前正是这个自毁导致无法返回）
  useEffect(() => {
    setKw(useStore.getState().lastKw[source] ?? "");
    setSearchHistory(loadSearchHistory(source));
    if (!recommendable) return;
    let dead = false;
    (async () => {
      try {
        if (source === "netease") {
          const r = await api.neteaseToplists();
          if (!dead)
            setToplists(
              (r.toplists ?? []).map((t) => ({
                id: t.id,
                name: t.name,
                cover: t.cover,
              }))
            );
        } else if (source === "qq") {
          const r = await api.qqToplists();
          if (!dead)
            setToplists(
              (r.toplists ?? []).map((t) => ({
                id: t.id,
                name: t.title,
                cover: t.pic,
              }))
            );
        } else {
          const r = await api.kugouToplists();
          if (!dead)
            setToplists(
              (r.toplists ?? []).map((t) => ({
                id: t.id,
                name: t.name,
                cover: t.pic,
              }))
            );
        }
      } catch {
        /* 榜单入口拿不到就隐藏，不报错 */
      }
    })();
    return () => {
      dead = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  // 外部（如听歌识曲跳转或重置默认主页）修改 lastKw 时同步输入框
  useEffect(() => {
    setKw(storeLastKw ?? "");
  }, [storeLastKw]);

  // 推荐曲目写入 store 缓存：与搜索结果一致，保证“下一首播放/加入队列”
  // 在从未播放过的情况下也能解析出曲目信息
  const cacheRecSongs = (r: OnlineRecState) => {
    if (r.netease) {
      useStore.setState((s) => ({
        neteaseCache: capOnlineCache(
          "netease",
          { ...s.neteaseCache, ...Object.fromEntries(r.netease!.map((t) => [t.id, t])) },
          s.neteaseCache,
          pinnedIdsOf("netease", s)
        ),
      }));
    } else if (r.qq) {
      useStore.setState((s) => ({
        qqCache: capOnlineCache(
          "qq",
          { ...s.qqCache, ...Object.fromEntries(r.qq!.map((t) => [t.id, t])) },
          s.qqCache,
          pinnedIdsOf("qq", s)
        ),
      }));
    } else if (r.kugou) {
      useStore.setState((s) => ({
        kugouCache: capOnlineCache(
          "kugou",
          { ...s.kugouCache, ...Object.fromEntries(r.kugou!.map((t) => [t.id, t])) },
          s.kugouCache,
          pinnedIdsOf("kugou", s)
        ),
      }));
    }
  };

  const loadRandom = async () => {
    if (recLoading) return;
    const gen = ++recGenRef.current;
    setRecLoading(true);
    try {
      if (source === "netease") {
        const r = await api.neteaseRandomPlaylist();
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "random",
          title: r.name,
          cover: r.cover,
          subtitle: r.creator,
          playlistId: r.id,
          netease: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      } else if (source === "qq") {
        const r = await api.qqRandomPlaylist();
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "random",
          title: r.name,
          cover: r.cover,
          subtitle: r.creator,
          playlistId: r.id,
          qq: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      } else {
        const r = await api.kugouRandomPlaylist();
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "random",
          title: r.name,
          cover: r.cover,
          subtitle: r.creator,
          playlistId: r.id,
          kugou: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      }
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  const loadToplist = async (
    t: { id: number; name: string; cover: string },
    page = 1,
  ): Promise<QueueItem[]> => {
    if (recLoading) return [];
    setRecLoading(true);
    try {
      const append = page > 1 && rec?.origin === "top" && rec.topId === t.id;
      // 追加去重：榜单接口两次请求间数据变动会返回重叠条目
      //（同 key 双行 + React 行复用错位）
      const merge = <T extends { kind?: string; id?: string | number }>(
        old: T[] | undefined,
        add: T[],
        idOf?: (x: T) => string,
      ): T[] => {
        const seen = new Set((old ?? []).map((x) => (idOf ? idOf(x) : String(x.id))));
        const fresh = add.filter((x) => !seen.has(idOf ? idOf(x) : String(x.id)));
        return [...(old ?? []), ...fresh];
      };
      const next: OnlineRecState =
        source === "netease"
          ? await (async () => {
              const r = await api.neteaseToplistTracks(t.id, page);
              const prev = append ? rec : undefined;
              return {
                origin: "top" as const,
                title: t.name,
                cover: t.cover,
                subtitle: tr(`${sourceName}官方榜单`, `${sourceName} Top Charts`),
                // 网易云榜单 ID 即歌单 ID，可整单收藏
                playlistId: t.id,
                topId: t.id,
                recPage: page,
                recHasMore: r.hasMore,
                netease: merge(prev?.netease, r.songs as NeteaseTrack[]),
              };
            })()
          : source === "qq"
            ? await (async () => {
                const r = await api.qqToplistTracks(t.id, page);
                const prev = append ? rec : undefined;
                return {
                  origin: "top" as const,
                  title: t.name,
                  cover: t.cover,
                  subtitle: tr(`${sourceName}官方榜单`, `${sourceName} Top Charts`),
                  topId: t.id,
                  recPage: page,
                  recHasMore: r.hasMore,
                  qq: merge(prev?.qq, r.songs as QqSong[]),
                };
              })()
            : await (async () => {
                const r = await api.kugouToplistTracks(t.id, page);
                const prev = append ? rec : undefined;
                return {
                  origin: "top" as const,
                  title: t.name,
                  cover: t.cover,
                  subtitle: tr(`${sourceName}官方榜单`, `${sourceName} Top Charts`),
                  topId: t.id,
                  recPage: page,
                  recHasMore: r.hasMore,
                  kugou: merge(prev?.kugou, r.songs),
                };
              })();
      cacheRecSongs(next);
      setRec(next);
      // 本页新增行 → 队列项（自动续页时追加进播放队列；prevLen 与上面
      // merge 用的同一个 rec 快照，slice 结果恰为本次接口返回的新增）
      const prevLen =
        source === "netease"
          ? (append ? rec?.netease?.length ?? 0 : 0)
          : source === "qq"
            ? (append ? rec?.qq?.length ?? 0 : 0)
            : (append ? rec?.kugou?.length ?? 0 : 0);
      const merged =
        source === "netease" ? next.netease : source === "qq" ? next.qq : next.kugou;
      return (merged ?? []).slice(prevLen).map((t) =>
        source === "netease"
          ? ({ kind: "netease", id: t.id } as QueueItem)
          : ({ kind: source, id: t.id } as QueueItem)
      );
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setRecLoading(false);
    }
    return [];
  };

  // 每日推荐 / 私人 FM：仅网易云且已登录可用
  const loadNeteaseFeed = async (
    kind: "daily" | "fm",
    loader: () => Promise<{ songs: NeteaseTrack[] }>
  ) => {
    if (recLoading) return;
    if (!neteaseLoggedIn) {
      toast(
        tr(
          "请先扫码登录网易云账号",
          "Please sign in to NetEase Cloud Music via QR code first"
        ),
        "error"
      );
      return;
    }
    setRecLoading(true);
    const gen = ++recGenRef.current;
    try {
      const r = await loader();
      if (gen !== recGenRef.current) return;
      const next: OnlineRecState =
        kind === "daily"
          ? {
              origin: "daily",
              title: tr("每日推荐", "Daily Mix"),
              cover: "",
              subtitle: tr("根据你的听歌口味生成", "Curated from your listening taste"),
              netease: r.songs,
            }
          : {
              origin: "fm",
              title: tr("私人 FM", "Personal FM"),
              cover: "",
              subtitle: tr("换个批次继续听", "Refresh for another batch"),
              netease: r.songs,
            };
      cacheRecSongs(next);
      setRec(next);
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  // 把当前推荐歌单整单收藏为本地播放列表（复用导入合并逻辑，去重不乱序）
  const saveRecPlaylist = async () => {
    if (!rec?.playlistId || recLoading) return;
    try {
      if (source === "netease") await importNeteasePlaylist(rec.playlistId as number, rec.title);
      else if (source === "qq") await importQqPlaylist(rec.playlistId as number, rec.title);
      else await importKugouPlaylist(String(rec.playlistId), rec.title);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const rows: OnlineRow[] = useMemo(() => {
    // 推荐态优先：随机歌单/榜单与搜索结果同构，行渲染与操作全部复用
    if (rec?.netease) {
      return rec.netease.map((t) => ({
        kind: "netease" as const,
        id: t.id,
        name: t.name,
        artist: t.ar.map((a) => a.name).join(" / "),
        album: t.al?.name ?? "",
        cover: t.al?.picUrl ?? "",
        durationMs: t.dt,
        vip: t.fee === 1,
        mediaMid: "",
      }));
    }
    if (rec?.qq) {
      return rec.qq.map((t) => ({
        kind: "qq" as const,
        id: t.id,
        name: t.name,
        artist: t.singer,
        album: t.album,
        cover: qqCover(t.albumMid),
        durationMs: t.durationMs,
        vip: t.vip,
        mediaMid: t.mediaMid,
      }));
    }
    if (rec?.kugou) {
      return rec.kugou.map((t) => ({
        kind: "kugou" as const,
        id: t.id,
        name: t.name,
        artist: t.singer,
        album: t.album,
        cover: t.cover,
        durationMs: t.durationMs,
        vip: t.vip,
        mediaMid: String(t.albumAudioId ?? ""),
      }));
    }
    if (source === "netease") {
      return neteaseResults.map((t: NeteaseTrack) => ({
        kind: "netease" as const,
        id: t.id,
        name: t.name,
        artist: t.ar.map((a) => a.name).join(" / "),
        album: t.al?.name ?? "",
        cover: t.al?.picUrl ?? "",
        durationMs: t.dt,
        vip: t.fee === 1,
        mediaMid: "",
      }));
    }
    if (source === "kugou") {
      return kugouResults.map((t) => ({
        kind: "kugou" as const,
        id: t.id,
        name: t.name,
        artist: t.singer,
        album: t.album,
        cover: t.cover,
        durationMs: t.durationMs,
        vip: t.vip,
        // mediaMid 通道复用：存专辑音频 ID，收藏/下载/恢复播放都要用
        mediaMid: String(t.albumAudioId ?? ""),
      }));
    }
    return qqResults.map((t: QqSong) => ({
      kind: "qq" as const,
      id: t.id,
      name: t.name,
      artist: t.singer,
      album: t.album,
      cover: qqCover(t.albumMid),
      durationMs: t.durationMs,
      vip: t.vip,
      mediaMid: t.mediaMid,
    }));
  }, [rec, source, neteaseResults, qqResults, kugouResults]);

  // 记录搜索历史（按音源独立去重置顶，最多 12 条，localStorage 跨会话）
  const rememberSearch = (text: string) => {
    const kwTrim = text.trim();
    if (!kwTrim) return;
    setSearchHistory((prev) => {
      const next = [kwTrim, ...prev.filter((x) => x !== kwTrim)].slice(0, 12);
      try {
        localStorage.setItem(searchHistoryKeyOf(source), JSON.stringify(next));
      } catch {
        /* 隐私模式等场景写不进就算了 */
      }
      return next;
    });
  };

  const removeSearchHistory = (text: string) => {
    setSearchHistory((prev) => {
      const next = prev.filter((x) => x !== text);
      try {
        localStorage.setItem(searchHistoryKeyOf(source), JSON.stringify(next));
      } catch {
        /* ignore */
      }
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
    recGenRef.current += 1;
    setRecLoading(false);
    setSel(new Set());
    setBatchMode(false);
    setKw("");
    setSuggestOpen(false);
    resetOnlineView(source);
  };

  // 歌词分类结果行（严格仅取当前 source，禁止跨平台混入）
  const lyricItems: LyricResultRow[] = useMemo(() => {
    if (source === "netease") {
      return typed.neteaseLyrics.map(({ song: t, lyricSnippet }) => ({
        row: {
          kind: "netease" as const,
          id: t.id,
          name: t.name,
          artist: t.ar.map((a) => a.name).join(" / "),
          album: t.al?.name ?? "",
          cover: t.al?.picUrl ?? "",
          durationMs: t.dt,
          vip: t.fee === 1,
          mediaMid: "",
        },
        snippet: lyricSnippet,
      }));
    }
    if (source === "qq") {
      return typed.qqLyrics.map(({ song: t, lyricSnippet }) => ({
        row: {
          kind: "qq" as const,
          id: t.id,
          name: t.name,
          artist: t.singer,
          album: t.album,
          cover: qqCover(t.albumMid),
          durationMs: t.durationMs,
          vip: t.vip,
          mediaMid: t.mediaMid,
        },
        snippet: lyricSnippet,
      }));
    }
    return typed.kugouLyrics.map(({ song: t, lyricSnippet }) => ({
      row: {
        kind: "kugou" as const,
        id: t.id,
        name: t.name,
        artist: t.singer,
        album: t.album,
        cover: t.cover,
        durationMs: t.durationMs,
        vip: t.vip,
        mediaMid: String(t.albumAudioId ?? ""),
      },
      snippet: lyricSnippet,
    }));
  }, [source, typed.neteaseLyrics, typed.qqLyrics, typed.kugouLyrics]);

  // 发起搜索前快照当前视图（推荐内容 + 当前源分类搜索结果），供返回按钮恢复
  const snapshotNav = (): OnlineNavSnapshot => ({
    rec,
    kw,
    category,
    typedState: typed,
    neteaseResults,
    neteaseTotal,
    neteaseSearched,
    qqResults,
    qqSearched,
    qqPage,
    kugouResults,
    kugouSearched,
    kugouPage,
  });
  const pushNav = () => useStore.getState().pushOnlineNav(source, snapshotNav());

  const goBack = () => {
    const prev = useStore.getState().popOnlineNav(source);
    if (!prev) return;
    recGenRef.current += 1;
    setRecLoading(false);
    setRec(prev.rec);
    setKw(prev.kw);
    setSel(new Set());
    if (prev.typedState) {
      restoreOnlineTypedSearch(source, prev.typedState);
    } else if (prev.category) {
      setOnlineSearchCategory(source, prev.category);
    }
    // 仅恢复当前 source 的搜索结果，避免覆盖其他音源 Tab 的较新状态
    if (source === "netease") {
      useStore.setState({
        neteaseResults: prev.neteaseResults,
        neteaseTotal: prev.neteaseTotal,
        neteaseSearched: prev.neteaseSearched,
      });
    } else if (source === "qq") {
      useStore.setState({
        qqResults: prev.qqResults,
        qqSearched: prev.qqSearched,
        qqPage: prev.qqPage,
      });
    } else {
      useStore.setState({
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
    recGenRef.current += 1;
    setRecLoading(false);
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
      item.kind === "song" && item.subtitle
        ? `${item.text} ${item.subtitle}`
        : item.text;
    setKw(q);
    submit(q, item.kind === "song" ? "song" : category);
  };

  /** 手动切换搜索类别：仅作用于当前平台；若已有关键词则立即按新类别搜索当前平台 */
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
        recGenRef.current += 1;
        setRecLoading(false);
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
      recGenRef.current += 1;
      setRecLoading(false);
      pushNav();
      setRec(null);
    }
    if (!hasFreshForCat) {
      useStore.getState().setLastKw(source, q);
      void searchOnlineTyped(source, q, nextCat, false);
    }
  };

  /** 打开当前平台搜到的歌手详情（严格仅拉取本源歌手歌曲） */
  const openSearchedArtist = async (artist: OnlineArtistItem, page = 1) => {
    if (artist.source !== source || recLoading) return;
    const gen = ++recGenRef.current;
    const append = page > 1 && rec?.origin === "artist" && String(rec.collectionId) === artist.id;
    if (!append) pushNav();
    setRecLoading(true);
    try {
      if (source === "netease") {
        const r = await api.neteaseArtistTracks(Number(artist.id));
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "artist",
          title: artist.name || r.name,
          cover: artist.cover || r.cover,
          subtitle: tr("网易云歌手热门歌曲", "NetEase Artist Top Tracks"),
          collectionId: artist.id,
          recPage: 1,
          recHasMore: false,
          netease: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      } else if (source === "qq") {
        const r = await api.qqSingerTracks(artist.id, page);
        if (gen !== recGenRef.current) return;
        const prev = append ? rec?.qq ?? [] : [];
        const seen = new Set(prev.map((x) => x.id));
        const merged = [...prev, ...r.songs.filter((x) => !seen.has(x.id))];
        const next: OnlineRecState = {
          origin: "artist",
          title: artist.name || r.name,
          cover: artist.cover || r.cover,
          subtitle: tr("QQ 音乐歌手热门歌曲", "QQ Music Artist Top Tracks"),
          collectionId: artist.id,
          recPage: page,
          recHasMore: r.hasMore,
          qq: merged,
        };
        cacheRecSongs(next);
        setRec(next);
      } else {
        const r = await api.kugouSingerTracks(Number(artist.id), page);
        if (gen !== recGenRef.current) return;
        const prev = append ? rec?.kugou ?? [] : [];
        const seen = new Set(prev.map((x) => x.id));
        const merged = [...prev, ...r.songs.filter((x) => !seen.has(x.id))];
        const next: OnlineRecState = {
          origin: "artist",
          title: artist.name || r.name,
          cover: artist.cover || r.cover,
          subtitle: tr("酷狗歌手热门歌曲", "KuGou Artist Top Tracks"),
          collectionId: artist.id,
          recPage: page,
          recHasMore: r.hasMore,
          kugou: merged,
        };
        cacheRecSongs(next);
        setRec(next);
      }
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  /** 打开当前平台搜到的专辑详情（严格仅拉取本源专辑歌曲） */
  const openSearchedAlbum = async (album: OnlineAlbumItem, page = 1) => {
    if (album.source !== source || recLoading) return;
    const gen = ++recGenRef.current;
    const append = page > 1 && rec?.origin === "album" && String(rec.collectionId) === album.id;
    if (!append) pushNav();
    setRecLoading(true);
    try {
      if (source === "netease") {
        const r = await api.neteaseAlbumTracks(Number(album.id));
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "album",
          title: album.name || r.name,
          cover: album.cover || r.cover,
          subtitle: album.artist || r.subtitle || tr("网易云专辑", "NetEase Album"),
          collectionId: album.id,
          recPage: 1,
          recHasMore: false,
          netease: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      } else if (source === "qq") {
        const r = await api.qqAlbumTracks(album.id);
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "album",
          title: album.name || r.name,
          cover: album.cover || r.cover,
          subtitle: album.artist || r.subtitle || tr("QQ 音乐专辑", "QQ Music Album"),
          collectionId: album.id,
          recPage: 1,
          recHasMore: false,
          qq: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      } else {
        const r = await api.kugouAlbumTracks(Number(album.id), page);
        if (gen !== recGenRef.current) return;
        const prev = append ? rec?.kugou ?? [] : [];
        const seen = new Set(prev.map((x) => x.id));
        const merged = [...prev, ...r.songs.filter((x) => !seen.has(x.id))];
        const next: OnlineRecState = {
          origin: "album",
          title: album.name || r.name,
          cover: album.cover || r.cover,
          subtitle: album.artist || r.subtitle || tr("酷狗专辑", "KuGou Album"),
          collectionId: album.id,
          recPage: page,
          recHasMore: r.hasMore,
          kugou: merged,
        };
        cacheRecSongs(next);
        setRec(next);
      }
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  /** 打开当前平台搜到的歌单详情（严格仅拉取本源歌单歌曲，支持一键收藏与整单下载） */
  const openSearchedPlaylist = async (pl: OnlinePlaylistItem) => {
    if (pl.source !== source || recLoading) return;
    const gen = ++recGenRef.current;
    pushNav();
    setRecLoading(true);
    try {
      if (source === "netease") {
        const pid = Number(pl.id);
        const r = await api.neteasePlaylistTracks(pid);
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "playlist",
          title: pl.name,
          cover: pl.cover,
          subtitle: pl.creator || tr("网易云歌单", "NetEase Playlist"),
          playlistId: pid,
          netease: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      } else if (source === "qq") {
        const pid = Number(pl.id);
        const r = await api.qqPlaylistTracks(pid);
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "playlist",
          title: pl.name || r.name,
          cover: pl.cover || r.cover,
          subtitle: pl.creator || r.creator || tr("QQ 音乐歌单", "QQ Music Playlist"),
          playlistId: pid,
          qq: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      } else {
        const r = await api.kugouPlaylistTracks(pl.id);
        if (gen !== recGenRef.current) return;
        const next: OnlineRecState = {
          origin: "playlist",
          title: pl.name || r.name,
          cover: pl.cover || r.cover,
          subtitle: pl.creator || r.creator || tr("酷狗歌单", "KuGou Playlist"),
          playlistId: pl.id,
          kugou: r.songs,
        };
        cacheRecSongs(next);
        setRec(next);
      }
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  const playLyricIndex = (idx: number) => {
    if (source === "netease") {
      playNetease(typed.neteaseLyrics.map((x) => x.song), idx);
    } else if (source === "qq") {
      playQq(typed.qqLyrics.map((x) => x.song), idx);
    } else {
      playKugou(typed.kugouLyrics.map((x) => x.song), idx);
    }
  };

  // 搜索结果随“加载更多”无上限增长：窗口化渲染（行高 60px 恒定）
  const ROW_H = 60;
  const win = useVirtualWindow(rows.length, ROW_H);

  // 队列自动续页：把当前列表（搜索结果 / 榜单）的"加载下一页"注册给队列。
  // 播到队列最后一条时 store 触发本回调，加载的新行追加进队列——最后一首
  // 自然播完后无缝继续。tail 校验防止队列被替换后过期回调误续页。
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const recRef = useRef(rec);
  recRef.current = rec;
  const loadToplistRef = useRef(loadToplist);
  loadToplistRef.current = loadToplist;
  const registerQueueExtender = () => {
    const tail = rowsRef.current[rowsRef.current.length - 1];
    if (!tail) return;
    let expectedTail = String(tail.id);
    const tailKind = tail.kind;
    const kwAtPlay = useStore.getState().lastKw[source] || kw;
    const srcAtPlay = source;
    useStore.getState().setQueueExtender(async () => {
      const st = useStore.getState();
      const last = st.queue[st.queue.length - 1];
      if (!last || last.kind !== tailKind || String(last.id) !== expectedTail) {
        return null; // 队列尾部已变（换队列/手动增删）：本上下文过期
      }
      const rec = recRef.current;
      if (rec) {
        // 歌单/榜单模式：榜单有分页（加载更多），歌单/每日推荐整单加载无续页
        if (rec.origin !== "top" || !rec.recHasMore || rec.topId == null) return null;
        const fresh = await loadToplistRef.current(
          { id: rec.topId, name: rec.title, cover: rec.cover },
          (rec.recPage ?? 1) + 1,
        );
        if (!fresh.length) return null;
        expectedTail = String(fresh[fresh.length - 1].id);
        return fresh;
      }
      // 搜索结果模式：hasMore 判定与"加载更多"按钮一致
      if (srcAtPlay === "netease") {
        if (st.neteaseResults.length >= st.neteaseTotal) return null;
        const before = st.neteaseResults.length;
        await neteaseSearch(kwAtPlay, true);
        const fresh = useStore.getState().neteaseResults.slice(before);
        if (!fresh.length) return null;
        expectedTail = String(fresh[fresh.length - 1].id);
        return fresh.map((t) => ({ kind: "netease", id: t.id }) as QueueItem);
      }
      if (srcAtPlay === "qq") {
        if (!st.qqHasMore) return null;
        const before = st.qqResults.length;
        await qqSearch(kwAtPlay, true);
        const fresh = useStore.getState().qqResults.slice(before);
        if (!fresh.length) return null;
        expectedTail = String(fresh[fresh.length - 1].id);
        return fresh.map((t) => ({ kind: "qq", id: t.id }) as QueueItem);
      }
      if (!st.kugouHasMore) return null;
      const before = st.kugouResults.length;
      await kugouSearch(kwAtPlay, true);
      const fresh = useStore.getState().kugouResults.slice(before);
      if (!fresh.length) return null;
      expectedTail = String(fresh[fresh.length - 1].id);
      return fresh.map((t) => ({ kind: "kugou", id: t.id }) as QueueItem);
    });
  };

  // 当前播放行的下标（网易比 nid、酷狗比 kgid、QQ 比 qid）——
  // 搜索结果与歌单/榜单共用（药丸两种模式都要工作）
  const currentIdx = useMemo(
    () =>
      rows.findIndex(
        (t) =>
          current?.kind === t.kind &&
          (t.kind === "netease"
            ? current.nid === t.id
            : t.kind === "kugou"
              ? current.kgid === t.id
              : current.qid === t.id)
      ),
    [rows, current]
  );

  // 打开歌单/榜单（列表身份变化）时定位到当前播放行；不在列表则回到顶部。
  // rows 由 rec 同步派生（setRec 在数据就绪后调用），此时 rows 已是新列表。
  // 注意按"列表身份"判重而不是 rec 对象引用：榜单"加载更多"会重建 rec
  // （merge 出新数组后 setRec），若按引用触发会把每次翻页都变成一次
  // 重新定位——列表跳回顶部/正在播放行，滚动位置丢失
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

  // 当前播放行滚出可视区时浮出「回到当前歌曲」药丸
  const pill = useLocatePill({
    containerRef: win.containerRef,
    rowHeight: ROW_H,
    currentIndex: currentIdx,
  });

  const playRow = (i: number) => {
    if (rec) {
      // 推荐态：队列 = 当前推荐列表（曲目信息已在加载时写入缓存）
      if (rec.netease) playNetease(rec.netease, i);
      else if (rec.qq) playQq(rec.qq, i);
      else if (rec.kugou) playKugou(rec.kugou, i);
      registerQueueExtender();
      return;
    }
    if (source === "netease") playNetease(neteaseResults, i);
    else if (source === "kugou") playKugou(kugouResults, i);
    else playQq(qqResults, i);
    // 必须在 playNetease/playQq/playKugou 替换队列（其会清空 queueExtender）之后注册
    registerQueueExtender();
  };

  const menuAction = (row: OnlineRow, action: "play" | "next" | "queue") => {
    if (action === "play") {
      if (!rec && category === "lyric") {
        const idx = Math.max(
          0,
          lyricItems.findIndex((it) => it.row.kind === row.kind && it.row.id === row.id)
        );
        playLyricIndex(idx);
        return;
      }
      const idx = Math.max(
        0,
        rows.findIndex((t) => t.kind === row.kind && t.id === row.id)
      );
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

  // ---------- 批量操作（多选行 → 加入歌单 / 队列 / 下载） ----------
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

  // 批量模式下 Ctrl+A 全选 / Ctrl+D 清空选择
  useEffect(() => {
    if (!batchMode) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA" || el?.isContentEditable)
        return;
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
        : { kind: row.kind as "qq" | "kugou", id: row.id as string }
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
        await downloadOnline({
          kind: row.kind,
          id: row.id,
          name: row.name,
          artist: row.artist,
          album: row.album,
          cover: row.cover,
          durationMs: row.durationMs,
          mediaMid: row.mediaMid,
        });
      } catch (e) {
        toast(tr(`下载「${row.name}」失败：${String(e)}`, `Failed to download "${row.name}": ${String(e)}`), "error");
      }
    }
  };

  // 批量加入播放列表：弹出歌单选择（选择后逐条写入，store 内部按在线条目去重）
  const batchAddToPlaylist = () => {
    if (!selectedRows.length) return;
    setPickerRows(selectedRows);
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

  const categoryTabs: {
    id: OnlineSearchCategory;
    label: string;
    icon: React.ReactNode;
  }[] = [
    { id: "song", label: tr("歌曲", "Songs"), icon: <Music2 size={13} /> },
    { id: "artist", label: tr("歌手", "Artists"), icon: <User size={13} /> },
    { id: "lyric", label: tr("歌词", "Lyrics"), icon: <FileText size={13} /> },
    { id: "album", label: tr("专辑", "Albums"), icon: <Disc3 size={13} /> },
    { id: "playlist", label: tr("歌单", "Playlists"), icon: <ListMusic size={13} /> },
  ];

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

  const handleOpenRowDetail = (
    kind: "artist" | "album",
    name: string,
    _src?: Source
  ) => {
    const q = name.trim();
    if (!q) return;
    setKw(q);
    submit(q, kind);
  };

  const headerContent = (
    <div className="flex items-end justify-between gap-5">
          <div className="min-w-0 anim-rise shrink-0">
            <div className="flex items-center gap-2 text-[11px] text-[var(--ink-3)] tracking-[0.2em] mb-2">
              <Cloud size={13} />
              <span>{sourceName}</span>
              <span className="opacity-50">·</span>
              <span>{tr("在线曲库", "Online Music")}</span>
            </div>
            <h1 className="text-[30px] font-extrabold leading-none tracking-tight text-[var(--ink)]">
              {tr("搜一下，就能听", "Search & Stream")}
            </h1>
            <div className="flex items-center gap-3 mt-3 text-[12.5px] text-[var(--ink-2)]">
              <span className="tabular-nums">
                {tr(
                  `${activeResultCount} 条结果`,
                  `${activeResultCount} ${activeResultCount === 1 ? "result" : "results"}`
                )}
              </span>
            </div>
          </div>

          {/* 搜索（与标题同行）；有导航历史时显示返回按钮，处于搜索/推荐态时支持一键回到默认主页 */}
          <div className="flex items-center gap-2.5 flex-1 max-w-[540px] mb-1">
            {navStack.length > 0 && (
              <button
                className="btn-ghost w-10 h-10 shrink-0"
                onClick={goBack}
                title={tr("返回上一页", "Back")}
              >
                <ArrowLeft size={16} />
              </button>
            )}
            {(searched || rec) && (
              <button
                className="btn-ghost w-10 h-10 shrink-0"
                onClick={handleResetHome}
                title={tr("回到默认发现页", "Back to Discover Home")}
              >
                <Home size={15} />
              </button>
            )}
            <div ref={searchBoxRef} className="relative flex-1">
              <Search
                size={14}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--ink-3)] pointer-events-none"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={kw}
                onFocus={() => setSuggestOpen(true)}
                onBlur={() => setSuggestOpen(false)}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={(e) => {
                  setComposing(false);
                  setKw(e.currentTarget.value);
                }}
                onChange={(e) => {
                  setKw(e.target.value);
                  if (!suggestOpen) setSuggestOpen(true);
                }}
                onKeyDown={(e) => {
                  if (composing) return;
                  if (suggestHandleRef.current?.handleKeyDown(e)) return;
                  if (e.key === "Enter") submit();
                }}
                placeholder={categoryPlaceholder}
                className={
                  isLiquid
                    ? "w-full h-10 rounded-2xl liquid-input pl-9 pr-9 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:border-[var(--accent)] transition-all outline-none"
                    : "w-full h-10 rounded-xl bg-[var(--shade)] border border-[var(--line)] pl-9 pr-9 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:border-[rgba(240,162,74,0.45)] transition-colors"
                }
              />
              {(kw || searched || rec) && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (kw) {
                      setKw("");
                      if (searched || rec) handleResetHome();
                      searchInputRef.current?.focus();
                    } else {
                      handleResetHome();
                    }
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)] transition-colors cursor-pointer"
                  title={tr("清空并返回默认界面", "Clear & Reset to Home")}
                >
                  <X size={13} />
                </button>
              )}
              <SearchSuggestDropdown
                source={source}
                keyword={kw}
                open={suggestOpen}
                composing={composing}
                anchorRef={searchBoxRef}
                history={searchHistory}
                onClose={() => setSuggestOpen(false)}
                onSelectKeyword={(text) => {
                  setKw(text);
                  submit(text);
                }}
                onSelectItem={handleSelectSuggestItem}
                onRemoveHistory={removeSearchHistory}
                onClearHistory={clearSearchHistory}
                handleRef={suggestHandleRef}
              />
            </div>
            <button
              className="btn-primary h-10 shrink-0 whitespace-nowrap"
              onClick={() => submit()}
              disabled={searching}
            >
              {searching ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Search size={13} />
              )}
              {tr("搜索", "Search")}
            </button>
            {isSongTableMode && (
              <button
                className={`btn-ghost w-10 h-10 shrink-0 ${
                  batchMode ? "text-[var(--accent)]" : ""
                }`}
                onClick={() => {
                  setBatchMode(!batchMode);
                  setSel(new Set());
                }}
                title={
                  batchMode
                    ? tr("退出多选", "Exit Selection")
                    : tr("批量选择：加入播放列表 / 队列 / 下载", "Batch Select: Add to Playlist / Queue / Download")
                }
              >
                <ListChecks size={17} />
              </button>
            )}
          </div>

          {/* 登录状态（酷狗扫码登录用于 VIP 曲目按权益播放） */}
          <div className="shrink-0 flex flex-col items-end gap-2 mb-1">
            {loggedIn ? (
              <>
                <span
                  className="chip text-[var(--accent-strong)]"
                  style={{ background: "rgba(240,162,74,0.12)" }}
                  title={tr(`已登录${sourceName}账号`, `Signed in to ${sourceName}`)}
                >
                  <ShieldCheck size={13} />
                  {nickname || tr("已登录", "Signed in")}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    className="btn-secondary !py-1.5 !px-3 whitespace-nowrap"
                    onClick={async () => {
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
                    }}
                  >
                    {tr("导入歌单", "Import Playlists")}
                  </button>
                  <button
                    className="btn-secondary !py-1.5 !px-3 whitespace-nowrap"
                    onClick={() =>
                      source === "netease"
                        ? neteaseLogout()
                        : source === "qq"
                          ? qqLogout()
                          : kugouLogout()
                    }
                  >
                    {tr("退出", "Sign Out")}
                  </button>
                </div>
              </>
            ) : (
              <button
                className="btn-secondary !py-1.5 !px-3 whitespace-nowrap"
                onClick={() => setQrSource(source)}
              >
                {tr("扫码登录", "QR Sign In")}
              </button>
            )}
          </div>
        </div>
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
          {/* 搜索类别切换栏（歌曲 / 歌手 / 歌词 / 专辑 / 歌单）：仅针对当前平台，绝不跨源混用 */}
          {!rec && (
            <div
              className={
                isLiquid
                  ? "flex items-center justify-between gap-3 px-5 py-2.5 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)] shrink-0 flex-wrap"
                  : "flex items-center justify-between gap-3 px-5 py-2.5 border-b border-[var(--line)] shrink-0 flex-wrap"
              }
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                {categoryTabs.map((tab) => {
                  const activeTab = category === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => handleSelectCategory(tab.id)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12.5px] transition-all cursor-pointer whitespace-nowrap ${
                        activeTab
                          ? "bg-[var(--accent)] text-[var(--accent-on)] font-semibold shadow-sm"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                      }`}
                    >
                      {tab.icon}
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>
              <span className="text-[11px] text-[var(--ink-3)] whitespace-nowrap">
                {tr(`当前音源：${sourceName}`, `Source: ${sourceName}`)}
              </span>
            </div>
          )}
          {/* 推荐/详情横幅：随机歌单/榜单/歌手/专辑/歌单接管列表时的来源说明与操作 */}
          {rec && (
            <div className="flex items-center gap-4 px-5 py-4 border-b border-[var(--line)] shrink-0">
              {rec.cover ? (
                <CoverImg
                  src={rec.cover}
                  seed={rec.title}
                  className={`w-14 h-14 shadow-[var(--cover-shadow-sm)] shrink-0 ${
                    rec.origin === "artist" ? "rounded-full" : "rounded-xl"
                  }`}
                  iconSize={18}
                />
              ) : (
                <div
                  className={`w-14 h-14 shrink-0 flex items-center justify-center ${
                    rec.origin === "artist" ? "rounded-full" : "rounded-xl"
                  }`}
                  style={{ background: "rgba(243,233,216,0.07)" }}
                >
                  {rec.origin === "artist" ? (
                    <User size={20} className="text-[var(--ink-3)]" />
                  ) : rec.origin === "album" ? (
                    <Disc3 size={20} className="text-[var(--ink-3)]" />
                  ) : rec.origin === "playlist" ? (
                    <ListMusic size={20} className="text-[var(--ink-3)]" />
                  ) : (
                    <Shuffle size={18} className="text-[var(--ink-3)]" />
                  )}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-bold text-[var(--ink)] truncate">
                  {rec.origin === "daily"
                    ? tr("每日推荐", "Daily Mix")
                    : rec.origin === "fm"
                      ? tr("私人 FM", "Personal FM")
                      : rec.title}
                </div>
                <div className="text-[12px] text-[var(--ink-3)] truncate mt-1">
                  {(() => {
                    const sub =
                      rec.origin === "daily"
                        ? tr("根据你的听歌口味生成", "Curated from your listening taste")
                        : rec.origin === "fm"
                          ? tr("换个批次继续听", "Refresh for another batch")
                          : rec.origin === "top"
                            ? tr(`${sourceName}官方榜单`, `${sourceName} Top Charts`)
                            : rec.subtitle;
                    return sub ? `${sub} · ` : "";
                  })()}
                  {tr(
                    `${rows.length} 首 · 双击播放，配合底部随机播放打乱顺序`,
                    `${rows.length} ${rows.length === 1 ? "track" : "tracks"} · Double-click to play; pair with Shuffle for mixed order`,
                  )}
                </div>
              </div>
              {rec.origin !== "artist" &&
                rec.origin !== "album" &&
                rec.origin !== "playlist" && (
                  <button
                    className="btn-secondary !py-1.5 !px-3 shrink-0 whitespace-nowrap"
                    onClick={() =>
                      rec.origin === "daily"
                        ? loadNeteaseFeed("daily", api.neteaseDailyRecommend)
                        : rec.origin === "fm"
                          ? loadNeteaseFeed("fm", api.neteasePersonalFm)
                          : loadRandom()
                    }
                    disabled={recLoading}
                    title={
                      rec.origin === "daily"
                        ? tr("刷新每日推荐", "Refresh Daily Mix")
                        : rec.origin === "fm"
                          ? tr("换一批 FM 歌曲", "Load another Personal FM batch")
                          : tr("随机换一个推荐歌单", "Pick another random playlist")
                    }
                  >
                    {recLoading ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Shuffle size={13} />
                    )}
                    {tr("换一批", "Refresh")}
                  </button>
                )}
              {(rec.origin === "artist" ||
                rec.origin === "album" ||
                rec.origin === "playlist") &&
                rows.length > 0 && (
                  <button
                    className="btn-primary !py-1.5 !px-3 shrink-0 whitespace-nowrap"
                    onClick={() => playRow(0)}
                  >
                    <Play size={13} className="fill-current" />
                    {tr("播放全部", "Play All")}
                  </button>
                )}
              {rec.playlistId != null && (
                <button
                  className="btn-secondary !py-1.5 !px-3 shrink-0 whitespace-nowrap"
                  onClick={saveRecPlaylist}
                  title={tr(
                    "收藏这个歌单到本地播放列表（与已有列表合并去重）",
                    "Save this playlist locally (merges duplicates if it exists)",
                  )}
                >
                  <ListPlus size={13} />
                  {tr("收藏歌单", "Save Playlist")}
                </button>
              )}
              {rows.length > 0 && (
                <button
                  className="btn-secondary !py-1.5 !px-3 shrink-0 whitespace-nowrap"
                  disabled={batchDownloadState != null}
                  onClick={() => setRecDlConfirmOpen(true)}
                  title={tr(
                    "将当前列表全部歌曲批量下载到本地同名子目录（含防风控限速）",
                    "Batch download all tracks in this list to a subfolder (rate-limit safe)",
                  )}
                >
                  <Download size={13} />
                  {rec.origin === "album"
                    ? tr("下载专辑", "Download Album")
                    : rec.origin === "artist"
                      ? tr("下载列表", "Download Tracks")
                      : tr("下载歌单", "Download Playlist")}
                </button>
              )}
              <button
                className="btn-ghost w-8 h-8 shrink-0"
                onClick={() => {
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
                title={
                  rec.origin === "artist" ||
                  rec.origin === "album" ||
                  rec.origin === "playlist"
                    ? tr("返回搜索结果", "Back to search results")
                    : tr("退出推荐", "Close recommendations")
                }
              >
                <X size={15} />
              </button>
            </div>
          )}
          {/* 批量操作栏：多选模式下显示（选择数为 0 时只提示） */}
          {batchMode && (
            <div className="flex items-center gap-2 px-5 py-2.5 border-b border-[var(--line)] shrink-0 flex-wrap">
              <span className="text-[12.5px] text-[var(--ink-2)] mr-1">
                {tr(`已选 ${sel.size} 首`, `${sel.size} selected`)}
              </span>
              <button
                className="btn-secondary !py-1.5 !px-3"
                disabled={!rows.length}
                onClick={() => setSel(new Set(rows.map(selKeyOf)))}
                title={tr("全选当前列表（Ctrl+A）", "Select all in current list (Ctrl+A)")}
              >
                <ListChecks size={13} />
                {tr("全选", "Select All")}
              </button>
              <button
                className="btn-secondary !py-1.5 !px-3"
                disabled={!sel.size}
                onClick={batchAddToPlaylist}
              >
                <ListPlus size={13} />
                {tr("加入播放列表", "Add to Playlist")}
              </button>
              <button
                className="btn-secondary !py-1.5 !px-3"
                disabled={!sel.size}
                onClick={batchQueue}
              >
                <Play size={13} />
                {tr("加入队列", "Add to Queue")}
              </button>
              <button
                className="btn-secondary !py-1.5 !px-3"
                disabled={!sel.size}
                onClick={batchDownload}
              >
                <Download size={13} />
                {tr("下载到本地", "Download to Library")}
              </button>
              <button
                className="btn-ghost !py-1.5 !px-3 text-[12.5px]"
                onClick={() => setSel(new Set())}
                disabled={!sel.size}
              >
                {tr("清除选择", "Clear")}
              </button>
              <span className="text-[11px] text-[var(--ink-3)] ml-auto">
                {tr(
                  "点击行勾选 / 取消，再点右上角图标退出",
                  "Click rows to select/deselect, click top-right icon to exit",
                )}
              </span>
            </div>
          )}
          {isSongTableMode && rows.length > 0 && (
            <div
              className={
                isLiquid
                  ? "grid grid-cols-[56px_minmax(200px,460px)_minmax(180px,300px)_92px_136px] items-center gap-4 h-11 px-5 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)] text-[10.5px] text-[var(--ink-3)] tracking-[0.18em] font-medium"
                  : "grid grid-cols-[56px_minmax(200px,460px)_minmax(180px,300px)_92px_136px] items-center gap-4 h-10 px-5 border-b border-[var(--line)] text-[10.5px] text-[var(--ink-3)] tracking-[0.18em]"
              }
            >
              <span className="text-center">{tr("序号", "#")}</span>
              <span>{tr("歌曲", "TITLE")}</span>
              <span>{tr("专辑", "ALBUM")}</span>
              <span className="text-right">{tr("时长", "DURATION")}</span>
              <span className="text-right">{tr("操作", "ACTIONS")}</span>
            </div>
          )}
          <div
            ref={win.containerRef}
            onScroll={win.onScroll}
            className="flex-1 min-h-0 overflow-y-auto px-2.5 pt-2.5 pb-10"
          >
            {searching && activeResultCount === 0 && (
              <div className="flex items-center justify-center gap-2.5 text-[var(--ink-3)] text-[13px] pt-16">
                <Loader2 size={15} className="animate-spin" />
                {tr(`正在搜索${sourceName}…`, `Searching ${sourceName}…`)}
              </div>
            )}
            {!searching && searched && !rec && activeResultCount === 0 && (
              <div className="text-center text-[var(--ink-3)] text-[13px] pt-16">
                {category === "song"
                  ? tr(`在${sourceName}中没有找到相关歌曲`, `No matching songs found on ${sourceName}`)
                  : category === "artist"
                    ? tr(`在${sourceName}中没有找到相关歌手`, `No matching artists found on ${sourceName}`)
                    : category === "lyric"
                      ? tr(`在${sourceName}中没有找到相关歌词`, `No matching lyrics found on ${sourceName}`)
                      : category === "album"
                        ? tr(`在${sourceName}中没有找到相关专辑`, `No matching albums found on ${sourceName}`)
                        : tr(`在${sourceName}中没有找到相关歌单`, `No matching playlists found on ${sourceName}`)}
              </div>
            )}
            {!searched && !searching && !rec && (
              <div className="flex flex-col items-center justify-center gap-4 pt-16 anim-fade">
                <div className="relative">
                  <div
                    className="absolute -inset-8 rounded-full"
                    style={{
                      background:
                        "radial-gradient(circle, var(--accent) 0%, transparent 65%)",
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
                    <Cloud size={30} className="text-[var(--ink-2)]" />
                  </div>
                </div>
                <div className="text-[13.5px] text-[var(--ink-2)]">
                  {tr("搜索在线曲库，双击即可播放", "Search online tracks and double-click to play")}
                </div>
                <div className="text-[11.5px] text-[var(--ink-3)] max-w-[440px] text-center leading-relaxed">
                  {tr(
                    `${sourceName}免费曲目可直接播放；扫码登录自己的账号后按账号权益播放（含会员曲目）。请支持正版。`,
                    `Free tracks on ${sourceName} play right away. Sign in with your own account via QR code to stream VIP tracks according to your subscription. Please support licensed music.`,
                  )}
                </div>
                {recommendable && (
                  <>
                    <div className="flex items-center gap-2 mt-1">
                      <button
                        className="btn-primary h-9 !px-5"
                        onClick={loadRandom}
                        disabled={recLoading}
                      >
                        {recLoading ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Shuffle size={13} />
                        )}
                        {tr("随便听听", "Discover")}
                      </button>
                      {source === "netease" && neteaseLoggedIn && (
                        <>
                          <button
                            className="btn-secondary h-9 !px-4"
                            onClick={() =>
                              loadNeteaseFeed("daily", api.neteaseDailyRecommend)
                            }
                            disabled={recLoading}
                            title={tr(
                              "根据你的听歌口味每天更新（需登录）",
                              "Updated daily based on your listening taste (sign-in required)",
                            )}
                          >
                            {tr("每日推荐", "Daily Mix")}
                          </button>
                          <button
                            className="btn-secondary h-9 !px-4"
                            onClick={() =>
                              loadNeteaseFeed("fm", api.neteasePersonalFm)
                            }
                            disabled={recLoading}
                            title={tr(
                              "私人 FM，按批次换歌（需登录）",
                              "Personal FM radio in batches (sign-in required)",
                            )}
                          >
                            {tr("私人 FM", "Personal FM")}
                          </button>
                        </>
                      )}
                    </div>
                    {toplists.length > 0 && (
                      <div className="flex flex-wrap justify-center gap-1.5 max-w-[620px]">
                        {toplists.map((t) => (
                          <button
                            key={t.id}
                            className="chip text-[var(--ink-2)] hover:text-[var(--accent-strong)] transition-colors"
                            style={{ background: "var(--shade)" }}
                            disabled={recLoading}
                            onClick={() => loadToplist(t)}
                            title={tr(`查看${sourceName}${t.name}`, `View ${sourceName} ${t.name}`)}
                          >
                            {t.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {searchHistory.length > 0 && (
                  <div className="flex flex-wrap justify-center items-center gap-1.5 max-w-[620px] mt-1">
                    <span className="flex items-center gap-1 text-[11px] text-[var(--ink-3)]">
                      <History size={12} />
                      {tr("最近搜索", "Recent")}
                    </span>
                    {searchHistory.slice(0, 8).map((h) => (
                      <button
                        key={h}
                        className="chip text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors max-w-[140px]"
                        style={{ background: "var(--shade)" }}
                        onClick={() => {
                          setKw(h);
                          submit(h);
                        }}
                        title={tr(`搜索「${h}」`, `Search "${h}"`)}
                      >
                        <span className="truncate">{h}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {rec && rows.length === 0 && recLoading && (
              <div className="flex items-center justify-center gap-2.5 text-[var(--ink-3)] text-[13px] pt-16">
                <Loader2 size={15} className="animate-spin" />
                {tr("正在挑选推荐内容…", "Picking recommendations…")}
              </div>
            )}

            {recLoading && !rec && (
              <div className="flex items-center justify-center gap-2 text-[var(--accent-strong)] text-[12.5px] py-2">
                <Loader2 size={14} className="animate-spin" />
                {tr(`正在加载${sourceName}详情…`, `Loading ${sourceName} details…`)}
              </div>
            )}

            {isSongTableMode ? (
              <>
                <div style={{ height: win.start * ROW_H }} aria-hidden />
                {rows.slice(win.start, win.end).map((t, k) => {
                  const i = win.start + k;
                  const checked = sel.has(`${t.kind}-${t.id}`);
                  return (
                    <TrackRowItem
                      key={`${t.kind}-${t.id}`}
                      row={t}
                      index={i}
                      batchMode={batchMode}
                      checked={checked}
                      onToggleSel={() => toggleSel(t)}
                      onPlay={() => playRow(i)}
                      onNext={() => menuAction(t, "next")}
                      onLike={() =>
                        toggleLikeOnline({
                          kind: t.kind,
                          id: t.id,
                          name: t.name,
                          artist: t.artist,
                          album: t.album,
                          cover: t.cover,
                          durationMs: t.durationMs,
                          mediaMid: t.mediaMid,
                          vip: t.vip,
                        })
                      }
                      onMore={(e) => {
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        setMenu({ x: r.right - 215, y: r.bottom + 4, row: t });
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({ x: e.clientX, y: e.clientY, row: t });
                      }}
                      onOpenDetail={handleOpenRowDetail}
                    />
                  );
                })}
                <div style={{ height: Math.max(0, rows.length - win.end) * ROW_H }} aria-hidden />
              </>
            ) : category === "lyric" && lyricItems.length > 0 ? (
              <LyricSearchList
                source={source}
                items={lyricItems}
                keyword={typed.keyword || kw}
                onPlayIndex={playLyricIndex}
                onNext={(row) => menuAction(row, "next")}
                onLike={(t) =>
                  toggleLikeOnline({
                    kind: t.kind,
                    id: t.id,
                    name: t.name,
                    artist: t.artist,
                    album: t.album,
                    cover: t.cover,
                    durationMs: t.durationMs,
                    mediaMid: t.mediaMid,
                    vip: t.vip,
                  })
                }
                onMore={(e, row) => {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  setMenu({ x: r.right - 215, y: r.bottom + 4, row });
                }}
                onContextMenu={(e, row) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, row });
                }}
                onOpenDetail={handleOpenRowDetail}
              />
            ) : category === "artist" && typed.artists.length > 0 ? (
              <ArtistSearchGrid
                source={source}
                items={typed.artists}
                loading={recLoading}
                onSelect={(artist) => void openSearchedArtist(artist, 1)}
              />
            ) : category === "album" && typed.albums.length > 0 ? (
              <AlbumSearchGrid
                source={source}
                items={typed.albums}
                loading={recLoading}
                onSelect={(album) => void openSearchedAlbum(album, 1)}
              />
            ) : category === "playlist" && typed.playlists.length > 0 ? (
              <PlaylistSearchGrid
                source={source}
                items={typed.playlists}
                loading={recLoading}
                onSelect={(pl) => void openSearchedPlaylist(pl)}
              />
            ) : null}

            {rec?.origin === "top" && rec.recHasMore && (
              <div className="flex justify-center pt-1 pb-2">
                <button
                  className="btn-secondary !py-1.5 !px-4"
                  disabled={recLoading}
                  onClick={() =>
                    rec.topId != null &&
                    loadToplist(
                      { id: rec.topId, name: rec.title, cover: rec.cover },
                      (rec.recPage ?? 1) + 1,
                    )
                  }
                >
                  {recLoading ? <Loader2 size={13} className="animate-spin" /> : null}
                  {tr("加载更多", "Load More")}
                </button>
              </div>
            )}
            {(rec?.origin === "artist" || rec?.origin === "album") &&
              rec.recHasMore &&
              rec.collectionId != null && (
                <div className="flex justify-center pt-2 pb-2">
                  <button
                    className="btn-secondary !py-1.5 !px-4"
                    disabled={recLoading}
                    onClick={() => {
                      const nextPage = (rec.recPage ?? 1) + 1;
                      if (rec.origin === "artist") {
                        void openSearchedArtist(
                          {
                            source,
                            id: String(rec.collectionId),
                            name: rec.title,
                            cover: rec.cover,
                            alias: "",
                            songCount: 0,
                            albumCount: 0,
                          },
                          nextPage
                        );
                      } else {
                        void openSearchedAlbum(
                          {
                            source,
                            id: String(rec.collectionId),
                            name: rec.title,
                            artist: rec.subtitle,
                            cover: rec.cover,
                            publishTime: "",
                            songCount: 0,
                          },
                          nextPage
                        );
                      }
                    }}
                  >
                    {recLoading ? <Loader2 size={13} className="animate-spin" /> : null}
                    {tr("加载更多", "Load More")}
                  </button>
                </div>
              )}
            {hasMore && !rec && (
              <div className="flex justify-center pt-3 pb-2">
                <button
                  className="btn-secondary !py-1.5 !px-4"
                  disabled={searching}
                  onClick={() => {
                    const q = useStore.getState().lastKw[source] || kw;
                    void searchOnlineTyped(source, q, category, true);
                  }}
                >
                  {searching ? <Loader2 size={13} className="animate-spin" /> : null}
                  {tr("加载更多", "Load More")}
                </button>
              </div>
            )}
          </div>
          <LocateCurrentPill show={isSongTableMode && pill.show} onClick={pill.locate} className="absolute bottom-3 left-1/2 -translate-x-1/2" />
        </ViewShell>

        {/* 右键菜单 */}
      {menu && (
        <RowMenu
          menu={menu}
          onClose={() => setMenu(null)}
          menuAction={menuAction}
          onAddToPlaylist={(row) => setPickerRows([row])}
        />
      )}

      {/* 添加到播放列表弹窗（单行右键 / 批量多选共用） */}
      <PlaylistPickerModal rows={pickerRows} onClose={() => setPickerRows(null)} />

      {/* 导入歌单弹窗（网易云 / QQ 音乐） */}
      <ImportPlaylistModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        list={importList}
        source={source}
        sourceName={sourceName}
      />

      {/* 扫码登录弹窗 */}
      <QrLoginModal source={qrSource} onClose={() => setQrSource(null)} />

      <PlaylistDownloadConfirmModal
        open={recDlConfirmOpen && rec != null}
        playlistName={rec?.title ?? ""}
        onlineCount={rows.length}
        onClose={() => setRecDlConfirmOpen(false)}
        onConfirm={() => {
          if (!rec || !rows.length) return;
          void downloadPlaylistBatch(
            rec.title,
            rows.map((r) => ({
              kind: r.kind,
              id: r.id,
              name: r.name,
              artist: r.artist,
              album: r.album,
              cover: r.cover,
              durationMs: r.durationMs,
              mediaMid: r.mediaMid,
            }))
          );
        }}
      />
    </>
  );
}
