//! 在线曲库三源搜索、分类搜索与状态重置（网易云 / QQ / 酷狗请求代次与翻页锁严格隔离）。
import { api } from "../../api";
import type { OnlineSearchCategory, OnlineSource, OnlineTypedSearchState } from "../../types";
import type { Store } from "../contract";
import { capOnlineCache, pinnedIdsOf } from "../onlineCache";

type SetFn = (partial: Partial<Store> | ((s: Store) => Partial<Store>)) => void;
type GetFn = () => Store;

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

export { makeEmptyTypedSearch };

type SearchActionKeys =
  | "qqSearch"
  | "kugouSearch"
  | "neteaseSearch"
  | "setOnlineSearchCategory"
  | "restoreOnlineTypedSearch"
  | "searchOnlineTyped"
  | "resetOnlineView";

export function createSearchActions(set: SetFn, get: GetFn): Pick<Store, SearchActionKeys> {
  return {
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
  };
}
