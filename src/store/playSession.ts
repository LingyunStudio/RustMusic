//! 播放会话持久化、随机洗牌序列、下一曲预测、冷启动续播与 VIP 熔断共享状态。
//! 抽取为独立共享模块，消除 `uiSlice -> playerSlice` 与 `onlineSlice -> playerSlice` 的平级 slice 互引用。

import { tr } from "../i18n";
import type { CurrentTrack, QueueItem } from "../types";
import type { Store } from "./contract";

/** 主界面允许独立设置循环和随机，系统控制区只有一个模式键。 */
type Transport = Pick<Store, "repeat" | "shuffle">;

export function transportMode(s: Transport) {
  return s.repeat === "one" ? "one" : s.shuffle ? "shuffle" : s.repeat;
}

export function cycleTransport(s: Transport): Transport {
  switch (transportMode(s)) {
    case "off": return { repeat: "all", shuffle: false };
    case "all": return { repeat: "one", shuffle: false };
    case "one": return { repeat: "all", shuffle: true };
    case "shuffle": return { repeat: "off", shuffle: false };
  }
}

export const PLAY_SESSION_STORAGE_KEY = "rustmusic.playSession.v1";

/** 冷启动恢复上次播放会话标记：首次点击“播放”时先加载曲目并自动跳转到上次保存的毫秒进度 */
let coldRestoredSession = false;
let pendingColdSeekMs: number | null = null;

export function markColdRestoredSession(posMs: number) {
  coldRestoredSession = true;
  pendingColdSeekMs = posMs > 1000 ? posMs : null;
}

export function clearColdRestoredSession() {
  coldRestoredSession = false;
  pendingColdSeekMs = null;
}

export function isColdRestoredSession(): boolean {
  return coldRestoredSession;
}

export function setColdRestoredSession(v: boolean) {
  coldRestoredSession = v;
}

export function getPendingColdSeekMs(): number | null {
  return pendingColdSeekMs;
}

export function setPendingColdSeekMs(ms: number | null) {
  pendingColdSeekMs = ms;
}

export function consumePendingColdSeekMs(): number | null {
  const v = pendingColdSeekMs;
  pendingColdSeekMs = null;
  coldRestoredSession = false;
  return v;
}

/** 连续 VIP/权益类播放失败计数：会员过期时连跳 3 首即熔断停止自动跳歌 */
let vipFailStreak = 0;

export function resetVipFailStreak() {
  vipFailStreak = 0;
}

export function incVipFailStreak(): number {
  vipFailStreak += 1;
  return vipFailStreak;
}

/** 生成以 startIdx 为首项的 Fisher-Yates 随机洗牌排列（保证一轮内零重复） */
export function buildShuffleOrder(
  length: number,
  startIdx: number,
  avoidFirstIdx?: number
): number[] {
  if (length <= 0) return [];
  const clampedStart = startIdx >= 0 && startIdx < length ? startIdx : -1;
  const rest: number[] = [];
  for (let i = 0; i < length; i++) {
    if (i !== clampedStart) rest.push(i);
  }
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = rest[i];
    rest[i] = rest[j];
    rest[j] = tmp;
  }
  const order = clampedStart >= 0 ? [clampedStart, ...rest] : rest;
  if (avoidFirstIdx != null && order.length > 1 && order[0] === avoidFirstIdx) {
    const swapIdx = 1 + Math.floor(Math.random() * (order.length - 1));
    const t = order[0];
    order[0] = order[swapIdx];
    order[swapIdx] = t;
  }
  return order;
}

const PROGRESS_KEY = "rustmusic.playProgress.v1";
// Try the entire queue first. If WebView storage is full, preserve a bounded
// window around the active track instead of discarding the latest session.
const FALLBACK_SIZE = 1500;
// 只弱引用上次保存的对象，避免会话记录阻止旧队列和各平台缓存被回收。
let snapshot: { revision: string; start: number; size: number; refs: WeakRef<object>[] } | null = null;
let revision = 0;

export function readPlaySession() {
  const raw = localStorage.getItem(PLAY_SESSION_STORAGE_KEY);
  if (!raw) return null;
  const saved = JSON.parse(raw);
  if (saved?.v !== 1 || !saved.revision) return saved;
  try {
    const progress = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "null");
    if (progress?.revision === saved.revision && Number.isInteger(progress.qIndex)
        && saved.queue?.[progress.qIndex]) {
      const { qIndex, repeat, shuffle, upNextCount, current, pos, dur } = progress;
      return { ...saved, qIndex, repeat, shuffle, upNextCount, current, pos, dur };
    }
  } catch { /* 进度损坏时保留最后一份完整快照 */ }
  return saved;
}

