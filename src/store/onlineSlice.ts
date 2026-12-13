//! 在线音源域：网易/QQ/酷狗/B 站/Navidrome 的搜索、登录态、元数据缓存、
//! 收藏/下载/最近播放、歌单导入，以及各平台的入队播放入口。
import type { StateCreator } from "zustand";
import { api } from "../api";
import { formatQualityLabel, tr } from "../i18n";
import type {
  BiliFollow,
  KgSong,
  NeteaseTrack,
  NdSong,
  OnlineSearchCategory,
  OnlineSource,
  OnlineTypedSearchState,
  QqSong,
  QueueItem,
} from "../types";
import type { Store } from "./contract";
import { capOnlineCache, pinnedIdsOf } from "./onlineCache";
import { resetVipFailStreak } from "./playerSlice";
import { jsonEq } from "./util";

type Fields = Pick<
  Store,
  | "neteaseResults"
  | "neteaseTotal"
  | "neteaseSearching"
  | "neteaseSearched"
  | "neteaseLoggedIn"
  | "neteaseNickname"
  | "neteaseCache"
  | "neteaseLiked"
  | "qqResults"
  | "qqSearching"
  | "qqSearched"
  | "qqPage"
  | "qqHasMore"
  | "qqLoggedIn"
  | "qqNickname"
  | "qqCache"
  | "kugouResults"
  | "kugouSearching"
  | "kugouSearched"
  | "kugouPage"
  | "kugouHasMore"
  | "kugouCache"
  | "kugouLoggedIn"
  | "kugouNickname"
  | "onlineTypedSearch"
  | "setOnlineSearchCategory"
  | "restoreOnlineTypedSearch"
  | "searchOnlineTyped"
  | "resetOnlineView"
  | "biliCache"
  | "ndCache"
  | "biliLoggedIn"
  | "biliNickname"
  | "biliFollows"
  | "savedOnline"
  | "likedOnline"
  | "recentOnline"
  | "loadMoreLock"
  | "biliToggleFollow"
  | "biliReorderFollows"
  | "biliSetLogin"
  | "biliLogout"
  | "playBilibili"
  | "playBilibiliList"
  | "biliSpace"
  | "biliSpaceMore"
  | "biliSpaceCollection"
  | "biliSpaceCollectionMore"
  | "biliFavFolders"
  | "biliVideoInfo"
  | "neteaseSearch"
  | "neteaseRefreshStatus"
  | "neteaseSetLogin"
  | "neteaseSyncLikes"
  | "neteaseToggleLike"
  | "neteaseLogout"
  | "qqSearch"
  | "qqRefreshStatus"
  | "qqSetLogin"
  | "qqLogout"
  | "kugouSearch"
  | "kugouRefreshStatus"
  | "kugouSetLogin"
  | "kugouLogout"
  | "playNetease"
  | "playNdList"
  | "playQq"
  | "playKugou"
  | "playSourceId"
  | "toggleLikeOnline"
  | "downloadOnline"
  | "batchDownload"
  | "downloadPlaylistBatch"
  | "cancelBatchDownload"
  | "cancelDownloadQueue"
  | "refreshLikedOnline"
  | "refreshRecentOnline"
  | "importKugouPlaylist"
  | "importNeteasePlaylist"
  | "importQqPlaylist"
  | "importOnline"
  | "importAllPlaylists"
>;

/** 搜索请求代次（按源）：新请求使同源在途旧响应作废，防止旧响应后到覆盖新结果 */
const searchGen: Record<"netease" | "qq" | "kugou", number> = {
  netease: 0,
  qq: 0,
  kugou: 0,
};
/** 网易云搜索已请求条数（去重后 results.length 会小于服务端已消费数，
 *  直接用 length 当 offset 会基准漂移、反复拉同一批重复条目） */
let neteaseReqCount = 0;

/** 分页追加按 id 去重：服务端结果集在两次请求间变动会返回重叠条目 */
function dedupeAppend<T extends { id: string | number }>(old: T[], add: T[]): T[] {
  const seen = new Set(old.map((t) => String(t.id)));
  const fresh = add.filter((t) => !seen.has(String(t.id)));
  return fresh.length ? [...old, ...fresh] : old;
}

/** 加载更多进行中标记（按源隔离：三源共享一把锁会让别源的 append 互相误清/重入） */
const loadMoreBusy: Record<"netease" | "qq" | "kugou", boolean> = {
  netease: false,
  qq: false,
  kugou: false,
};

/** 分类搜索请求代次与翻页锁（三源严格隔离） */
const typedSearchGen: Record<OnlineSource, number> = {
  netease: 0,
  qq: 0,
  kugou: 0,
};
const typedLoadMoreBusy: Record<OnlineSource, boolean> = {
  netease: false,
  qq: false,
  kugou: false,
};

function makeEmptyTypedSearch(category: OnlineSearchCategory = "song"): OnlineTypedSearchState {
  return {
    category,
    keyword: "",
    searching: false,
    searched: false,
    page: 1,
    offset: 0,
    total: 0,
    hasMore: false,
    neteaseLyrics: [],
    qqLyrics: [],
    kugouLyrics: [],
    artists: [],
    albums: [],
    playlists: [],
  };
}

function dedupeByKey<T>(old: T[], add: T[], keyOf: (x: T) => string): T[] {
  const seen = new Set(old.map(keyOf));
  const fresh = add.filter((x) => !seen.has(keyOf(x)));
  return fresh.length ? [...old, ...fresh] : old;
}
/** 下载串行队列：download://progress 是单通道事件、download 是单槽状态，
 *  并发下载会互抢进度条，且同名文件并发写会损坏——排成队依次执行。
 *  显式队列（而非 promise 链）：排队中的任务可整队取消（批量误选后不必逐个等）。
 *  每项带 abort：取消时把等待方立即 settle（false），Promise 不悬空挂起 */
const downloadQueue: Array<{ task: () => Promise<void>; abort: () => void }> = [];
let downloadRunning = false;
function pumpDownloadQueue() {
  if (downloadRunning) return;
  const next = downloadQueue.shift();
  if (!next) return;
  downloadRunning = true;
  void next.task().finally(() => {
    downloadRunning = false;
    pumpDownloadQueue();
  });
}
/** refreshLikedOnline 合并器（批量收藏并发触发时防旧快照覆盖新状态） */
let likedRefreshInFlight = false;
let likedRefreshDirty = false;

