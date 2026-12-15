import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Clock3,
  Disc3,
  Download,
  FolderOpen,
  FolderTree,
  Heart,
  Library,
  ListChecks,
  ListMusic,
  ListPlus,
  MoveVertical,
  Play,
  Search,
  Shuffle,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useStore } from "../store";
import { useI18n } from "../i18n";
import { api } from "../api";
import TrackList, { type SortKey } from "../components/TrackList";
import LibraryFolderRail from "../components/LibraryFolderRail";
import LibraryGridView from "../components/LibraryGridView";
import Modal from "../components/Modal";
import ViewShell from "../components/ViewShell";
import { ConfirmModal } from "../components/Dialogs";
import { matchSearch } from "../utils";
import {
  buildLibraryFolderTree,
  isTrackInFolder,
  type LibraryFolderNode,
} from "../utils/libraryFolders";
import type { PlaylistEntryMeta, TrackMeta } from "../types";

type Mode = "library" | "liked" | "recent" | "folder";

type MergedRowList = (
  | { type: "local"; t: TrackMeta }
  | { type: "online"; e: PlaylistEntryMeta }
)[];

const SORTS: { key: SortKey; zh: string; en: string }[] = [
  { key: "manual", zh: "手动排序", en: "Manual" },
  { key: "added", zh: "添加时间", en: "Date Added" },
  { key: "title", zh: "标题", en: "Title" },
  { key: "artist", zh: "艺术家", en: "Artist" },
  { key: "album", zh: "专辑", en: "Album" },
  { key: "duration", zh: "时长", en: "Duration" },
];

const META: Record<
  Mode,
  { zhTitle: string; enTitle: string; zhSub: string; enSub: string; icon: typeof Library }
> = {
  library: {
    zhTitle: "资料库",
    enTitle: "Library",
    zhSub: "你的全部音乐",
    enSub: "All your music",
    icon: Library,
  },
  liked: {
    zhTitle: "我喜欢",
    enTitle: "Liked",
    zhSub: "收藏的心动之歌",
    enSub: "Your favorite tracks",
    icon: Heart,
  },
  recent: {
    zhTitle: "最近播放",
    enTitle: "Recently Played",
    zhSub: "刚刚听过的旋律",
    enSub: "Music you heard lately",
    icon: Clock3,
  },
  folder: {
    zhTitle: "本地目录",
    enTitle: "Local Folder",
    zhSub: "本地目录歌单",
    enSub: "Local Folder Playlist",
    icon: FolderOpen,
  },
};

