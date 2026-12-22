//! 在线曲库域主入口：组合搜索（searchActions）、下载（downloadActions）、B 站（biliActions）与登录/收藏/歌单导入。
import type { StateCreator } from "zustand";
import { api } from "../../api";
import { tr } from "../../i18n";
import type { KgSong, NeteaseTrack, NdSong, QqSong, QueueItem } from "../../types";
import type { Store } from "../contract";
import { capOnlineCache, pinnedIdsOf } from "../onlineCache";
import { resetVipFailStreak } from "../playSession";
import { jsonEq } from "../util";
import { createBiliActions, loadBiliFollows } from "./biliActions";
import { createDownloadActions } from "./downloadActions";
import { createSearchActions, makeEmptyTypedSearch } from "./searchActions";

type Fields = Pick<
  Store,
  | "neteaseResults"
  | "neteaseTotal"
  | "neteaseReqCount"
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

/** refreshLikedOnline 合并器（批量收藏并发触发时防旧快照覆盖新状态） */
let likedRefreshInFlight = false;
let likedRefreshDirty = false;


export const createOnlineSlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  neteaseResults: [],
  neteaseTotal: 0,
  neteaseReqCount: 0,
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
    resetVipFailStreak();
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
      upNextCount: 0,
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },

  playNdList(songs: NdSong[], idx: number) {
    resetVipFailStreak();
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
      upNextCount: 0,
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },

  // ---------- 网易云 ----------

  playQq(list, idx) {
    resetVipFailStreak();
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
      upNextCount: 0,
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },

  playKugou(list: KgSong[], idx: number) {
    resetVipFailStreak();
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
      upNextCount: 0,
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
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

  ...createBiliActions(set, get),
  ...createSearchActions(set, get),
  ...createDownloadActions(set, get),
});