/** 歌单批量下载控制器（单并发：避免同时触发多个歌单下载造成接口并发风控） */
let batchAbortCtrl: AbortController | null = null;

/** 识别上游音源限流/风控/校验拦截类错误，触发自动退避与熔断保护账号安全 */
function isRiskControlError(msg: string): boolean {
  return /(?:^|\D)(?:412|429|-412|-460|-462|-352|104003|20010)(?:\D|$)|cheating|rate\s*limit|too\s*many|频繁|风控|限流|验证|拦截|拥挤/i.test(
    msg
  );
}

/** 已存在同名文件（跳过而不计为失败，避免误触连续失败熔断） */
function isAlreadyExistsError(msg: string): boolean {
  return /已存在同名文件|already exists/i.test(msg);
}

/** 可被 AbortSignal 立刻中断的延时（用于防风控随机间隔与分段冷却） */
function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** 收藏 UP 主的 localStorage 键 */
const BILI_FOLLOWS_KEY = "rustmusic.biliFollows";

function loadBiliFollows(): BiliFollow[] {
  try {
    const raw = localStorage.getItem(BILI_FOLLOWS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr)
      ? arr.filter(
          (x): x is BiliFollow =>
            x != null && typeof x.mid === "string" && typeof x.name === "string"
        )
      : [];
  } catch {
    return [];
  }
}

function saveBiliFollows(list: BiliFollow[]) {
  try {
    localStorage.setItem(BILI_FOLLOWS_KEY, JSON.stringify(list));
  } catch {
    // 存储失败仅影响下次启动的记忆，运行时状态不受影响
  }
}