/** 持久化当前播放会话（循环/随机模式、队列、当前曲目及播放进度、队列引用的在线元数据） */
export function persistPlaySession(st: Store, limit = st.queue.length) {
  try {
    const refs = [st.queue, ...(st.shuffleOrder ? [st.shuffleOrder] : []), st.neteaseCache, st.qqCache, st.kugouCache, st.biliCache, st.ndCache];
    const previous = snapshot;
    if (previous && previous.refs.every((ref, i) => ref.deref() === refs[i])) {
      const qIndex = st.qIndex - previous.start;
      const size = previous.size;
      if (qIndex >= 0 && qIndex < size) {
        localStorage.setItem(PROGRESS_KEY, JSON.stringify({
          revision: previous.revision, qIndex,
          upNextCount: Math.min(st.upNextCount, size - 1 - qIndex),
          current: st.current, repeat: st.repeat, shuffle: st.shuffle,
          pos: Math.max(0, Math.round(st.pos)), dur: Math.max(0, Math.round(st.dur)),
        }));
        return;
      }
    }
    let queueSlice = st.queue;
    let savedQIndex = st.qIndex;
    if (queueSlice.length > limit) {
      const half = Math.floor(limit / 2);
      const start = Math.max(
        0,
        Math.min(st.qIndex - half, queueSlice.length - limit)
      );
      queueSlice = queueSlice.slice(start, start + limit);
      savedQIndex = Math.max(0, st.qIndex - start);
    }
    const netease: Record<number, import("../types").NeteaseTrack> = {};
    const qq: Record<string, import("../types").QqSong> = {};
    const kugou: Record<string, import("../types").KgSong> = {};
    const bili: Record<string, import("../types").BiliTrack> = {};
    const nd: Record<
      string,
      { title: string; artist: string; album: string; cover: string; durationMs: number }
    > = {};
    for (const q of queueSlice) {
      if (q.kind === "netease") {
        const v = st.neteaseCache[q.id as number];
        if (v) netease[q.id as number] = v;
      } else if (q.kind === "qq") {
        const v = st.qqCache[q.id as string];
        if (v) qq[q.id as string] = v;
      } else if (q.kind === "kugou") {
        const v = st.kugouCache[q.id as string];
        if (v) kugou[q.id as string] = v;
      } else if (q.kind === "bilibili") {
        const v = st.biliCache[q.id as string];
        if (v) bili[q.id as string] = v;
      } else if (q.kind === "navidrome") {
        const v = st.ndCache[q.id as string];
        if (v) nd[q.id as string] = v;
      }
    }
    const payload = {
      v: 1,
      revision: String(performance.timeOrigin) + "-" + (++revision),
      repeat: st.repeat,
      shuffle: st.shuffle,
      queue: queueSlice,
      shuffleOrder: st.shuffle && st.shuffleOrder?.length === st.queue.length
        ? st.shuffleOrder.map(i => i - (st.qIndex - savedQIndex)).filter(i => i >= 0 && i < queueSlice.length)
        : undefined,
      qIndex: savedQIndex,
      upNextCount: Math.min(st.upNextCount, Math.max(0, queueSlice.length - 1 - savedQIndex)),
      current: st.current,
      pos: Math.max(0, Math.round(st.pos)),
      dur: Math.max(0, Math.round(st.dur)),
      caches: { netease, qq, kugou, bili, nd },
    };
    localStorage.setItem(PLAY_SESSION_STORAGE_KEY, JSON.stringify(payload));
    snapshot = {
      revision: payload.revision, size: queueSlice.length, start: st.qIndex - savedQIndex,
      refs: refs.map(obj => new WeakRef(obj)),
    };
  } catch {
    if (limit > FALLBACK_SIZE) {
      snapshot = null;
      persistPlaySession(st, FALLBACK_SIZE);
    }
  }
}

/** 队列项显示名（失败提示用；取不到返回占位） */
export function titleOfQueueItem(
  item: { kind: string; id: number | string },
  caches: Pick<
    Store,
    "tracks" | "neteaseCache" | "qqCache" | "kugouCache" | "biliCache" | "ndCache" | "sources"
  >
): string {
  if (item.kind === "track") {
    return caches.tracks.find((t) => t.id === item.id)?.title ?? tr(`曲目 #${item.id}`, `Track #${item.id}`);
  }
  if (item.kind === "netease") {
    return caches.neteaseCache[item.id as number]?.name ?? tr(`网易云 #${item.id}`, `NetEase #${item.id}`);
  }
  if (item.kind === "qq") {
    return caches.qqCache[item.id as string]?.name ?? tr(`QQ音乐 #${item.id}`, `QQ Music #${item.id}`);
  }
  if (item.kind === "kugou") {
    return caches.kugouCache[item.id as string]?.name ?? tr(`酷狗 #${item.id}`, `KuGou #${item.id}`);
  }
  if (item.kind === "navidrome") {
    return caches.ndCache[item.id as string]?.title ?? `Navidrome #${item.id}`;
  }
  if (item.kind === "bilibili") {
    return caches.biliCache[item.id as string]?.title ?? tr(`B站 #${item.id}`, `Bilibili #${item.id}`);
  }
  return caches.sources.find((s) => s.id === item.id)?.title ?? tr(`音源 #${item.id}`, `Source #${item.id}`);
}