export default function LibraryView({ mode, folderKey }: { mode: Mode; folderKey?: string }) {
  const { tr, lang } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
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
  // 批量操作（本地 + 在线条目统一处理）
  const addToPlaylist = useStore((s) => s.addToPlaylist);
  const addTracksToPlaylist = useStore((s) => s.addTracksToPlaylist);
  const addOnlineTracksToPlaylist = useStore((s) => s.addOnlineTracksToPlaylist);
  const addToQueue = useStore((s) => s.addToQueue);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const createPlaylist = useStore((s) => s.createPlaylist);
  const playlists = useStore((s) => s.playlists);
  const toast = useStore((s) => s.toast);
  const openDetailPage = useStore((s) => s.openDetailPage);
  const deleteTrack = useStore((s) => s.deleteTrack);
  const deleteTracks = useStore((s) => s.deleteTracks);
  // 删除确认弹窗状态
  const [deleteTarget, setDeleteTarget] = useState<TrackMeta | null>(null);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  // 批量多选：key 与 unavailable/手动排序一致（track:<id> / netease:<rid>…）
  const [batchMode, setBatchMode] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  // 资料库展示形态：歌曲列表 / 专辑墙 / 艺术家网格（持久化）
  const [libraryTab, setLibraryTab] = useState<"tracks" | "albums" | "artists">(() => {
    try {
      const v = localStorage.getItem("rustmusic.libraryTab");
      if (v === "albums" || v === "artists") return v;
    } catch {}
    return "tracks";
  });
  const switchLibraryTab = (tab: "tracks" | "albums" | "artists") => {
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
  const [pickerOpen, setPickerOpen] = useState(false);
  const [newPlName, setNewPlName] = useState("");
  // “创建并添加”进行中：双击会创建两个同名歌单（后端不按名去重）
  const [creatingPl, setCreatingPl] = useState(false);
  // 默认排序“添加时间”（资料库=入库顺序；最近播放/我喜欢=列表时间，本地与在线归并）。
  // 资料库与我喜欢各自独立持久化当前排序；最近播放保持时间线语义，切页/重启回到最新播放优先
  const [recentSort, setRecentSort] = useState<{ key: SortKey; dir: 1 | -1 }>({
    key: "added",
    dir: -1,
  });
  const [folderSort, setFolderSort] = useState<{ key: SortKey; dir: 1 | -1 }>(() =>
    listSort.library.key === "manual" ? { key: "added", dir: -1 } : listSort.library
  );
  const activeSort =
    mode === "recent"
      ? recentSort
      : mode === "folder"
        ? folderSort
        : listSort[mode];
  const sortKey = activeSort.key;
  const dir = activeSort.dir;

  // 资料库子目录分类树（识别用户按子目录整理的本地分类与下载的歌单子目录）
  const folderTree = useMemo(
    () =>
      mode === "library"
        ? buildLibraryFolderTree(tracks, folders, lang)
        : { roots: [] as LibraryFolderNode[], byKey: new Map<string, LibraryFolderNode>(), hasCategories: false },
    [mode, tracks, folders, lang]
  );
  const allLocalCount = useMemo(
    () => (mode === "library" ? tracks.filter((t) => !t.missing).length : 0),
    [mode, tracks]
  );
  const selectedFolder = useMemo(() => {
    if (mode !== "library" || !libraryFolderKey) return null;
    const node = folderTree.byKey.get(libraryFolderKey);
    return node && node.totalCount > 0 ? node : null;
  }, [mode, libraryFolderKey, folderTree]);
  const activePinnedFolder =
    mode === "folder"
      ? pinnedFolders.find((f) => f.key === (folderKey ?? "")) ?? null
      : null;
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
  // 搜索防抖：每键击全表三字段过滤在万级曲库下是 15 万次字符串分配，
  // 180ms 合并到最后一击（输入框本身不受影响）
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 180);
    return () => clearTimeout(t);
  }, [search]);
  // Ctrl+F 聚焦本页搜索框（App 全局键分发 "rm:focus-search" 事件）
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const focus = () => searchInputRef.current?.focus();
    window.addEventListener("rm:focus-search", focus);
    return () => window.removeEventListener("rm:focus-search", focus);
  }, []);

  // 手动排序仅对“资料库/我喜欢”开放（最近播放是时间线语义，固定目录页按文件目录实时聚合）
  const orderList = mode === "liked" ? "liked" : "library";
  const manualMap = manualOrder[orderList] ?? {};
  const manualActive = sortKey === "manual" && (mode === "library" || mode === "liked");

  // 手动序号：本地/在线行统一取 manual_order 里的 pos（0 = 无记录）
  const rowManualPos = (
    r: { type: "local"; t: TrackMeta } | { type: "online"; e: PlaylistEntryMeta }
  ) =>
    manualMap[
      r.type === "local"
        ? rowKeyOf({ kind: "local", trackId: r.t.id })
        : rowKeyOf({ kind: r.e.kind, onlineId: r.e.onlineId })
    ] ?? 0;

  // “我喜欢” = 本地喜欢（含文件已移除的软删除记录，仅为记录不删） + 在线喜欢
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

  // “最近播放”的在线曲目部分（含本地软删除记录：文件没了记录还在）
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
    if (mode === "liked") {
      // 喜欢：文件被移出文件夹的曲目保留显示（missing 记录仍在 tracks 表）
      list = tracks.filter((t) => t.liked);
    } else if (mode === "recent") {
      list = tracks.filter((t) => t.lastPlayed > 0);
    } else if (mode === "folder") {
      list = effectiveFolderKey
        ? tracks.filter((t) => !t.missing && isTrackInFolder(t.path, effectiveFolderKey))
        : [];
    } else {
      // 资料库：只显示文件存在的曲目；选中目录分类时按该目录（含子目录）筛选
      list = tracks.filter(
        (t) =>
          !t.missing &&
          (!effectiveFolderKey || isTrackInFolder(t.path, effectiveFolderKey))
      );
    }
    return list.filter((t) => matchSearch(t, debouncedSearch));
  }, [tracks, mode, effectiveFolderKey, debouncedSearch]);

  // 排序键的统一取值：本地与在线行都给出可比较值（字符串用 localeCompare，
  // 数字直接相减），归并排序对所有键生效——此前只有“添加时间”走归并，
  // 其他键在线条目不参与排序，表现为“只排了部分歌曲”
  const rowKeys = (
    r: { type: "local"; t: TrackMeta } | { type: "online"; e: PlaylistEntryMeta },
    mode: Mode,
    key: SortKey
  ): string | number => {
    const t = r.type === "local" ? r.t : null;
    const e = r.type === "online" ? r.e : null;
    switch (key) {
      case "manual":
        // 手动顺序：持久序号在前，未记录的新增行按添加时间排在其后
        return rowManualPos(r) > 0
          ? rowManualPos(r)
          : mode === "liked"
            ? -(t ? t.likedAt : (e!.likedAt ?? 0))
            : -(t ? t.id : 0);
      case "added":
        // 按视图取义：资料库=入库顺序；最近播放=最近播放时间；我喜欢=喜欢时间
        if (mode === "liked") return t ? t.likedAt : (e!.likedAt ?? 0);
        if (mode === "recent") return t ? t.lastPlayed : (e!.lastPlayed ?? 0);
        return t ? t.id : 0; // 资料库无在线条目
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
    [lang]
  );

  const rowCmp = (
    a: { type: "local"; t: TrackMeta } | { type: "online"; e: PlaylistEntryMeta },
    b: { type: "local"; t: TrackMeta } | { type: "online"; e: PlaylistEntryMeta }
  ) => {
    const ka = rowKeys(a, mode, sortKey);
    const kb = rowKeys(b, mode, sortKey);
    // 方向 dir 只在外层 rows.sort 处统一乘一次（此处再乘会变 dir²=1，
    // 数字键永远升序、方向切换失效）；手动排序统一升序
    const d =
      typeof ka === "string" || typeof kb === "string"
        ? collator.compare(String(ka), String(kb))
        : (ka as number) - (kb as number);
    if (d !== 0) return d;
    // 并列项：本地在前，保持稳定
    return a.type === b.type ? 0 : a.type === "local" ? -1 : 1;
  };

  // 资料库视图无在线条目，直接排序本地曲目；
  // 我喜欢/最近播放统一归并排序（本地与在线交叉成一条序列）
  const mergedRows = useMemo(() => {
    if (mode !== "recent" && mode !== "liked") return [];
    const onlineEntries = mode === "recent" ? onlineRecentEntries : onlineLikedEntries;
    const rows: (
      | { type: "local"; t: TrackMeta }
      | { type: "online"; e: PlaylistEntryMeta }
    )[] = [
      ...filtered.map((t) => ({ type: "local" as const, t })),
      ...onlineEntries.map((e) => ({ type: "online" as const, e })),
    ];
    rows.sort((a, b) => (sortKey === "manual" ? 1 : dir) * rowCmp(a, b));
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sortKey, dir, filtered, onlineRecentEntries, onlineLikedEntries, manualMap, collator]);

  // 资料库 / 固定本地目录视图的本地排序结果（直接比较 TrackMeta，避免 O(N log N) 临时包装对象分配）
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
  }, [filtered, mode, sortKey, dir, manualMap, collator]);

  const meta = META[mode];
  const title =
    mode === "folder"
      ? activePinnedFolder?.name ?? tr("本地目录", "Local Folder")
      : tr(meta.zhTitle, meta.enTitle);
  const sub =
    mode === "folder"
      ? activePinnedFolder?.path ?? tr(meta.zhSub, meta.enSub)
      : tr(meta.zhSub, meta.enSub);
  const Icon = meta.icon;
  // “最近播放”追加在线曲目；“我喜欢”追加在线喜欢
  const onlineEntries = mode === "recent" ? onlineRecentEntries : onlineLikedEntries;
  // 归并模式（时间排序）下整页可播放序列：本地曲目转 local 伪条目，统一走 playEntries
  const mergedEntries = useMemo(() => {
    if (mergedRows.length !== 0) {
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
          : r.e
      );
    }
    return [];
  }, [mergedRows]);
  const totalSecs = useMemo(
    () =>
      Math.floor(
        filtered.reduce((a, t) => a + t.duration, 0) +
          onlineEntries.reduce((a, e) => a + e.duration, 0)
      ),
    [filtered, onlineEntries]
  );
  const hrs = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const totalDesc =
    totalSecs >= 3600
      ? tr(`${hrs} 小时 ${mins} 分钟`, `${hrs} hr ${mins} min`)
      : tr(`${Math.floor(totalSecs / 60)} 分钟`, `${Math.floor(totalSecs / 60)} min`);
  const totalCount = filtered.length + onlineEntries.length;
  // 播放全部 / 随机：归并模式播完整交叉序列，否则只播本地曲目
  const playAll = (random: boolean) => {
    if (mergedEntries.length) {
      playEntries(
        mergedEntries,
        random ? Math.floor(Math.random() * mergedEntries.length) : 0
      );
    } else if (sortedTracks.length) {
      playTracks(
        sortedTracks,
        random ? Math.floor(Math.random() * sortedTracks.length) : 0
      );
    }
  };

  // 全量行序列（未搜索过滤；搜索过滤时拖拽提交仍需知道完整顺序）
  const allRows = useMemo<MergedRowList>(() => {
    if (mode === "liked") {
      const localAll = tracks.filter((t) => t.liked);
      return [
        ...localAll.map((t) => ({ type: "local" as const, t })),
        ...likedOnline.map((e) => ({ type: "online" as const, e })),
      ];
    }
    if (mode === "library") {
      return tracks
        .filter((t) => !t.missing)
        .map((t) => ({ type: "local" as const, t }));
    }
    return [];
  }, [mode, tracks, likedOnline]);

  // 拖拽提交：按渲染序列重排。行序列用 key 表达（track:<id> /
  // netease:<rid> / qq:<rid>），与 manual_order 一致。
  // 搜索过滤时渲染序列只有可见行——按拖拽结果推算全量顺序：
  // 被拖行插入目标位置，其余行保持原相对顺序（未在可见集里的行位置不动）
  const dragRows = useMemo<MergedRowList>(() => {
    if (mode === "recent" || mode === "folder") return [];
    if (mode === "liked") return mergedRows;
    // 资料库：本地行（无在线条目）
    return sortedTracks.map((t) => ({ type: "local" as const, t }));
  }, [mode, mergedRows, sortedTracks]);

  const keyOfRow = (r: MergedRowList[number]) =>
    r.type === "local"
      ? rowKeyOf({ kind: "local", trackId: r.t.id })
      : rowKeyOf({ kind: r.e.kind, onlineId: r.e.onlineId });

  // ---------- 批量操作（资料库/本地目录=本地；我喜欢/最近播放=本地+在线归并行） ----------
  const batchRows = useMemo(() => {
    if (mode === "library" || mode === "folder")
      return sortedTracks.map((t) => ({
        key: `track:${t.id}`,
        type: "local" as const,
        t,
      }));
    return mergedRows.map((r) =>
      r.type === "local"
        ? { key: `track:${r.t.id}`, type: "local" as const, t: r.t }
        : { key: `${r.e.kind}:${r.e.onlineId}`, type: "online" as const, e: r.e }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sortedTracks, mergedRows]);
  const selectedBatch = batchRows.filter((r) => sel.has(r.key));
  const selectedLocalTracks = selectedBatch.filter((r) => r.type === "local") as {
    type: "local";
    t: TrackMeta;
  }[];

  const toggleSelKey = (key: string) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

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
    const items: import("../types").QueueItem[] = [];
    for (const r of selectedBatch) {
      if (r.type === "local") items.push({ kind: "track", id: r.t.id });
      else {
        const q = st.entryToQueueItem(r.e);
        if (q) items.push(q);
      }
    }
    if (items.length) {
      useStore.setState((s) => ({ queue: [...s.queue, ...items] }));
    }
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
    const list = selectedBatch.filter((r) => r.type === "online");
    if (!list.length) {
      toast(
        tr("所选曲目都是本地文件，无需下载", "All selected tracks are local files"),
        "info",
      );
      return;
    }
    setSel(new Set());
    setBatchMode(false);
    // downloadOnline 永不 reject（错误已 toast），返回成功与否——
    // 行级 try/catch 在这里是死代码，改为统计失败数汇总提示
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
    // 本地与在线条目均走单事务批量入库，消除百首级逐条串行 IPC 与重复刷新卡顿
    const localIds = selectedBatch
      .filter((r) => r.type === "local")
      .map((r) => (r as { type: "local"; t: TrackMeta }).t.id);
    if (localIds.length) await addTracksToPlaylist(pid, localIds);
    const onlineRows = selectedBatch
      .filter((r): r is Extract<typeof r, { type: "online" }> => r.type === "online")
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
    // 渲染序列（可能被搜索过滤）重排
    const visible = [...rows];
    const [moved] = visible.splice(from, 1);
    visible.splice(to, 0, moved);
    // 与渲染序列同源（防抖后的值）：搜索或按子目录筛选时渲染的只是子集，
    // 按全量合并插位，避免覆盖未显示曲目的手动序
    if (!debouncedSearch && !effectiveFolderKey) {
      // 无过滤：渲染序列即全量，直接存
      saveManualOrder(orderList, visible.map(keyOfRow));
      return;
    }
    // 有过滤：全量序列先按手动序排列（避免覆盖未在过滤集里的行的手动序），
    // 再移除被拖行并插到目标锚点前
    const sortedAll = [...allRows].sort((a, b) => {
      const ka = rowKeys(a, mode, "manual");
      const kb = rowKeys(b, mode, "manual");
      const d = (ka as number) - (kb as number);
      if (d !== 0) return d;
      return a.type === b.type ? 0 : a.type === "local" ? -1 : 1;
    });
    const full = sortedAll.map(keyOfRow);
    const movedKey = keyOfRow(moved);
    const anchorKey = to < visible.length - 1 ? keyOfRow(visible[to + 1]) : null;
    const without = full.filter((k) => k !== movedKey);
    const anchorIdx = anchorKey ? without.indexOf(anchorKey) : -1;
    const insertAt = anchorIdx >= 0 ? anchorIdx : without.length;
    without.splice(insertAt, 0, movedKey);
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
    // 切入手动排序时退出批量多选（手动模式下批量按钮会被禁用）
    if (k === "manual" && batchMode) {
      setBatchMode(false);
      setSel(new Set());
    }
    // 首次切入“手动排序”且尚无历史手动序：以当前排序下的全量序列作为初始基准，
    // 避免首次点击列表跳序；若已有历史手动序则直接恢复，绝不覆盖
    if (
      k === "manual" &&
      (mode === "library" || mode === "liked") &&
      manualOrderLoaded[orderList] &&
      Object.keys(manualMap).length === 0 &&
      allRows.length > 0
    ) {
      const baseline = [...allRows].sort(
        (a, b) => (sortKey === "manual" ? 1 : dir) * rowCmp(a, b)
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
      (a, b) => m * rowCmp({ type: "local", t: a }, { type: "local", t: b })
    );
    playTracks(ordered, 0);
  };

  const headerContent = (
    <>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 anim-rise">
            <div
              className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-3)] tracking-widest uppercase mb-1 min-w-0"
              title={mode === "folder" ? activePinnedFolder?.path : undefined}
            >
              <Icon size={12} className="text-[var(--accent)] shrink-0" />
              <span className={mode === "folder" ? "truncate normal-case tracking-normal font-medium" : ""}>
                {sub}
              </span>
              {mode === "library" && scan.active && (
                <span className="text-[var(--accent)] tracking-normal flex items-center gap-1.5 ml-1 shrink-0">
                  · <LoaderSpin /> {tr("扫描中", "Scanning")}{" "}
                  {scan.total ? `${scan.done}/${scan.total}` : ""}
                </span>
              )}
            </div>
            <div className="flex items-baseline gap-3">
              <h1 className="text-[28px] font-extrabold leading-none tracking-tight text-[var(--ink)] truncate">
                {title}
              </h1>
              <div className="flex items-center gap-2 text-[12px] text-[var(--ink-2)] shrink-0">
                <span className="tabular-nums">
                  {tr(
                    `${totalCount} 首`,
                    `${totalCount} ${totalCount === 1 ? "track" : "tracks"}`
                  )}
                </span>
                {totalSecs > 0 && (
                  <>
                    <span className="w-1 h-1 rounded-full bg-[var(--ink-3)]" />
                    <span className="tabular-nums">{totalDesc}</span>
                  </>
                )}
              </div>
            </div>
            {mode === "library" && !folders.length && !scan.active && (
              <p className="text-[12px] text-[var(--ink-3)] mt-2">
                {tr(
                  "添加音乐文件夹，或直接把文件 / 文件夹拖进窗口",
                  "Add a music folder, or drag and drop audio files / folders here"
                )}
              </p>
            )}
          </div>

          {/* 资料库右上角：歌曲/专辑/艺术家视图切换 + 目录分类折叠开关 */}
          {mode === "library" && (
            <div className="flex items-center gap-2 shrink-0">
              <div
                className={
                  isSkeuo
                    ? "flex items-center p-0.5 rounded-xl bg-[var(--sk-groove-bg)] border border-[var(--sk-groove-border)] shadow-[var(--sk-groove-shadow)]"
                    : "flex items-center p-0.5 rounded-xl bg-[var(--shade)] border border-[var(--line)]"
                }
              >
                {(
                  [
                    { key: "tracks", zh: "歌曲", en: "Tracks", icon: ListMusic },
                    { key: "albums", zh: "专辑", en: "Albums", icon: Disc3 },
                    { key: "artists", zh: "艺术家", en: "Artists", icon: Users },
                  ] as const
                ).map(({ key, zh, en, icon: TabIcon }) => {
                  const active = libraryTab === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => switchLibraryTab(key)}
                      className={`h-7 px-2.5 rounded-lg flex items-center gap-1.5 text-[11.5px] transition-all ${
                        active
                          ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold shadow-sm"
                          : "text-[var(--ink-3)] hover:text-[var(--ink)]"
                      }`}
                    >
                      <TabIcon size={12.5} />
                      {tr(zh, en)}
                    </button>
                  );
                })}
              </div>
              {folderTree.roots.length > 0 && !showFolderRail && selectedFolder && (
                <button
                  type="button"
                  onClick={() => setLibraryFolderKey(null)}
                  title={tr("点击清除目录筛选，回到全部歌曲", "Click to clear folder filter")}
                  className={`chip !px-2.5 !py-1.5 !text-[11.5px] flex items-center gap-1.5 max-w-[180px] ${
                    isSkeuo
                      ? "active"
                      : "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                  }`}
                >
                  <FolderOpen size={12} className="shrink-0" />
                  <span className="truncate">{selectedFolder.name}</span>
                  <X size={11} className="shrink-0 opacity-80" />
                </button>
              )}
              {folderTree.roots.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLibraryFolderRailOpen(!showFolderRail)}
                  title={
                    showFolderRail
                      ? tr("收起左侧目录分类栏", "Hide folder tree")
                      : tr("展开左侧目录分类栏（按本地文件夹分类浏览）", "Show folder tree")
                  }
                  className={
                    isSkeuo
                      ? `btn-secondary !px-3 !py-1.5 !text-[12px] ${
                          showFolderRail ? "!text-[var(--accent-strong)]" : ""
                        }`
                      : `btn-secondary !px-3 !py-1.5 !text-[12px] ${
                          showFolderRail
                            ? "!text-[var(--accent-strong)] !border-[var(--accent)] !bg-[var(--accent-weak)]"
                            : ""
                        }`
                  }
                  style={
                    isSkeuo && showFolderRail
                      ? {
                          background: "var(--sk-pressed-bg)",
                          borderColor: "var(--sk-pressed-border)",
                          boxShadow: "var(--sk-pressed-shadow)",
                        }
                      : undefined
                  }
                >
                  <FolderTree size={13} />
                  {tr("目录分类", "Folders")}
                </button>
              )}
            </div>
          )}

          {/* 固定目录页右上角：打开目录 / 另存为普通歌单 / 移出播放列表区 */}
          {mode === "folder" && activePinnedFolder && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                className="btn-secondary !px-2.5 !py-1.5 !text-[12px]"
                onClick={() =>
                  api
                    .openFolder(activePinnedFolder.path)
                    .catch((e) => toast(String(e), "error"))
                }
                title={tr("在系统文件管理器中打开此目录", "Open in file manager")}
              >
                <FolderOpen size={13} />
                {tr("打开目录", "Open Folder")}
              </button>
              <button
                type="button"
                className="btn-secondary !px-2.5 !py-1.5 !text-[12px]"
                disabled={sortedTracks.length === 0}
                onClick={() =>
                  void convertFolderToPlaylist(
                    activePinnedFolder.path,
                    activePinnedFolder.name
                  )
                }
                title={tr(
                  "将本目录歌曲另存为一个可自由编辑的普通播放列表",
                  "Save tracks in this folder as a regular editable playlist"
                )}
              >
                <ListMusic size={13} />
                {tr("另存为歌单", "Save as Playlist")}
              </button>
              <button
                type="button"
                className="btn-ghost !px-2.5 !py-1.5 !text-[12px] text-[var(--ink-3)] hover:!text-[#e0533f]"
                onClick={() => unpinFolderFromPlaylists(activePinnedFolder.key)}
                title={tr(
                  "从侧边栏播放列表区移出（不会删除本地音乐文件）",
                  "Remove from Playlists sidebar (files on disk are untouched)"
                )}
              >
                <Trash2 size={13} />
                {tr("移出", "Remove")}
              </button>
            </div>
          )}
        </div>

        {/* 统一控制栏：窄窗自动优雅折行，宽屏单行排布 */}
        <div className="flex items-center gap-2 gap-y-2 mt-3.5 w-full flex-wrap min-w-0">
          {(sortedTracks.length > 0 || mergedEntries.length > 0) && (
            <>
              <button className="btn-primary shrink-0 !px-3 !py-1.5 !text-[12px]" onClick={() => playAll(false)}>
                <Play size={13} className="fill-current" />
                {tr("播放全部", "Play All")}
              </button>
              <button
                className="btn-secondary shrink-0 !px-2.5 !py-1.5 !text-[12px]"
                onClick={() => playAll(true)}
              >
                <Shuffle size={13} />
                {tr("随机", "Shuffle")}
              </button>
              {!showGrid && (
                <button
                  className={`btn-secondary shrink-0 !px-2.5 !py-1.5 !text-[12px] ${batchMode ? "!text-[var(--accent)] !border-[var(--accent)]" : ""}`}
                  disabled={manualActive}
                  title={
                    manualActive
                      ? tr("手动排序模式下不可多选", "Batch select disabled in Manual sort")
                      : tr(
                          "批量选择：加入播放列表 / 队列 / 下载",
                          "Batch select: add to playlist, queue, or download"
                        )
                  }
                  onClick={() => {
                    setBatchMode(!batchMode);
                    setSel(new Set());
                  }}
                >
                  <ListChecks size={13} />
                  {batchMode ? tr("退出批量", "Exit Batch") : tr("批量管理", "Batch")}
                </button>
              )}

              <div className="w-px h-4 bg-[var(--line)] mx-0.5 shrink-0" />
            </>
          )}

          {/* 排序标签 */}
          <div className="flex items-center gap-1 flex-wrap">
            <span className="text-[11px] text-[var(--ink-3)] mr-0.5 shrink-0">
              {tr("排序", "Sort")}
            </span>
            {SORTS.filter(
              (s) =>
                (s.key !== "manual" || ((mode === "library" || mode === "liked") && !showGrid)) &&
                (!showGrid || s.key === "added" || s.key === "title" || s.key === "artist" || s.key === "duration")
            ).map((s) => (
              <button
                key={s.key}
                onClick={() => onSort(s.key)}
                className={`chip shrink-0 !px-2.5 !py-1 !text-[11.5px] ${
                  isSkeuo
                    ? sortKey === s.key
                      ? "active"
                      : ""
                    : sortKey === s.key
                      ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                      : "text-[var(--ink-3)] hover:text-[var(--ink-2)] hover:bg-[var(--shade-hover)]"
                }`}
              >
                {s.key === "manual" && <MoveVertical size={11} className="mr-0.5 -ml-0.5 inline" />}
                {showGrid && s.key === "duration" ? tr("曲目数", "Tracks") : tr(s.zh, s.en)}
                {sortKey === s.key && s.key !== "manual" && (
                  <span className="ml-0.5">{dir === 1 ? "↑" : "↓"}</span>
                )}
              </button>
            ))}
            {manualActive && !showGrid && (
              <span className="text-[10px] text-[var(--ink-3)] ml-0.5 shrink-0">
                {tr("可拖动调序", "Drag to reorder")}
              </span>
            )}
          </div>

          {/* 右侧搜索框：自适应宽度 */}
          <div className="relative ml-auto min-w-[150px] max-w-[240px] flex-1">
            <Search
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-3)]"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("搜索歌曲、专辑… (Ctrl+F)", "Search tracks, albums… (Ctrl+F)")}
              className={
                isLiquid
                  ? "w-full h-8 rounded-xl liquid-input pl-8 pr-7 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
                  : "w-full h-8 rounded-lg bg-[var(--shade)] border border-[var(--line)] pl-8 pr-7 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
              }
            />
            {search && (
              <button
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--ink-3)] hover:text-[var(--ink)]"
                onClick={() => setSearch("")}
                title={tr("清除搜索", "Clear search")}
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
    </>
  );

  return (
    <>
      <ViewShell
        uiTheme={uiTheme}
        header={headerContent}
        headerClass="px-8 pt-6 pb-4 shrink-0"
        liquidHeaderClass="px-5 pt-4 pb-4 shrink-0"
        bottomPadding={isSkeuo ? "pb-[96px]" : "pb-[86px]"}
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

          <div className="flex-1 min-w-0 flex flex-col overflow-x-auto">
            {/* 资料库选中某个本地目录时的上下文操作条（三套主题统一材质适配） */}
            {mode === "library" && selectedFolder && (
              <div
                className={
                  isSkeuo
                    ? "flex items-center gap-2 px-4 py-2 shrink-0 border-b border-[var(--sk-divider)] shadow-[0_1px_0_var(--sk-divider-hi)] bg-[var(--shade)]"
                    : isLiquid
                      ? "flex items-center gap-2 px-5 py-2 shrink-0 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)]"
                      : "flex items-center gap-2 px-5 py-2 shrink-0 border-b border-[var(--line)] bg-[var(--shade)]/50"
                }
              >
                <FolderOpen size={14} className="text-[var(--accent)] shrink-0" />
                <div className="min-w-0 flex-1 flex items-center gap-2">
                  <span
                    className="text-[12.5px] font-semibold text-[var(--ink)] truncate"
                    title={selectedFolder.fullPath}
                  >
                    {selectedFolder.relPath || selectedFolder.name}
                  </span>
                  <span className="text-[11px] text-[var(--ink-3)] tabular-nums shrink-0">
                    {tr(`${filtered.length} 首`, `${filtered.length} tracks`)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedFolderPinned) {
                      unpinFolderFromPlaylists(selectedFolder.key);
                    } else {
                      pinFolderToPlaylists(selectedFolder.fullPath, selectedFolder.name);
                    }
                  }}
                  className={
                    selectedFolderPinned
                      ? "btn-secondary !py-1 !px-2.5 !text-[11.5px] !text-[var(--accent-strong)] !border-[var(--accent)] shrink-0"
                      : "btn-secondary !py-1 !px-2.5 !text-[11.5px] shrink-0"
                  }
                  title={
                    selectedFolderPinned
                      ? tr("已固定到侧边栏播放列表区（点击移出）", "Pinned in Playlists (click to remove)")
                      : tr("将该目录添加到侧边栏播放列表区（实时同步目录曲目）", "Add this folder to Playlists sidebar (live synced)")
                  }
                >
                  {selectedFolderPinned ? <Check size={12} /> : <ListPlus size={12} />}
                  {selectedFolderPinned
                    ? tr("已在播放列表区", "In Playlists")
                    : tr("添加到播放列表区", "Add to Playlists")}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    api
                      .openFolder(selectedFolder.fullPath)
                      .catch((e) => toast(String(e), "error"))
                  }
                  className="btn-ghost !py-1 !px-2 !text-[11.5px] text-[var(--ink-2)] shrink-0"
                  title={tr("在文件管理器中打开目录", "Open in file manager")}
                >
                  <FolderOpen size={12} />
                  {tr("打开目录", "Open")}
                </button>
                <button
                  type="button"
                  onClick={() => setLibraryFolderKey(null)}
                  className="btn-ghost !py-1 !px-2 !text-[11.5px] text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0"
                  title={tr("返回全部歌曲", "Show all tracks")}
                >
                  <X size={12} />
                  {tr("全部", "All")}
                </button>
              </div>
            )}

            {!showGrid && (sortedTracks.length > 0 || mergedRows.length > 0) && (
              <div
                className={
                  isLiquid
                    ? "grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-10 px-5 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)] text-[11px] text-[var(--ink-3)] tracking-wider font-semibold select-none shrink-0"
                    : "grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-9 px-6 border-b border-[var(--line)] text-[11px] font-semibold text-[var(--ink-3)] tracking-wider select-none shrink-0"
                }
              >
                <span className="text-center">#</span>
                <span className="pl-1">{tr("歌曲", "TITLE")}</span>
                <span>{tr("专辑", "ALBUM")}</span>
                <span className="text-right">{tr("时长", "TIME")}</span>
                <span className="text-right pr-2">{tr("操作", "ACTIONS")}</span>
              </div>
            )}
          {/* 批量操作栏：多选模式下显示 */}
          {!showGrid && batchMode && (
            <div className="flex items-center gap-2 px-5 py-2.5 border-b border-[var(--line)] shrink-0 flex-wrap">
              <span className="text-[12.5px] text-[var(--ink-2)] mr-1">
                {tr(`已选 ${sel.size} 首`, `${sel.size} selected`)}
              </span>
              <button
                className="btn-secondary !py-1.5 !px-3"
                disabled={!batchRows.length}
                onClick={() => setSel(new Set(batchRows.map((r) => r.key)))}
                title={tr("全选当前列表（Ctrl+A）", "Select all in view (Ctrl+A)")}
              >
                <ListChecks size={13} />
                {tr("全选", "Select All")}
              </button>
              <button
                className="btn-secondary !py-1.5 !px-3"
                disabled={!selectedBatch.length}
                onClick={async () => {
                  const wantLike = mode !== "liked";
                  const localIds = selectedLocalTracks.map((r) => r.t.id);
                  const onlineRows = selectedBatch.filter(
                    (r): r is Extract<typeof r, { type: "online" }> => r.type === "online"
                  );
                  let okCount = 0;
                  if (localIds.length) {
                    const idSet = new Set(localIds);
                    const prevLiked = new Map(
                      useStore.getState().tracks
                        .filter((t) => idSet.has(t.id))
                        .map((t) => [t.id, t.liked])
                    );
                    const prevCurLiked = useStore.getState().current?.liked ?? false;
                    useStore.setState((s) => ({
                      tracks: s.tracks.map((t) =>
                        idSet.has(t.id) ? { ...t, liked: wantLike } : t
                      ),
                      current:
                        s.current?.kind === "track" && s.current.id != null && idSet.has(s.current.id)
                          ? { ...s.current, liked: wantLike }
                          : s.current,
                    }));
                    try {
                      await api.likeTracks(localIds, wantLike);
                      okCount += localIds.length;
                    } catch (e) {
                      useStore.setState((s) => ({
                        tracks: s.tracks.map((t) =>
                          prevLiked.has(t.id) ? { ...t, liked: prevLiked.get(t.id)! } : t
                        ),
                        current:
                          s.current?.kind === "track" && s.current.id != null && idSet.has(s.current.id)
                            ? { ...s.current, liked: prevCurLiked }
                            : s.current,
                      }));
                      toast(String(e), "error");
                    }
                  }
                  const st = useStore.getState();
                  for (const r of onlineRows) {
                    const key = `${r.e.kind}-${r.e.onlineId ?? ""}`;
                    const isLiked = !!st.savedOnline[key];
                    if (isLiked === wantLike) {
                      okCount++;
                      continue;
                    }
                    await st.toggleLikeOnline({
                      kind: r.e.kind as "netease" | "qq" | "kugou" | "bilibili" | "navidrome",
                      id: r.e.kind === "netease" ? Number(r.e.onlineId) : (r.e.onlineId ?? ""),
                      name: r.e.title,
                      artist: r.e.artist,
                      album: r.e.album,
                      cover: r.e.cover,
                      durationMs: Math.round(r.e.duration * 1000),
                      mediaMid: r.e.mediaMid,
                      vip: r.e.vip,
                    });
                    okCount++;
                  }
                  if (okCount > 0) {
                    toast(
                      wantLike
                        ? tr(`已喜欢 ${okCount} 首歌曲`, `Liked ${okCount} ${okCount === 1 ? "track" : "tracks"}`)
                        : tr(`已取消喜欢 ${okCount} 首歌曲`, `Unliked ${okCount} ${okCount === 1 ? "track" : "tracks"}`),
                      "success"
                    );
                  }
                  if (!wantLike) {
                    setSel(new Set());
                    setBatchMode(false);
                  }
                }}
              >
                <Heart size={13} />
                {mode === "liked" ? tr("取消喜欢", "Unlike") : tr("喜欢", "Like")}
              </button>
              <button
                className="btn-secondary !py-1.5 !px-3"
                disabled={!sel.size}
                onClick={() => setPickerOpen(true)}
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
                {tr("下载到本地", "Download")}
              </button>
              {(mode === "library" || mode === "folder") && (
                <button
                  className="btn-secondary !py-1.5 !px-3 !text-[#e0533f] hover:!bg-[#e0533f]/10"
                  disabled={!selectedLocalTracks.length}
                  onClick={() => setBatchDeleteOpen(true)}
                  title={tr("从硬盘上永久删除选中的歌曲文件", "Permanently delete selected files from disk")}
                >
                  <Trash2 size={13} />
                  {tr("从硬盘删除", "Delete")}
                </button>
              )}
              <button
                className="btn-ghost !py-1.5 !px-3 text-[12.5px]"
                onClick={() => setSel(new Set())}
                disabled={!sel.size}
              >
                {tr("清除选择", "Clear")}
              </button>
              <span className="text-[11px] text-[var(--ink-3)] ml-auto">
                {tr(
                  '点击行勾选 / 取消，再点"批量选择"退出',
                  'Click rows to select/deselect, then click "Exit Batch"'
                )}
              </span>
            </div>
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
              tracks={sortedTracks}
              inCard
              onlineEntries={onlineEntries}
              mergedRows={mergedRows.length ? mergedRows : undefined}
              dragSortable={manualActive && !batchMode}
              onDragReorder={manualActive ? onDragReorder : undefined}
              selection={{
                active: batchMode,
                keys: sel,
                onToggle: toggleSelKey,
              }}
              onMetaClick={(field, text) => openDetailPage(field, text)}
              onPlayMerged={
                mergedEntries.length ? (idx) => playEntries(mergedEntries, idx) : undefined
              }
              onDeleteTrack={mode === "library" || mode === "folder" ? (t) => setDeleteTarget(t) : undefined}
              emptyHint={
                mode === "library"
                  ? selectedFolder
                    ? tr("该目录下没有匹配的歌曲", "No matching tracks in this folder")
                    : tr("资料库还是空的", "Your library is empty")
                  : mode === "folder"
                    ? tr(
                        "该目录下暂无歌曲（可能尚未扫描或文件已移走）",
                        "No tracks found in this folder (check library folders or rescan)"
                      )
                    : mode === "liked"
                      ? tr("还没有喜欢的音乐", "No liked songs yet")
                      : tr("还没有播放记录", "No playback history yet")
              }
              emptyAction={
                mode === "library"
                  ? selectedFolder
                    ? { label: tr("查看全部歌曲", "Show All Tracks"), onClick: () => setLibraryFolderKey(null) }
                    : { label: tr("添加音乐文件夹", "Add Music Folder"), onClick: addFolderByDialog }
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

      {/* 批量加入播放列表弹窗（本地 + 在线条目混合写入） */}
      <Modal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title={
          selectedBatch.length > 1
            ? tr(`添加 ${selectedBatch.length} 首到播放列表`, `Add ${selectedBatch.length} Tracks to Playlist`)
            : tr("添加到播放列表", "Add to Playlist")
        }
        width={380}
      >
        <div className="flex flex-col gap-1.5 max-h-[260px] overflow-y-auto">
          {playlists.map((p) => (
            <button
              key={p.id}
              className="h-10 px-3 rounded-lg text-left text-[13px] text-[var(--ink)] hover:bg-[var(--shade)] flex items-center justify-between transition-colors"
              onClick={() => batchAddToPlaylist(p.id)}
            >
              <span className="truncate">{p.name}</span>
              <span className="text-[11px] text-[var(--ink-2)]">
                {tr(
                  `${p.entryCount ?? p.entries.length} 首`,
                  `${p.entryCount ?? p.entries.length} ${(p.entryCount ?? p.entries.length) === 1 ? "track" : "tracks"}`
                )}
              </span>
            </button>
          ))}
          {!playlists.length && (
            <div className="text-[12.5px] text-[var(--ink-2)] py-2">
              {tr("还没有播放列表，在下方创建", "No playlists yet. Create one below.")}
            </div>
          )}
        </div>
        <div className="flex gap-2 mt-3">
          <input
            type="text"
            value={newPlName}
            onChange={(e) => setNewPlName(e.target.value)}
            placeholder={tr("新播放列表名称", "New playlist name")}
            className={
              isLiquid
                ? "liquid-input flex-1 h-9 rounded-lg px-3 text-[13px]"
                : "flex-1 h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] px-3 text-[13px] focus:border-[var(--line)] outline-none"
            }
          />
          <button
            className="btn-secondary"
            disabled={creatingPl}
            onClick={async () => {
              if (creatingPl || !newPlName.trim() || !selectedBatch.length) return;
              setCreatingPl(true);
              try {
                const pid = await createPlaylist(newPlName.trim());
                if (pid >= 0) await batchAddToPlaylist(pid);
              } finally {
                setCreatingPl(false);
              }
              setNewPlName("");
            }}
          >
            {tr("创建并添加", "Create & Add")}
          </button>
        </div>
      </Modal>

      {/* 单曲从硬盘删除确认弹窗 */}
      <ConfirmModal
        open={!!deleteTarget}
        title={tr("从硬盘删除歌曲", "Delete Song from Disk")}
        confirmText={tr("确认删除", "Delete")}
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (deleteTarget) {
            await deleteTrack(deleteTarget.id);
            setDeleteTarget(null);
          }
        }}
      >
        <div className="space-y-2">
          <p className="text-[13px] text-[var(--ink)] font-medium">
            {tr(
              `确定要从硬盘上删除歌曲「${deleteTarget?.title}」吗？`,
              `Permanently delete "${deleteTarget?.title}" from disk?`
            )}
          </p>
          {deleteTarget?.path && (
            <div className="text-[11.5px] text-[var(--ink-2)] break-all font-mono bg-[var(--shade)] p-2 rounded-lg border border-[var(--line)]">
              {deleteTarget.path}
            </div>
          )}
          <p className="text-[12px] text-[#e0533f]">
            {tr(
              "注意：此操作将直接将文件从硬盘永久删除，无法撤销！",
              "Warning: This will permanently delete the file from disk and cannot be undone!"
            )}
          </p>
        </div>
      </ConfirmModal>

      {/* 批量从硬盘删除确认弹窗 */}
      <ConfirmModal
        open={batchDeleteOpen}
        title={tr("批量从硬盘删除歌曲", "Delete Songs from Disk")}
        confirmText={tr(
          `确认删除 (${selectedLocalTracks.length} 首)`,
          `Delete (${selectedLocalTracks.length})`
        )}
        danger
        onClose={() => setBatchDeleteOpen(false)}
        onConfirm={async () => {
          const ids = selectedLocalTracks.map((r) => r.t.id);
          if (ids.length) {
            await deleteTracks(ids);
            setSel(new Set());
            setBatchMode(false);
          }
          setBatchDeleteOpen(false);
        }}
      >
        <div className="space-y-2">
          <p className="text-[13px] text-[var(--ink)] font-medium">
            {tr(
              `确定要从硬盘上永久删除选中的 ${selectedLocalTracks.length} 首歌曲吗？`,
              `Permanently delete ${selectedLocalTracks.length} selected ${selectedLocalTracks.length === 1 ? "song" : "songs"} from disk?`
            )}
          </p>
          <p className="text-[12px] text-[#e0533f]">
            {tr(
              "注意：此操作将直接将这些音频文件从硬盘永久删除，无法撤销！",
              "Warning: These audio files will be permanently deleted from disk and cannot be undone!"
            )}
          </p>
        </div>
      </ConfirmModal>
    </>
  );
}

function LoaderSpin() {
  return (
    <svg
      className="animate-spin"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}