export const createOnlineSlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  neteaseResults: [],
  neteaseTotal: 0,
  neteaseSearching: false,
  neteaseSearched: false,
  neteaseLoggedIn: false,
  neteaseNickname: "",
  neteaseCache: {},

  qqResults: [],
  qqSearching: false,
  qqSearched: false,
  qqPage: 1,
  qqHasMore: false,
  qqLoggedIn: false,
  qqNickname: "",
  qqCache: {},

  kugouResults: [],
  kugouSearching: false,
  kugouSearched: false,
  kugouPage: 1,
  kugouHasMore: false,
  kugouCache: {},
  kugouLoggedIn: false,
  kugouNickname: "",

  onlineTypedSearch: {
    netease: makeEmptyTypedSearch("song"),
    qq: makeEmptyTypedSearch("song"),
    kugou: makeEmptyTypedSearch("song"),
  },

  biliCache: {},
  ndCache: {},
  biliLoggedIn: false,
  biliNickname: "",
  biliFollows: loadBiliFollows(),
  savedOnline: {},
  likedOnline: [],
  recentOnline: [],
  batchDownload: null,
  loadMoreLock: false,
  neteaseLiked: {},
  playNetease(list: NeteaseTrack[], idx: number) {
    if (!list.length) return;
    const cache = { ...get().neteaseCache };
    for (const t of list) cache[t.id] = t;
    const queue: QueueItem[] = list.map((t) => ({ kind: "netease", id: t.id }));
    const target = Math.max(0, Math.min(idx, queue.length - 1));
    set((s) => ({
      neteaseCache: capOnlineCache(
        "netease", cache, get().neteaseCache,
        pinnedIdsOf("netease", { queue, likedOnline: get().likedOnline })
      ),
      queue,
      qIndex: target,
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },

  playNdList(songs: NdSong[], idx: number) {
    if (!songs.length) return;
    const cache = { ...get().ndCache };
    for (const t of songs) {
      cache[t.id] = {
        title: t.title,
        artist: t.artist,
        album: t.album,
        cover: t.coverUrl,
        durationMs: t.duration * 1000,
      };
    }
    const queue: QueueItem[] = songs.map((t) => ({ kind: "navidrome", id: t.id }));
    const target = Math.max(0, Math.min(idx, queue.length - 1));
    set((s) => ({
      ndCache: capOnlineCache(
        "nd", cache, get().ndCache,
        pinnedIdsOf("navidrome", { queue, likedOnline: get().likedOnline })
      ),
      queue,
      qIndex: target,
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },
  biliSetLogin(loggedIn, nickname) {
    set({ biliLoggedIn: loggedIn, biliNickname: nickname });
  },

  biliToggleFollow(up) {
    const list = get().biliFollows;
    const exists = list.some((f) => f.mid === up.mid);
    const next = exists
      ? list.filter((f) => f.mid !== up.mid)
      : [...list, { mid: up.mid, name: up.name, face: up.face }];
    set({ biliFollows: next });
    saveBiliFollows(next);
    get().toast(
      exists
        ? tr(`已取消收藏 UP主「${up.name}」`, `Unfollowed "${up.name}"`)
        : tr(`已收藏 UP主「${up.name}」`, `Followed "${up.name}"`),
      exists ? "info" : "success"
    );
  },

  biliReorderFollows(from, to) {
    if (from === to) return;
    const list = [...get().biliFollows];
    if (from < 0 || from >= list.length) return;
    const [moved] = list.splice(from, 1);
    // to 为移除源后的最终下标（组件按被拖头像中心所在槽位折算好），直接落位
    const toIdx = Math.max(0, Math.min(list.length, to));
    list.splice(toIdx, 0, moved);
    set({ biliFollows: list });
    saveBiliFollows(list);
  },
  playBilibili(row) {
    get().playBilibiliList([row], 0);
  },

  playBilibiliList(rows, idx) {
    if (!rows.length) return;
    const cache = { ...get().biliCache };
    for (const r of rows) {
      cache[r.rid] = {
        rid: r.rid,
        title: r.title,
        artist: r.artist,
        album: tr("哔哩哔哩", "Bilibili"),
        cover: r.cover,
        durationMs: r.durationMs,
      };
    }
    const queue: QueueItem[] = rows.map((r) => ({ kind: "bilibili", id: r.rid }));
    const target = Math.max(0, Math.min(idx, queue.length - 1));
    set((s) => ({
      biliCache: capOnlineCache(
        "bili", cache, get().biliCache,
        pinnedIdsOf("bilibili", { queue, likedOnline: get().likedOnline })
      ),
      playingSourceId: null,
      queue,
      qIndex: target,
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },

  playSourceId(id) {
    set(() => ({
      playingSourceId: id,
      queue: [{ kind: "url", id }],
      qIndex: 0,
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    api
      .playSource(id)
      .catch((e) => get().toast(tr(`播放音源失败：${e}`, `Failed to play source: ${e}`), "error"));
  },
  async biliSpace(input, order) {
    return api.biliSpace(input, order);
  },

  biliSpaceMore(mid, order, pn) {
    return api.biliSpaceMore(mid, order, pn);
  },

  biliSpaceCollection(mid, id, kind) {
    return api.biliSpaceCollection(mid, id, kind);
  },

  biliSpaceCollectionMore(mid, id, kind, pn) {
    return api.biliSpaceCollectionMore(mid, id, kind, pn);
  },

  biliFavFolders() {
    return api.biliFavFolders();
  },

  biliVideoInfo(input) {
    return api.biliVideoInfo(input);
  },

  async biliLogout() {
    try {
      await api.biliLogout();
      set({ biliLoggedIn: false, biliNickname: "" });
      get().toast(tr("已退出 B 站登录", "Signed out of Bilibili"), "success");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },
  // ---------- 网易云 ----------

  playQq(list, idx) {
    if (!list.length) return;
    const cache = { ...get().qqCache };
    for (const t of list) cache[t.id] = t;
    const queue: QueueItem[] = list.map((t) => ({ kind: "qq", id: t.id }));
    const target = Math.max(0, Math.min(idx, queue.length - 1));
    set((s) => ({
      qqCache: capOnlineCache(
        "qq", cache, get().qqCache,
        pinnedIdsOf("qq", { queue, likedOnline: get().likedOnline })
      ),
      queue,
      qIndex: target,
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },

  playKugou(list: KgSong[], idx: number) {
    if (!list.length) return;
    const cache = { ...get().kugouCache };
    for (const t of list) cache[t.id] = t;
    const queue: QueueItem[] = list.map((t) => ({ kind: "kugou", id: t.id }));
    const target = Math.max(0, Math.min(idx, queue.length - 1));
    set((s) => ({
      kugouCache: capOnlineCache(
        "kugou", cache, get().kugouCache,
        pinnedIdsOf("kugou", { queue, likedOnline: get().likedOnline })
      ),
      queue,
      qIndex: target,
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },
  async qqSearch(kw, append = false) {
    const keyword = kw.trim();
    if (!keyword) return;
    if (append) {
      if (loadMoreBusy.qq) return;
      loadMoreBusy.qq = true;
    } else {
      // 新搜索会重置结果：同源在途 append 一并作废并解锁。
      // 页码/结果立即原子复位——否则新搜索在途时触发 append 会用旧页码发请求
      loadMoreBusy.qq = false;
    }
    const gen = ++searchGen.qq;
    set(
      append
        ? { qqSearching: true }
        : { qqSearching: true, qqSearched: true, qqResults: [], qqPage: 1, qqHasMore: false }
    );
    try {
      const page = append ? get().qqPage + 1 : 1;
      const r = await api.qqSearch(keyword, page);
      if (gen !== searchGen.qq) return; // 已有更新的请求：丢弃旧响应
      const cache = { ...get().qqCache };
      for (const t of r.songs) cache[t.id] = t;
      set((s) => ({
        // 追加按 id 去重：分页接口两次请求间数据变动会返回重叠条目
        // （同 key 双行 + React 行复用错位）
        qqResults: append ? dedupeAppend(s.qqResults, r.songs) : r.songs,
        qqSearching: false,
        qqPage: page,
        qqHasMore: r.songs.length >= 30,
        qqCache: capOnlineCache("qq", cache, get().qqCache, pinnedIdsOf("qq", get())),
      }));
    } catch (e) {
      if (gen === searchGen.qq) {
        set({ qqSearching: false });
        get().toast(String(e), "error");
      }
    } finally {
      if (append && gen === searchGen.qq) loadMoreBusy.qq = false;
    }
  },

  async kugouSearch(kw, append = false) {
    const keyword = kw.trim();
    if (!keyword) return;
    if (append) {
      if (loadMoreBusy.kugou) return;
      loadMoreBusy.kugou = true;
    } else {
      loadMoreBusy.kugou = false;
    }
    const gen = ++searchGen.kugou;
    set(
      append
        ? { kugouSearching: true }
        : { kugouSearching: true, kugouSearched: true, kugouResults: [], kugouPage: 1, kugouHasMore: false }
    );
    try {
      const page = append ? get().kugouPage + 1 : 1;
      const r = await api.kugouSearch(keyword, page);
      if (gen !== searchGen.kugou) return;
      const cache = { ...get().kugouCache };
      for (const t of r.songs) cache[t.id] = t;
      set((s) => ({
        kugouResults: append ? dedupeAppend(s.kugouResults, r.songs) : r.songs,
        kugouSearching: false,
        kugouPage: page,
        kugouHasMore: r.songs.length >= 30,
        kugouCache: capOnlineCache("kugou", cache, get().kugouCache, pinnedIdsOf("kugou", get())),
      }));
    } catch (e) {
      if (gen === searchGen.kugou) {
        set({ kugouSearching: false });
        get().toast(String(e), "error");
      }
    } finally {
      if (append && gen === searchGen.kugou) loadMoreBusy.kugou = false;
    }
  },

  setOnlineSearchCategory(source, category) {
    // 切换分类时使同源旧分类的在途请求失效，绝不影响其他音源
    typedSearchGen[source] += 1;
    typedLoadMoreBusy[source] = false;
    set((s) => ({
      onlineTypedSearch: {
        ...s.onlineTypedSearch,
        [source]: {
          ...s.onlineTypedSearch[source],
          category,
          searching: false,
        },
      },
    }));
  },

  restoreOnlineTypedSearch(source, snapshot) {
    typedSearchGen[source] += 1;
    typedLoadMoreBusy[source] = false;
    set((s) => ({
      onlineTypedSearch: {
        ...s.onlineTypedSearch,
        [source]: { ...snapshot, searching: false },
      },
    }));
  },

  async searchOnlineTyped(source, kw, categoryArg, append = false) {
    const keyword = kw.trim();
    const curBucket = get().onlineTypedSearch[source];
    const category = categoryArg ?? curBucket.category;
    if (!keyword) return;

    // 单曲分类复用既有单曲搜索通道，保证原有缓存/队列续页逻辑完全一致
    if (category === "song") {
      typedSearchGen[source] += 1;
      typedLoadMoreBusy[source] = false;
      set((s) => ({
        onlineTypedSearch: {
          ...s.onlineTypedSearch,
          [source]: {
            ...s.onlineTypedSearch[source],
            category: "song",
            keyword,
            searching: false,
          },
        },
      }));
      if (source === "netease") await get().neteaseSearch(keyword, append);
      else if (source === "qq") await get().qqSearch(keyword, append);
      else await get().kugouSearch(keyword, append);
      return;
    }

    if (append) {
      if (typedLoadMoreBusy[source]) return;
      typedLoadMoreBusy[source] = true;
    } else {
      typedLoadMoreBusy[source] = false;
    }

    const gen = ++typedSearchGen[source];
    const nextPage = append ? curBucket.page + 1 : 1;
    const nextOffset = append ? curBucket.offset : 0;

    set((s) => ({
      onlineTypedSearch: {
        ...s.onlineTypedSearch,
        [source]: append
          ? { ...s.onlineTypedSearch[source], category, searching: true }
          : {
              ...makeEmptyTypedSearch(category),
              keyword,
              searching: true,
              searched: true,
            },
      },
    }));

    try {
      if (source === "netease") {
        const r = await api.neteaseSearchTyped(keyword, category, nextOffset);
        if (gen !== typedSearchGen.netease || r.source !== "netease") return;
        const rawLen =
          category === "lyric"
            ? r.lyrics.length
            : category === "artist"
              ? r.artists.length
              : category === "album"
                ? r.albums.length
                : r.playlists.length;
        const newOffset = nextOffset + rawLen;
        const artists = r.artists.filter((x) => x.source === "netease");
        const albums = r.albums.filter((x) => x.source === "netease");
        const playlists = r.playlists.filter((x) => x.source === "netease");
        const cache = { ...get().neteaseCache };
        for (const item of r.lyrics) cache[item.song.id] = item.song;
        set((s) => {
          const prev = s.onlineTypedSearch.netease;
          return {
            neteaseCache:
              r.lyrics.length > 0
                ? capOnlineCache("netease", cache, s.neteaseCache, pinnedIdsOf("netease", s))
                : s.neteaseCache,
            onlineTypedSearch: {
              ...s.onlineTypedSearch,
              netease: {
                ...prev,
                category,
                keyword,
                searching: false,
                searched: true,
                page: nextPage,
                offset: newOffset,
                total: r.total,
                hasMore: r.hasMore && rawLen > 0,
                neteaseLyrics: append
                  ? dedupeByKey(prev.neteaseLyrics, r.lyrics, (x) => String(x.song.id))
                  : r.lyrics,
                artists: append ? dedupeByKey(prev.artists, artists, (x) => x.id) : artists,
                albums: append ? dedupeByKey(prev.albums, albums, (x) => x.id) : albums,
                playlists: append
                  ? dedupeByKey(prev.playlists, playlists, (x) => x.id)
                  : playlists,
              },
            },
          };
        });
      } else if (source === "qq") {
        const r = await api.qqSearchTyped(keyword, category, nextPage);
        if (gen !== typedSearchGen.qq || r.source !== "qq") return;
        const artists = r.artists.filter((x) => x.source === "qq");
        const albums = r.albums.filter((x) => x.source === "qq");
        const playlists = r.playlists.filter((x) => x.source === "qq");
        const cache = { ...get().qqCache };
        for (const item of r.lyrics) cache[item.song.id] = item.song;
        set((s) => {
          const prev = s.onlineTypedSearch.qq;
          return {
            qqCache:
              r.lyrics.length > 0
                ? capOnlineCache("qq", cache, s.qqCache, pinnedIdsOf("qq", s))
                : s.qqCache,
            onlineTypedSearch: {
              ...s.onlineTypedSearch,
              qq: {
                ...prev,
                category,
                keyword,
                searching: false,
                searched: true,
                page: nextPage,
                offset: nextPage * 30,
                total: r.total,
                hasMore: r.hasMore,
                qqLyrics: append
                  ? dedupeByKey(prev.qqLyrics, r.lyrics, (x) => x.song.id)
                  : r.lyrics,
                artists: append ? dedupeByKey(prev.artists, artists, (x) => x.id) : artists,
                albums: append ? dedupeByKey(prev.albums, albums, (x) => x.id) : albums,
                playlists: append
                  ? dedupeByKey(prev.playlists, playlists, (x) => x.id)
                  : playlists,
              },
            },
          };
        });
      } else {
        const r = await api.kugouSearchTyped(keyword, category, nextPage);
        if (gen !== typedSearchGen.kugou || r.source !== "kugou") return;
        const artists = r.artists.filter((x) => x.source === "kugou");
        const albums = r.albums.filter((x) => x.source === "kugou");
        const playlists = r.playlists.filter((x) => x.source === "kugou");
        const cache = { ...get().kugouCache };
        for (const item of r.lyrics) cache[item.song.id] = item.song;
        set((s) => {
          const prev = s.onlineTypedSearch.kugou;
          return {
            kugouCache:
              r.lyrics.length > 0
                ? capOnlineCache("kugou", cache, s.kugouCache, pinnedIdsOf("kugou", s))
                : s.kugouCache,
            onlineTypedSearch: {
              ...s.onlineTypedSearch,
              kugou: {
                ...prev,
                category,
                keyword,
                searching: false,
                searched: true,
                page: nextPage,
                offset: nextPage * 30,
                total: r.total,
                hasMore: r.hasMore,
                kugouLyrics: append
                  ? dedupeByKey(prev.kugouLyrics, r.lyrics, (x) => x.song.id)
                  : r.lyrics,
                artists: append ? dedupeByKey(prev.artists, artists, (x) => x.id) : artists,
                albums: append ? dedupeByKey(prev.albums, albums, (x) => x.id) : albums,
                playlists: append
                  ? dedupeByKey(prev.playlists, playlists, (x) => x.id)
                  : playlists,
              },
            },
          };
        });
      }
    } catch (e) {
      if (gen === typedSearchGen[source]) {
        set((s) => ({
          onlineTypedSearch: {
            ...s.onlineTypedSearch,
            [source]: { ...s.onlineTypedSearch[source], searching: false },
          },
        }));
        get().toast(String(e), "error");
      }
    } finally {
      if (append && gen === typedSearchGen[source]) {
        typedLoadMoreBusy[source] = false;
      }
    }
  },

  async kugouRefreshStatus() {
    try {
      const s = await api.kugouStatus();
      set({ kugouLoggedIn: s.loggedIn, kugouNickname: s.nickname });
    } catch {}
  },

  kugouSetLogin(loggedIn, nickname) {
    // 登录/退出都意味着账号状态变化：清零 VIP 熔断计数
    resetVipFailStreak();
    set((s) => {
      const unavailable = Object.fromEntries(
        Object.entries(s.unavailable).filter(([k]) => !k.startsWith("kugou:"))
      );
      return { kugouLoggedIn: loggedIn, kugouNickname: nickname, unavailable };
    });
  },

  async kugouLogout() {
    try {
      await api.kugouLogout();
    } catch {}
    get().kugouSetLogin(false, "");
  },

  async qqRefreshStatus() {
    try {
      const s = await api.qqStatus();
      set({ qqLoggedIn: s.loggedIn, qqNickname: s.nickname });
    } catch {}
  },

  qqSetLogin(loggedIn, nickname) {
    // 登录/退出都意味着账号状态变化：清零 VIP 熔断计数
    resetVipFailStreak();
    set((s) => {
      // 登录/退出都会改变曲目可用性：清除之前会话状态下做出的置灰标记，
      // 让重新登录后的 VIP 曲目得以重试（修复"过期误标后永远不能播"）
      const unavailable = Object.fromEntries(
        Object.entries(s.unavailable).filter(([k]) => !k.startsWith("qq:"))
      );
      return { qqLoggedIn: loggedIn, qqNickname: nickname, unavailable };
    });
  },

  async qqLogout() {
    try {
      await api.qqLogout();
      // 走 SetLogin 包装：退出登录同样改变曲目可用性，需清掉 qq: 前缀的
      // 置灰标记（与 kugouLogout 行为一致；直接 set 曾让标记残留到下次登录）
      get().qqSetLogin(false, "");
      get().toast(tr("已退出 QQ 音乐登录", "Signed out of QQ Music"), "success");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },
  async toggleLikeOnline(row) {
    const key = `${row.kind}-${row.id}`;
    const next = !get().savedOnline[key];
    // 自动从运行时缓存补齐 QQ mediaMid 与酷狗 albumAudioId，避免播放栏/重启后丢高音质参数
    let mediaMid = row.mediaMid ?? "";
    if (!mediaMid && row.kind === "qq") {
      mediaMid = get().qqCache[String(row.id)]?.mediaMid ?? "";
    } else if (!mediaMid && row.kind === "kugou") {
      const aid = get().kugouCache[String(row.id)]?.albumAudioId;
      if (aid) mediaMid = String(aid);
    }
    // 乐观更新
    set((s) => ({
      savedOnline: { ...s.savedOnline, [key]: next },
      ...(row.kind === "netease" && s.neteaseLoggedIn
        ? { neteaseLiked: { ...s.neteaseLiked, [Number(row.id)]: next } }
        : {}),
    }));
    try {
      await api.likeOnline({
        kind: row.kind,
        rid: String(row.id),
        title: row.name,
        artist: row.artist,
        album: row.album,
        cover: row.cover,
        durationMs: row.durationMs,
        mediaMid,
        vip: row.vip ?? false,
        like: next,
      });
      await get().refreshLikedOnline();
      // 网易云已登录时同步远端账号「我喜欢」（不阻塞本机收藏）
      if (row.kind === "netease" && get().neteaseLoggedIn) {
        api.neteaseLike(Number(row.id), next).catch(() => {});
      }
    } catch (e) {
      // 回滚仅当当前值仍是本次的乐观值：并发二次点击已成功时，
      // 无条件回滚会把正确状态改错且再无纠正路径
      set((s) =>
        s.savedOnline[key] === next
          ? {
              savedOnline: { ...s.savedOnline, [key]: !next },
              ...(row.kind === "netease" && s.neteaseLoggedIn
                ? { neteaseLiked: { ...s.neteaseLiked, [Number(row.id)]: !next } }
                : {}),
            }
          : {}
      );
      get().toast(String(e), "error");
    }
  },

  downloadOnline(row, opts) {
    // 返回是否成功：批量下载靠它统计失败数（错误已 toast，不 reject）
    const quiet = !!opts?.quiet;
    const subDir = opts?.subDir;
    const run = async (): Promise<boolean> => {
      if (!quiet) {
        get().toast(
          tr(`开始下载「${row.name}」…`, `Downloading "${row.name}"…`),
          "info"
        );
      }
      try {
        const kgCached =
          row.kind === "kugou" ? get().kugouCache[String(row.id)] : undefined;
        const qqCached =
          row.kind === "qq" ? get().qqCache[String(row.id)] : undefined;
        const r = await api.downloadOnline({
          kind: row.kind,
          id: String(row.id),
          title: row.name,
          artist: row.artist,
          album: row.album,
          coverUrl: row.cover,
          durationMs: row.durationMs,
          mediaMid: row.mediaMid || qqCached?.mediaMid || "",
          albumAudioId: row.albumAudioId ?? kgCached?.albumAudioId,
          hqHash: row.hqHash || kgCached?.hqHash,
          sqHash: row.sqHash || kgCached?.sqHash,
          superHash: row.superHash || kgCached?.superHash,
          subDir,
        });
        if (!quiet) {
          await get().refreshTracks();
          get().toast(
            tr(
              `已下载到资料库：${r.name}${r.quality ? `（${formatQualityLabel(r.quality)}）` : ""}`,
              `Downloaded to library: ${r.name}${r.quality ? ` (${formatQualityLabel(r.quality)})` : ""}`
            ),
            "success"
          );
        }
        return true;
      } catch (e) {
        if (!quiet) get().toast(String(e), "error");
        return false;
      }
    };
    // 入串行队列：批量下载逐个执行，进度条/文件写入不再互相干扰；
    // 排队中的任务可被 cancelDownloadQueue 整队取消（批量误选后不必逐个等）
    return new Promise<boolean>((resolve) => {
      const task = () => run().then((ok) => resolve(ok), () => resolve(false));
      downloadQueue.push({ task, abort: () => resolve(false) });
      pumpDownloadQueue();
    });
  },

  async downloadPlaylistBatch(playlistName, rows, opts) {
    if (batchAbortCtrl) {
      get().toast(
        tr(
          "已有歌单正在批量下载中，请等待完成或先取消当前任务",
          "A playlist download is already in progress. Please wait or cancel it first."
        ),
        "info"
      );
      return;
    }
    if (!rows.length) {
      get().toast(
        tr("该歌单内没有可下载的在线歌曲", "No downloadable online tracks in this playlist"),
        "info"
      );
      return;
    }

    let prepared: { subDir: string; fullPath: string };
    try {
      prepared = await api.preparePlaylistDownloadDir(playlistName);
    } catch (e) {
      get().toast(String(e), "error");
      return;
    }

    const ctrl = new AbortController();
    batchAbortCtrl = ctrl;
    const { subDir } = prepared;
    const total = rows.length;
    let done = 0;
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    let consecutiveRisk = 0;
    let consecutiveErr = 0;
    let publicApiCount = 0;
    let abortedReason: "user" | "risk" | "errors" | null = null;

    const updateProgress = (currentTitle: string, statusText: string) => {
      set({
        batchDownload: {
          playlistName,
          subDir,
          total,
          done,
          succeeded,
          skipped,
          failed,
          currentTitle,
          statusText,
        },
      });
    };

    const skippedLocalNote =
      opts?.skippedLocal && opts.skippedLocal > 0
        ? tr(`（已跳过 ${opts.skippedLocal} 首本地歌曲）`, ` (${opts.skippedLocal} local tracks skipped)`)
        : "";
    get().toast(
      tr(
        `开始下载歌单「${playlistName}」（${total} 首 → 子目录「${subDir}」）${skippedLocalNote}`,
        `Downloading playlist "${playlistName}" (${total} tracks → folder "${subDir}")${skippedLocalNote}`
      ),
      "info"
    );

    const runOne = (row: (typeof rows)[number]) => {
      const kgCached =
        row.kind === "kugou" ? get().kugouCache[String(row.id)] : undefined;
      const qqCached =
        row.kind === "qq" ? get().qqCache[String(row.id)] : undefined;
      // 走同一串行队列，避免与零散单曲下载并发写盘或争抢进度条
      return new Promise<{ ok: true } | { ok: false; err: string }>((resolve) => {
        if (ctrl.signal.aborted) {
          resolve({ ok: false, err: "__ABORTED__" });
          return;
        }
        const task = async () => {
          if (ctrl.signal.aborted) {
            resolve({ ok: false, err: "__ABORTED__" });
            return;
          }
          try {
            await api.downloadOnline({
              kind: row.kind,
              id: String(row.id),
              title: row.name,
              artist: row.artist,
              album: row.album,
              coverUrl: row.cover,
              durationMs: row.durationMs,
              mediaMid: row.mediaMid || qqCached?.mediaMid || "",
              albumAudioId: row.albumAudioId ?? kgCached?.albumAudioId,
              hqHash: row.hqHash || kgCached?.hqHash,
              sqHash: row.sqHash || kgCached?.sqHash,
              superHash: row.superHash || kgCached?.superHash,
              subDir,
            });
            resolve({ ok: true });
          } catch (e) {
            resolve({ ok: false, err: String(e) });
          }
        };
        downloadQueue.push({
          task,
          abort: () => resolve({ ok: false, err: "__ABORTED__" }),
        });
        pumpDownloadQueue();
      });
    };

    try {
      for (let i = 0; i < rows.length; i++) {
        if (ctrl.signal.aborted) {
          abortedReason = "user";
          break;
        }
        const row = rows[i];
        const isPublicApi = row.kind !== "navidrome";

        // 曲目间防风控节流：首曲立即下载，之后按随机间隔放缓节奏；
        // 公网音源每满 15 首额外冷却 5–8 秒，避免触发平台滑窗风控
        if (i > 0) {
          if (isPublicApi && publicApiCount > 0 && publicApiCount % 15 === 0) {
            const coolMs = 5000 + Math.floor(Math.random() * 3000);
            updateProgress(
              row.name,
              tr(
                `防风控冷却中（${Math.round(coolMs / 1000)}s）…`,
                `Rate-limit cooldown (${Math.round(coolMs / 1000)}s)…`
              )
            );
            if (!(await sleepAbortable(coolMs, ctrl.signal))) {
              abortedReason = "user";
              break;
            }
          } else {
            const delayMs = isPublicApi
              ? 1500 + Math.floor(Math.random() * 1500)
              : 300 + Math.floor(Math.random() * 300);
            updateProgress(
              row.name,
              tr("防风控间隔等待中…", "Pacing to avoid rate limits…")
            );
            if (!(await sleepAbortable(delayMs, ctrl.signal))) {
              abortedReason = "user";
              break;
            }
          }
        }

        updateProgress(row.name, "");
        let res = await runOne(row);
        if (isPublicApi) publicApiCount++;

        if (!res.ok && res.err === "__ABORTED__") {
          abortedReason = "user";
          break;
        }

        // 首次触发风控/限流：自动退避 12 秒并重试一次，仍受限则熔断保护账号
        if (!res.ok && isRiskControlError(res.err) && consecutiveRisk === 0) {
          updateProgress(
            row.name,
            tr("触发音源限流，冷却 12s 后重试…", "Rate limited, cooling down 12s before retry…")
          );
          if (!(await sleepAbortable(12_000, ctrl.signal))) {
            abortedReason = "user";
            break;
          }
          updateProgress(row.name, tr("正在重试…", "Retrying…"));
          res = await runOne(row);
          if (!res.ok && res.err === "__ABORTED__") {
            abortedReason = "user";
            break;
          }
        }

        done++;
        if (res.ok) {
          succeeded++;
          consecutiveRisk = 0;
          consecutiveErr = 0;
          if (succeeded % 5 === 0) {
            void get().refreshTracks();
            void get().refreshFolders();
          }
        } else if (isAlreadyExistsError(res.err)) {
          skipped++;
          consecutiveErr = 0;
        } else {
          failed++;
          consecutiveErr++;
          if (isRiskControlError(res.err)) {
            consecutiveRisk++;
            if (consecutiveRisk >= 2) {
              abortedReason = "risk";
              break;
            }
          } else {
            consecutiveRisk = 0;
            if (consecutiveErr >= 5) {
              abortedReason = "errors";
              break;
            }
          }
        }
        updateProgress(row.name, "");
      }
    } finally {
      if (batchAbortCtrl === ctrl) batchAbortCtrl = null;
      set({ batchDownload: null });
      if (succeeded > 0) {
        await Promise.all([get().refreshTracks(), get().refreshFolders()]);
      } else {
        await api.cleanupEmptyDownloadSubdir(subDir).catch(() => {});
      }
    }

    const detail = tr(
      `成功 ${succeeded} 首${skipped > 0 ? `，跳过 ${skipped} 首` : ""}${failed > 0 ? `，失败 ${failed} 首` : ""}`,
      `${succeeded} downloaded${skipped > 0 ? `, ${skipped} skipped` : ""}${failed > 0 ? `, ${failed} failed` : ""}`
    );
    if (abortedReason === "risk") {
      get().toast(
        tr(
          `检测到音源频繁限流/风控，已自动暂停剩余下载以保护账号（${detail}）`,
          `Rate limit detected — paused remaining downloads to protect your account (${detail})`
        ),
        "error"
      );
    } else if (abortedReason === "errors") {
      get().toast(
        tr(
          `连续多首下载失败，已自动停止剩余任务（${detail}）`,
          `Stopped after consecutive failures (${detail})`
        ),
        "error"
      );
    } else if (abortedReason === "user") {
      get().toast(
        tr(
          `已取消歌单「${playlistName}」下载（${detail}）`,
          `Cancelled "${playlistName}" download (${detail})`
        ),
        "info"
      );
    } else {
      get().toast(
        tr(
          `歌单「${playlistName}」下载完成：${detail}（目录：${subDir}）`,
          `Finished "${playlistName}": ${detail} (folder: ${subDir})`
        ),
        failed > 0 && succeeded === 0 ? "error" : "success"
      );
    }
  },

  cancelBatchDownload() {
    if (batchAbortCtrl) {
      batchAbortCtrl.abort();
    }
    const pending = downloadQueue.splice(0, downloadQueue.length);
    for (const p of pending) p.abort();
  },

  cancelDownloadQueue() {
    if (batchAbortCtrl) {
      get().cancelBatchDownload();
      return 1;
    }
    const pending = downloadQueue.splice(0, downloadQueue.length);
    for (const p of pending) p.abort();
    if (pending.length > 0) {
      get().toast(
        tr(
          `已取消排队中的 ${pending.length} 个下载`,
          `Cancelled ${pending.length} queued downloads`
        ),
        "info"
      );
    }
    return pending.length;
  },
  async refreshLikedOnline() {
    // 批量收藏会并发触发 N 次本方法：并发快照乱序返回时，旧的会覆盖
    // 新的 savedOnline（已成功的红心消失）。改为单飞行 + 脏标记：
    // 飞行中的调用只标脏，循环保证最后一次刷新拿到的是最新全量快照
    if (likedRefreshInFlight) {
      likedRefreshDirty = true;
      return;
    }
    likedRefreshInFlight = true;
    try {
      do {
        likedRefreshDirty = false;
        const list = await api.likedOnlineList();
        const saved: Record<string, boolean> = {};
        for (const e of list) {
          if (e.onlineId) saved[`${e.kind}-${e.onlineId}`] = true;
        }
        set({ likedOnline: list, savedOnline: { ...saved } });
      } while (likedRefreshDirty);
    } catch {
    } finally {
      likedRefreshInFlight = false;
    }
  },

  async refreshRecentOnline() {
    try {
      const recentOnline = await api.recentOnlineList();
      if (!jsonEq(recentOnline, get().recentOnline)) set({ recentOnline });
    } catch {}
  },
  async importNeteasePlaylist(remotePid, name, opts) {
    return get().importOnline("netease", remotePid, name, opts);
  },

  async importQqPlaylist(remotePid, name, opts) {
    return get().importOnline("qq", remotePid, name, opts);
  },

  async importKugouPlaylist(remotePid: string, name: string, opts) {
    return get().importOnline("kugou", remotePid, name, opts);
  },

  async importOnline(source, remotePid, name, opts) {
    const quiet = opts?.quiet ?? false;
    try {
      // 合并语义：同名/同远程 id 的已有列表直接补新歌（去重、不动顺序），
      // 没有才新建——由后端统一判断
      const [, added] =
        source === "netease"
          ? await api.neteaseImportPlaylist(remotePid as number, name)
          : source === "qq"
            ? await api.qqImportPlaylist(remotePid as number, name)
            : await api.kugouImportPlaylist(String(remotePid), name);
      if (!quiet) {
        await get().refreshPlaylists();
        get().toast(
          added > 0
            ? tr(`已同步「${name}」：新增 ${added} 首`, `Synced "${name}": ${added} added`)
            : tr(`「${name}」没有新歌需要同步`, `"${name}" is already up to date`),
          "success"
        );
      }
      return added;
    } catch (e) {
      if (!quiet) get().toast(String(e), "error");
      return null;
    }
  },

  async importAllPlaylists(source, list, onProgress) {
    let added = 0;
    let failed = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      onProgress?.({ done: i, total: list.length, name: p.name });
      const r =
        source === "netease"
          ? await get().importNeteasePlaylist(p.id as number, p.name, { quiet: true })
          : source === "qq"
            ? await get().importQqPlaylist(p.id as number, p.name, { quiet: true })
            : await get().importKugouPlaylist(String(p.id), p.name, { quiet: true });
      if (r == null) failed++;
      else added += r;
    }
    await get().refreshPlaylists();
    if (failed === 0) {
      get().toast(
        added > 0
          ? tr(
              `已导入全部 ${list.length} 个歌单：新增 ${added} 首`,
              `Imported all ${list.length} playlists: ${added} added`
            )
          : tr(
              `${list.length} 个歌单均已同步，没有新歌`,
              `All ${list.length} playlists synced, no new tracks`
            ),
        "success"
      );
    } else {
      get().toast(
        tr(
          `已导入 ${list.length - failed}/${list.length} 个歌单（新增 ${added} 首），${failed} 个失败`,
          `Imported ${list.length - failed}/${list.length} playlists (${added} added), ${failed} failed`
        ),
        failed >= list.length ? "error" : "info"
      );
    }
    return { added, failed };
  },
  resetOnlineView(source) {
    // 递增请求代次丢弃该源在途搜索响应
    searchGen[source] += 1;
    typedSearchGen[source] += 1;
    loadMoreBusy[source] = false;
    typedLoadMoreBusy[source] = false;
    set((s) => ({
      onlineRec: { ...s.onlineRec, [source]: null },
      onlineNav: { ...s.onlineNav, [source]: [] },
      lastKw: { ...s.lastKw, [source]: "" },
      onlineTypedSearch: {
        ...s.onlineTypedSearch,
        [source]: makeEmptyTypedSearch("song"),
      },
      ...(source === "netease"
        ? {
            neteaseResults: [],
            neteaseTotal: 0,
            neteaseSearched: false,
            neteaseSearching: false,
          }
        : source === "qq"
          ? {
              qqResults: [],
              qqSearched: false,
              qqSearching: false,
              qqPage: 1,
              qqHasMore: false,
            }
          : {
              kugouResults: [],
              kugouSearched: false,
              kugouSearching: false,
              kugouPage: 1,
              kugouHasMore: false,
            }),
    }));
  },

  async neteaseSearch(kw, append = false) {
    const keyword = kw.trim();
    if (!keyword) return;
    if (append) {
      if (loadMoreBusy.netease) return;
      loadMoreBusy.netease = true;
    } else {
      loadMoreBusy.netease = false;
    }
    const gen = ++searchGen.netease;
    set(
      append
        ? { neteaseSearching: true }
        : { neteaseSearching: true, neteaseSearched: true, neteaseResults: [], neteaseTotal: 0 }
    );
    if (!append) neteaseReqCount = 0;
    try {
      const offset = append ? neteaseReqCount : 0;
      const r = await api.neteaseSearch(keyword, offset);
      if (gen !== searchGen.netease) return;
      const cache = { ...get().neteaseCache };
      for (const t of r.songs) cache[t.id] = t;
      set((s) => ({
        // 按 offset 翻页在服务端结果集变动时必出重复条目，追加按 id 去重
        neteaseResults: append ? dedupeAppend(s.neteaseResults, r.songs) : r.songs,
        neteaseTotal: r.total,
        neteaseSearching: false,
        // 计数用服务端返回的原始条数（去重前的已消费量）
        neteaseCache: capOnlineCache("netease", cache, get().neteaseCache, pinnedIdsOf("netease", get())),
      }));
      neteaseReqCount += r.songs.length;
    } catch (e) {
      if (gen === searchGen.netease) {
        set({ neteaseSearching: false });
        get().toast(String(e), "error");
      }
    } finally {
      if (append && gen === searchGen.netease) loadMoreBusy.netease = false;
    }
  },

  async neteaseRefreshStatus() {
    try {
      const s = await api.neteaseStatus();
      set({ neteaseLoggedIn: s.loggedIn, neteaseNickname: s.nickname });
    } catch {}
  },

  neteaseSetLogin(loggedIn, nickname) {
    // 登录/退出都意味着账号状态变化：清零 VIP 熔断计数，退出时清空远端红心缓存
    resetVipFailStreak();
    set((s) => {
      const unavailable = Object.fromEntries(
        Object.entries(s.unavailable).filter(([k]) => !k.startsWith("netease:"))
      );
      return {
        neteaseLoggedIn: loggedIn,
        neteaseNickname: nickname,
        unavailable,
        ...(loggedIn ? {} : { neteaseLiked: {} }),
      };
    });
  },

  async neteaseSyncLikes() {
    if (!get().neteaseLoggedIn) return;
    try {
      const ids = await api.neteaseLikeList();
      const liked: Record<number, boolean> = {};
      for (const id of ids) liked[id] = true;
      set({ neteaseLiked: liked });
    } catch {
      /* 静默：下次启动再同步 */
    }
  },

  neteaseToggleLike(id) {
    const likedState = get().neteaseLiked;
    const next = !likedState[id];
    set({ neteaseLiked: { ...likedState, [id]: next } });
    api
      .neteaseLike(id, next)
      .then(() =>
        get().toast(
          next
            ? tr("已收藏到账号的“我喜欢”", "Added to your account's Liked Songs")
            : tr("已取消收藏", "Removed from Liked Songs"),
          "success"
        )
      )
      .catch((e) => {
        // 回滚
        const cur = { ...get().neteaseLiked };
        if (next) delete cur[id];
        else cur[id] = true;
        set({ neteaseLiked: cur });
        get().toast(String(e), "error");
      });
  },

  async neteaseLogout() {
    try {
      await api.neteaseLogout();
      get().neteaseSetLogin(false, "");
      get().toast(tr("已退出网易云登录", "Signed out of NetEase Cloud Music"), "success");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },
});
