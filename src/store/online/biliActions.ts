//! B 站 UP 主关注列表、空间/收藏夹查询、视频解析与播放动作。
import { resetVipFailStreak } from "../playSession";
import { api } from "../../api";
import { tr } from "../../i18n";
import type { BiliFollow, QueueItem } from "../../types";
import type { Store } from "../contract";
import { capOnlineCache, pinnedIdsOf } from "../onlineCache";

type SetFn = (partial: Partial<Store> | ((s: Store) => Partial<Store>)) => void;
type GetFn = () => Store;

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

export { loadBiliFollows };

type BiliActionKeys =
  | "biliSetLogin"
  | "biliToggleFollow"
  | "biliReorderFollows"
  | "playBilibili"
  | "playBilibiliList"
  | "playSourceId"
  | "biliSpace"
  | "biliSpaceMore"
  | "biliSpaceCollection"
  | "biliSpaceCollectionMore"
  | "biliFavFolders"
  | "biliVideoInfo"
  | "biliLogout";

export function createBiliActions(set: SetFn, get: GetFn): Pick<Store, BiliActionKeys> {
  return {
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
    resetVipFailStreak();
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
      upNextCount: 0,
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },

  playSourceId(id) {
    resetVipFailStreak();
    set(() => ({
      playingSourceId: id,
      queue: [{ kind: "url", id }],
      qIndex: 0,
      history: [],
      upNextCount: 0,
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(0);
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
  };
}