/** 下一曲索引选择（纯函数，无副作用）：`next()` 与引擎预载共用同一套判定。 */
export function peekNextIdx(
  s: {
    queue: QueueItem[];
    qIndex: number;
    upNextCount?: number;
    shuffleOrder?: number[];
    repeat: "off" | "all" | "one";
    shuffle: boolean;
    unavailable: Record<string, string>;
    failStreak: number;
    current: CurrentTrack | null;
  },
  auto = false,
  bypassRepeatOne = false
): number | null {
  const { queue, qIndex, repeat, shuffle, unavailable, current } = s;
  if (!queue.length) return null;
  if (auto && !bypassRepeatOne && repeat === "one" && current) {
    return Math.max(0, qIndex);
  }
  const upNext = s.upNextCount ?? 0;
  if (upNext > 0 && qIndex + 1 < queue.length) {
    const limit = Math.min(queue.length - 1, qIndex + upNext);
    for (let cand = Math.max(0, qIndex + 1); cand <= limit; cand++) {
      if (unavailable[`${queue[cand].kind}:${queue[cand].id}`] == null) {
        return cand;
      }
    }
  }
  if (shuffle && queue.length > 1) {
    const order =
      s.shuffleOrder && s.shuffleOrder.length === queue.length ? s.shuffleOrder : null;
    if (order) {
      const curPos = order.indexOf(qIndex);
      let step = curPos >= 0 ? curPos + 1 : 0;
      let guard = order.length;
      while (guard-- > 0) {
        if (step >= order.length) {
          if (repeat === "all") step = 0;
          else return null;
        }
        const cand = order[step];
        if (
          cand >= 0 &&
          cand < queue.length &&
          (cand !== qIndex || queue.length === 1) &&
          unavailable[`${queue[cand].kind}:${queue[cand].id}`] == null
        ) {
          return cand;
        }
        step++;
      }
      return null;
    }
    for (let step = 1; step < queue.length; step++) {
      const cand = (Math.max(0, qIndex) + step) % queue.length;
      if (unavailable[`${queue[cand].kind}:${queue[cand].id}`] == null) return cand;
    }
    return null;
  }
  let idx = qIndex + 1;
  let guard = queue.length;
  while (guard-- > 0) {
    if (idx >= queue.length) {
      if (repeat === "all") idx = 0;
      else return null;
    }
    if (unavailable[`${queue[idx].kind}:${queue[idx].id}`] == null) return idx;
    idx++;
  }
  return null;
}

const expanding = new WeakSet<NonNullable<Store["queueExtender"]>>();

export function maybeExtendQueue(set: (patch: Partial<Store>) => void, get: () => Store) {
  const { queue, qIndex, queueExtender: extend, failStreak } = get();
  if (!extend || expanding.has(extend) || failStreak || !queue.length || qIndex !== queue.length - 1) return;
  const tail = queue[qIndex];
  expanding.add(extend);
  void extend().then(items => {
    const now = get();
    if (now.queueExtender !== extend || now.queue[now.queue.length - 1] !== tail) return;
    if (!items?.length) {
      set({ queueExtender: null });
      return;
    }
    set({ queue: [...now.queue, ...items] });
    now.toast(tr(`已自动加载下一页，队列追加 ${items.length} 首`, `Loaded ${items.length} more tracks`), "info");
  }).catch(() => {}).finally(() => expanding.delete(extend));
}

/** 手动切歌与后端无缝续播必须一致地消费插队项和维护随机历史。 */
export function advanceQueue(s: Store, idx: number) {
  if (idx === s.qIndex) return { qIndex: idx, upNextCount: s.upNextCount, shuffleOrder: s.shuffleOrder, history: s.history };
  let nextUpNext = s.upNextCount;
  if (nextUpNext > 0 && idx > s.qIndex && idx <= s.qIndex + nextUpNext) {
    nextUpNext = Math.max(0, nextUpNext - (idx - s.qIndex));
  } else {
    nextUpNext = 0;
  }
  // 随机模式下若走完了一整轮洗牌并因 repeat="all" 回到 shuffleOrder[0]，生成新一轮洗牌防止每轮顺序雷同
  let nextShuffleOrder = s.shuffleOrder;
  if (
    s.shuffle &&
    s.upNextCount === 0 &&
    s.repeat === "all" &&
    s.shuffleOrder.length === s.queue.length &&
    s.shuffleOrder[0] === idx &&
    s.qIndex !== idx
  ) {
    nextShuffleOrder = buildShuffleOrder(s.queue.length, idx);
  }
  return {
    qIndex: idx,
    upNextCount: nextUpNext,
    shuffleOrder: nextShuffleOrder,
    history: [...s.history.slice(-50), s.qIndex],
  };
}
