//! 播放器域：播放队列、切歌/上一首/自动跳过失败项、进度与音量倍速、均衡器、歌词加载。
import type { StateCreator } from "zustand";
import { api } from "../api";
import { tr } from "../i18n";
import type { CurrentTrack, PlaylistEntryMeta, QueueItem } from "../types";
import type { Store } from "./contract";
import { capOnlineCache, pinnedIdsOf } from "./onlineCache";
import { pushDesktopLyrics } from "./util";

let playRequestGen = 0;
let seekRequestGen = 0;
let lyricsRequestGen = 0;

type Fields = Pick<
  Store,
  | "current"
  | "playing"
  | "pos"
  | "dur"
  | "playSeq"
  | "queue"
  | "qIndex"
  | "upNextCount"
  | "shuffleOrder"
  | "history"
  | "volume"
  | "speed"
  | "repeat"
  | "shuffle"
  | "eqGains"
  | "eqEnabled"
  | "eqPreamp"
  | "eqAntiClip"
  | "replayGain"
  | "pitchPreserve"
  | "unavailable"
  | "failStreak"
  | "failToastId"
  | "playingSourceId"
  | "scrubbing"
  | "sleepAt"
  | "sleepStopAfterTrack"
  | "sleepStopAfterQueue"
  | "setSleepMode"
  | "bumpSleepQueueCount"
  | "sleepQueueReached"
  | "clearQueueFromCurrent"
  | "dedupeQueue"
  | "queueExtender"
  | "lyrics"
  | "lyricsLoading"
  | "lyricsFor"
  | "playTracks"
  | "enqueueAndPlay"
  | "playSourceItem"
  | "playEntries"
  | "playQueueIndex"
  | "setQueueExtender"
  | "reportPlaybackFailure"
  | "entryToQueueItem"
  | "togglePlay"
  | "queueFinished"
  | "next"
  | "prev"
  | "seek"
  | "seekForward"
  | "seekBackward"
  | "setScrubbing"
  | "setVolume"
  | "setSleepTimer"
  | "setSpeed"
  | "setRepeat"
  | "toggleShuffle"
  | "setEq"
  | "setReplayGain"
  | "setPitchPreserve"
  | "addToQueue"
  | "addManyToQueue"
  | "playNext"
  | "removeQueueItem"
  | "reorderQueue"
  | "saveQueueAsPlaylist"
  | "clearQueue"
  | "jumpTo"
  | "loadLyricsByKey"
  | "loadLyrics"
  | "applyMediaControl"
>;

let volumeTimer: ReturnType<typeof setTimeout> | null = null;
let volumeLiveTimer: ReturnType<typeof setTimeout> | null = null;
let lastVolumeLiveAt = 0;
let pendingVolumeLive: number | null = null;
/** 冷启动恢复上次播放会话标记：首次点击“播放”时先加载曲目并自动跳转到上次保存的毫秒进度 */
let coldRestoredSession = false;
let pendingColdSeekMs: number | null = null;

export const PLAY_SESSION_STORAGE_KEY = "rustmusic.playSession.v1";

/** 生成以 startIdx 为首项的 Fisher-Yates 随机洗牌排列（保证一轮内零重复） */
export function buildShuffleOrder(length: number, startIdx: number, avoidFirstIdx?: number): number[] {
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
  // 新一轮循环重洗牌时，避免新轮第一首与刚播完的上一轮末首撞车连播两遍
  if (
    avoidFirstIdx != null &&
    order.length > 1 &&
    order[0] === avoidFirstIdx
  ) {
    const swapIdx = 1 + Math.floor(Math.random() * (order.length - 1));
    const t = order[0];
    order[0] = order[swapIdx];
    order[swapIdx] = t;
  }
  return order;
}

export function markColdRestoredSession(posMs: number) {
  coldRestoredSession = true;
  pendingColdSeekMs = posMs > 1000 ? posMs : null;
}

export function clearColdRestoredSession() {
  coldRestoredSession = false;
  pendingColdSeekMs = null;
}

/** 持久化当前播放会话（循环/随机模式、队列、当前曲目及播放进度、队列引用的在线元数据） */
export function persistPlaySession(st: Store) {
  try {
    const MAX_SAVED_QUEUE = 1500;
    let queueSlice = st.queue;
    let savedQIndex = st.qIndex;
    if (queueSlice.length > MAX_SAVED_QUEUE) {
      const half = Math.floor(MAX_SAVED_QUEUE / 2);
      const start = Math.max(
        0,
        Math.min(st.qIndex - half, queueSlice.length - MAX_SAVED_QUEUE)
      );
      queueSlice = queueSlice.slice(start, start + MAX_SAVED_QUEUE);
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
      repeat: st.repeat,
      shuffle: st.shuffle,
      queue: queueSlice,
      qIndex: savedQIndex,
      upNextCount: Math.min(st.upNextCount, Math.max(0, queueSlice.length - 1 - savedQIndex)),
      current: st.current,
      pos: Math.max(0, Math.round(st.pos)),
      dur: Math.max(0, Math.round(st.dur)),
      caches: { netease, qq, kugou, bili, nd },
    };
    localStorage.setItem(PLAY_SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // localStorage 满额或隐私模式不可用时静默忽略
  }
}
let sleepTimerRef: ReturnType<typeof setTimeout> | null = null;
/** 睡眠定时“播完列表”模式的已播计数与目标（启用时快照队列长度；
 *  随机播放不按序到尾、续页会追加——按计数判定才能保证触发） */
let sleepQueueTarget = 0;
let sleepQueueCount = 0;
/** 队列自动续页进行中：防止最后一条上的重复触发并发拉页 */
let queueExtendBusy = false;
/** 连续 VIP/权益类播放失败计数：会员过期是账号级持续状态，整队 VIP 歌
 *  逐首自动跳歌只是在逐首撞墙（每首还白付一次取链请求）——连跳 3 首即停 */
let vipFailStreak = 0;
/** 账号状态变化（重新登录成功）时清零 VIP 熔断计数：续费后重新扫码
 *  即刻恢复，无需等第一首歌播成功 */
export function resetVipFailStreak() {
  vipFailStreak = 0;
}
/** set_eq IPC 防抖定时器 */
let eqTimer: ReturnType<typeof setTimeout> | null = null;

/** 队列项显示名（失败提示用；取不到返回占位） */
function titleOfQueueItem(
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

/** 下一曲索引选择（纯函数，无副作用）：next() 与引擎预载共用同一套判定。
 *  1. 单曲循环（auto && !bypassRepeatOne）优先原曲重播；
 *  2. 用户显式点击「下一首播放」插入的优先队列（upNextCount > 0）**在随机播放模式下也严格按序优先消费**；
 *  3. 随机模式走确定性 Fisher-Yates shuffleOrder 序列（一轮内绝不重复，且与预载完全一致；repeat=off 播完一轮自然停止）。 */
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
  bypassRepeatOne = false,
): number | null {
  const { queue, qIndex, repeat, shuffle, unavailable, current } = s;
  if (!queue.length) return null;
  if (auto && !bypassRepeatOne && repeat === "one" && current) {
    // 单曲循环：重新播放当前曲目（qIndex 可能为 -1——当前项刚被删除，取 0）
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
      s.shuffleOrder && s.shuffleOrder.length === queue.length
        ? s.shuffleOrder
        : null;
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
    // 兜底：shuffleOrder 尚未同步时找一个非当前可播项
    for (let step = 1; step < queue.length; step++) {
      const cand = (Math.max(0, qIndex) + step) % queue.length;
      if (unavailable[`${queue[cand].kind}:${queue[cand].id}`] == null) return cand;
    }
    return null;
  }
  let idx = qIndex + 1;
  // 跳过已知失败的在线曲目（无版权/下架），最多检查一整圈防止死循环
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

export const createPlayerSlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  current: null,
  playing: false,
  pos: 0,
  dur: 0,
  queueFinished: false,
  playSeq: 0,
  scrubbing: false,
  queue: [],
  queueExtender: null,
  qIndex: 0,
  upNextCount: 0,
  shuffleOrder: [],
  history: [],
  volume: 0.8,
  sleepAt: null,
  sleepStopAfterTrack: false,
  sleepStopAfterQueue: false,
  speed: 1,
  repeat: "off",
  shuffle: false,
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  eqEnabled: false,
  eqPreamp: 0,
  eqAntiClip: true,
  replayGain: false,
  pitchPreserve: true,
  lyrics: null,
  lyricsLoading: false,
  lyricsFor: null,
  unavailable: {},
  failStreak: 0,
  failToastId: null,
  playingSourceId: null,
  // ---------- 播放 ----------

  playTracks(tracks, idx) {
    if (!tracks.length) return;
    clearColdRestoredSession();
    vipFailStreak = 0;
    const queue: QueueItem[] = tracks.map((t) => ({ kind: "track", id: t.id }));
    const target = Math.max(0, Math.min(idx, queue.length - 1));
    set((s) => ({
      queue,
      qIndex: target,
      upNextCount: 0,
      shuffleOrder: s.shuffle ? buildShuffleOrder(queue.length, target) : [],
      history: [],
      failStreak: 0,
      failToastId: null,
      // 队列被整体替换：此前在线列表注册的续页器上下文已失效，必须注销
      //（其尾部校验依赖旧队列尾条，巧合匹配时会把无关歌曲续进新队列）
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },
  enqueueAndPlay(tracks) {
    if (!tracks.length) return;
    clearColdRestoredSession();
    const newItems: QueueItem[] = tracks.map((t) => ({ kind: "track", id: t.id }));
    const { queue, qIndex, history, tracks: existingTracks } = get();

    // 补齐 tracks 缓存，确保播放器/列表能显示元数据
    const existingIds = new Set(existingTracks.map((t) => t.id));
    const mergedTracks = [...existingTracks];
    for (const t of tracks) {
      if (!existingIds.has(t.id)) {
        mergedTracks.push(t);
        existingIds.add(t.id);
      }
    }

    const target = queue.length;
    const nextQueue = [...queue, ...newItems];
    set((s) => ({
      tracks: mergedTracks,
      queue: nextQueue,
      qIndex: target,
      upNextCount: 0,
      shuffleOrder: s.shuffle ? buildShuffleOrder(nextQueue.length, target) : [],
      history: [...history.slice(-50), qIndex],
      failStreak: 0,
      failToastId: null,
    }));
    get().playQueueIndex(target);
  },
  playSourceItem(s) {
    clearColdRestoredSession();
    const queue: QueueItem[] = [{ kind: "url", id: s.id }];
    set(() => ({
      playingSourceId: s.id,
      queue,
      qIndex: 0,
      upNextCount: 0,
      shuffleOrder: [0],
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    api
      .playSource(s.id)
      .catch((e) => get().toast(tr(`播放音源失败：${e}`, `Failed to play source: ${e}`), "error"));
  },
  playEntries(entries: PlaylistEntryMeta[], idx: number) {
    clearColdRestoredSession();
    vipFailStreak = 0;
    const queue: QueueItem[] = [];
    // 按需懒克隆：纯本地列表不克隆/淘汰 5 份在线元数据缓存，避免无谓的 GC 与对象拷贝
    let neteaseCache: Store["neteaseCache"] | null = null;
    let qqCache: Store["qqCache"] | null = null;
    let kugouCache: Store["kugouCache"] | null = null;
    let biliCache: Store["biliCache"] | null = null;
    let ndCache: Store["ndCache"] | null = null;
    const st0 = get();
    for (const e of entries) {
      if (e.kind === "local" && e.trackId != null) {
        queue.push({ kind: "track", id: e.trackId });
      } else if (e.kind === "netease" && e.onlineId) {
        const idNum = Number(e.onlineId);
        if (!neteaseCache) neteaseCache = { ...st0.neteaseCache };
        neteaseCache[idNum] = {
          id: idNum,
          name: e.title,
          ar: [{ name: e.artist }],
          al: { name: e.album, picUrl: e.cover },
          dt: Math.round(e.duration * 1000),
          fee: e.vip ? 1 : 0,
        };
        queue.push({ kind: "netease", id: idNum });
      } else if (e.kind === "qq" && e.onlineId) {
        // e.cover 为完整封面 URL，最后一段即 albumMid
        const albumMid = e.cover.match(/M000([0-9A-Za-z]+)\.jpg?/)?.[1] ?? "";
        if (!qqCache) qqCache = { ...st0.qqCache };
        qqCache[e.onlineId] = {
          id: e.onlineId,
          name: e.title,
          singer: e.artist,
          album: e.album,
          albumMid,
          mediaMid: e.mediaMid ?? "",
          durationMs: Math.round(e.duration * 1000),
          vip: e.vip ?? false,
        };
        queue.push({ kind: "qq", id: e.onlineId });
      } else if (e.kind === "kugou" && e.onlineId) {
        if (!kugouCache) kugouCache = { ...st0.kugouCache };
        kugouCache[e.onlineId] = {
          id: e.onlineId,
          name: e.title,
          singer: e.artist,
          album: e.album,
          durationMs: Math.round(e.duration * 1000),
          cover: e.cover,
          vip: e.vip ?? false,
          // media_mid 列存专辑音频 ID（播放/导入时写入），恢复播放可用
          albumAudioId: Number(e.mediaMid) || 0,
        };
        queue.push({ kind: "kugou", id: e.onlineId });
      } else if (e.kind === "bilibili" && e.onlineId) {
        if (!biliCache) biliCache = { ...st0.biliCache };
        biliCache[e.onlineId] = {
          rid: e.onlineId,
          title: e.title,
          artist: e.artist,
          album: e.album,
          cover: e.cover,
          durationMs: Math.round(e.duration * 1000),
        };
        queue.push({ kind: "bilibili", id: e.onlineId });
      } else if (e.kind === "navidrome" && e.onlineId) {
        if (!ndCache) ndCache = { ...st0.ndCache };
        ndCache[e.onlineId] = {
          title: e.title,
          artist: e.artist,
          album: e.album,
          cover: e.cover,
          durationMs: Math.round(e.duration * 1000),
        };
        queue.push({ kind: "navidrome", id: e.onlineId });
      }
    }
    let target = Math.max(0, Math.min(idx, queue.length - 1));
    // 双击已知失败的曲目：从点击处向后找第一个可播项（全是坏项则停在原地提示）
    const avail = queue.findIndex(
      (q, i) => i >= target && st0.unavailable[`${q.kind}:${q.id}`] == null
    );
    if (avail >= 0) target = avail;
    const pinOf = (kind: string) =>
      pinnedIdsOf(kind, { queue, likedOnline: st0.likedOnline });
    set((s) => ({
      ...(neteaseCache
        ? { neteaseCache: capOnlineCache("netease", neteaseCache, s.neteaseCache, pinOf("netease")) }
        : {}),
      ...(qqCache ? { qqCache: capOnlineCache("qq", qqCache, s.qqCache, pinOf("qq")) } : {}),
      ...(kugouCache
        ? { kugouCache: capOnlineCache("kugou", kugouCache, s.kugouCache, pinOf("kugou")) }
        : {}),
      ...(ndCache ? { ndCache: capOnlineCache("nd", ndCache, s.ndCache, pinOf("navidrome")) } : {}),
      ...(biliCache
        ? { biliCache: capOnlineCache("bili", biliCache, s.biliCache, pinOf("bilibili")) }
        : {}),
      queue,
      qIndex: target,
      upNextCount: 0,
      shuffleOrder: s.shuffle ? buildShuffleOrder(queue.length, target) : [],
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    if (queue.length) get().playQueueIndex(target);
  },

  entryToQueueItem(e) {
    if (e.kind === "local" && e.trackId != null) {
      return { kind: "track", id: e.trackId };
    }
    if (e.kind === "netease" && e.onlineId) {
      const idNum = Number(e.onlineId);
      if (!Number.isFinite(idNum) || idNum <= 0) return null;
      const neteaseCache = { ...get().neteaseCache };
      neteaseCache[idNum] = {
        id: idNum,
        name: e.title,
        ar: [{ name: e.artist }],
        al: { name: e.album, picUrl: e.cover },
        dt: Math.round(e.duration * 1000),
        fee: e.vip ? 1 : 0,
      };
      set({ neteaseCache: capOnlineCache("netease", neteaseCache, get().neteaseCache, pinnedIdsOf("netease", get())) });
      return { kind: "netease", id: idNum };
    }
    if (e.kind === "qq" && e.onlineId) {
      const albumMid = e.cover.match(/M000([0-9A-Za-z]+)\.jpg?/)?.[1] ?? "";
      const qqCache = { ...get().qqCache };
      qqCache[e.onlineId] = {
        id: e.onlineId,
        name: e.title,
        singer: e.artist,
        album: e.album,
        albumMid,
        mediaMid: e.mediaMid ?? "",
        durationMs: Math.round(e.duration * 1000),
        vip: e.vip ?? false,
      };
      set({ qqCache: capOnlineCache("qq", qqCache, get().qqCache, pinnedIdsOf("qq", get())) });
      return { kind: "qq", id: e.onlineId };
    }
    if (e.kind === "kugou" && e.onlineId) {
      const kugouCache = { ...get().kugouCache };
      kugouCache[e.onlineId] = {
        id: e.onlineId,
        name: e.title,
        singer: e.artist,
        album: e.album,
        durationMs: Math.round(e.duration * 1000),
        cover: e.cover,
        vip: e.vip ?? false,
        albumAudioId: Number(e.mediaMid) || 0,
      };
      set({ kugouCache: capOnlineCache("kugou", kugouCache, get().kugouCache, pinnedIdsOf("kugou", get())) });
      return { kind: "kugou", id: e.onlineId };
    }
    if (e.kind === "bilibili" && e.onlineId) {
      const biliCache = { ...get().biliCache };
      biliCache[e.onlineId] = {
        rid: e.onlineId,
        title: e.title,
        artist: e.artist,
        album: e.album,
        cover: e.cover,
        durationMs: Math.round(e.duration * 1000),
      };
      set({ biliCache: capOnlineCache("bili", biliCache, get().biliCache, pinnedIdsOf("bilibili", get())) });
      return { kind: "bilibili", id: e.onlineId };
    }
    if (e.kind === "navidrome" && e.onlineId) {
      const ndCache = { ...get().ndCache };
      ndCache[e.onlineId] = {
        title: e.title,
        artist: e.artist,
        album: e.album,
        cover: e.cover,
        durationMs: Math.round(e.duration * 1000),
      };
      set({ ndCache: capOnlineCache("nd", ndCache, get().ndCache, pinnedIdsOf("navidrome", get())) });
      return { kind: "navidrome", id: e.onlineId };
    }
    return null;
  },

  setQueueExtender(fn) {
    set({ queueExtender: fn });
  },

  /** 播放中的音频下载失败（player://download-failed → ended）计入连跳统计。
   *  与 playQueueIndex 内部的 fail() 同一套分类与熔断：登录过期只提示；
   *  无版权/下架置灰；VIP 连续失败熔断；一般失败连跳达上限即停止。 */
  reportPlaybackFailure(msg) {
    const st = get();
    const i = st.qIndex;
    const item = st.queue[i];
    if (!item) return;
    const needRelogin =
      /登录已过期|请重新登录|未登录|session expired|not logged in|please log in|sign in/i.test(
        msg
      );
    const permanent =
      !needRelogin &&
      /无版权|下架|已失效|信息失效|copyright|unavailable|removed|taken down/i.test(
        msg
      );
    const vipRelated =
      !needRelogin &&
      /VIP|会员|付费|权益|membership|entitlement|paid|purchase|premium/i.test(
        msg
      );
    const key = `${item.kind}:${item.id}`;
    set((s) => ({
      unavailable: permanent ? { ...s.unavailable, [key]: msg } : s.unavailable,
      failStreak: s.failStreak + 1,
    }));
    const streak = get().failStreak;
    const title = titleOfQueueItem(item, get());
    const text = needRelogin
      ? msg
      : streak > 1
        ? tr(
            `已连续 ${streak} 首播放失败（最近：「${title}」${msg}）`,
            `${streak} tracks failed in a row (latest: "${title}" ${msg})`
          )
        : tr(
            `「${title}」播放失败：${msg}`,
            `Failed to play "${title}": ${msg}`
          );
    const prev = get().failToastId;
    if (prev != null) get().dismissToast(prev);
    set({ failToastId: get().toast(text, "error") });
    if (needRelogin) return;
    if (vipRelated) {
      vipFailStreak += 1;
      if (vipFailStreak >= 3) {
        api.stop().catch(() => {});
        set({ playing: false, pos: 0 });
        get().toast(
          tr(
            `已连续 ${vipFailStreak} 首 VIP/付费曲目无法播放——账号会员可能已过期，已停止自动跳歌`,
            `${vipFailStreak} VIP/paid tracks failed in a row — membership may have expired, auto-skip stopped`
          ),
          "error"
        );
        return;
      }
    }
    if (streak < Math.min(get().queue.length, 8)) {
      get().next(true, false, true);
    } else {
      api.stop().catch(() => {});
      set({ playing: false, pos: 0 });
      get().toast(
        tr(
          `已连续 ${streak} 首无法播放——已停止自动跳歌，请检查网络或登录状态后重试`,
          `${streak} tracks failed to play — auto-skip stopped; check your network or login status and retry`
        ),
        "error"
      );
    }
  },
  playQueueIndex(i) {
    if (coldRestoredSession) clearColdRestoredSession();
    const { queue } = get();
    const item = queue[i];
    if (!item) return;
    const myPlayGen = ++playRequestGen;
    // 任何一次开播都解除“队列已播完”标记
    if (get().queueFinished) set({ queueFinished: false });

    // 自动续页：播到队列最后一条时，若来源（搜索/在线榜单）还有下一页，
    // 后台加载并追加进队列——最后一首自然播完后无缝继续，代替人工点
    // "加载更多"。extender 由列表视图注册；返回 null（无更多/上下文失效）
    // 即注销。busy 防同一首上的重复触发并发拉页。
    if (i === queue.length - 1 && !queueExtendBusy && get().failStreak === 0) {
      const extender = get().queueExtender;
      if (extender) {
        queueExtendBusy = true;
        extender()
          .then((items) => {
            // 若在途期间用户已切换到其他歌单/队列，丢弃过期续页结果
            if (get().queueExtender !== extender) return;
            if (items && items.length) {
              set((s) => ({ queue: [...s.queue, ...items] }));
              // 续页对用户可见化：这是“最后一首播完继续播下一页”的来源，
              // 不提示的话表现为“不知道在播什么”
              get().toast(
                tr(
                  `已自动加载下一页，队列追加 ${items.length} 首（当前列表播完后继续播放）`,
                  `Loaded next page automatically: appended ${items.length} track(s) to queue`
                ),
                "info"
              );
            } else {
              set({ queueExtender: null });
            }
          })
          .catch(() => {})
          .finally(() => {
            queueExtendBusy = false;
          });
      }
    }
    // 维护“正在播放的自定义音源 id”（供 SourcesView 高亮；非 url 播放时清除）
    if (item.kind === "url") set({ playingSourceId: item.id });
    else if (get().playingSourceId != null) set({ playingSourceId: null });

    /** 播放失败统一处理：提示 + 按需标记不可用（列表置灰）+ 自动跳下一首。
     *  只有真永久失败（无版权/下架/信息失效）才置灰；
     *  VIP/权益不足随登录与会员状态可恢复，网络错误是瞬时的——都不标记，
     *  下次仍会尝试。登录过期则整个队列都会失败：立即停止并提示重新登录，
     *  不再连跳刷屏。 */
    const fail = (msg: string) => {
      // 用户已切到更新的曲目：忽略旧曲目的延迟失败，避免误跳新曲
      if (myPlayGen !== playRequestGen) return;
      const needRelogin =
        /登录已过期|请重新登录|未登录|session expired|not logged in|please log in|sign in/i.test(
          msg
        );
      const permanent =
        !needRelogin &&
        /无版权|下架|已失效|信息失效|copyright|unavailable|removed|taken down/i.test(
          msg
        );
      // VIP/权益类失败与登录过期同级对待的信号：会员过期后队列里的
      // VIP 歌会全部逐首失败，不能像坏歌那样一路跳下去
      const vipRelated =
        !needRelogin &&
        /VIP|会员|付费|权益|membership|entitlement|paid|purchase|premium/i.test(
          msg
        );
      const key = `${item.kind}:${item.id}`;
      set((s) => ({
        unavailable: permanent
          ? { ...s.unavailable, [key]: msg }
          : s.unavailable,
        failStreak: s.failStreak + 1,
      }));
      // 失败提示只保留一条、原地更新（连跳多少首都只占一个位置，不刷屏）：
      // 首次失败报具体原因，连跳时滚动显示累计数与最近一首；登录过期
      // 则整条提示就是原因本身，手动再点别的歌也只更新这一条
      const streak = get().failStreak;
      const title = titleOfQueueItem(item, get());
      const text = needRelogin
        ? msg
        : streak > 1
          ? tr(
              `已连续跳过 ${streak} 首无法播放的歌曲（最近：「${title}」${msg}）`,
              `Skipped ${streak} unplayable tracks in a row (latest: "${title}" ${msg})`
            )
          : tr(
              `跳过「${title}」：${msg}`,
              `Skipped "${title}": ${msg}`
            );
      const prev = get().failToastId;
      if (prev != null) get().dismissToast(prev);
      set({ failToastId: get().toast(text, "error") });
      // 登录过期：整个队列都会失败，停止继续尝试即可。
      // 注意：失败的只是"切歌尝试"，引擎里可能仍在放换队列前的歌
      // （如在线曲目失败回落的场景），绝不能动 playing——按钮和进度
      // 一律以引擎的 player://nowplaying 事件为准。
      if (needRelogin) return;
      // VIP/权益失败熔断：连续 3 首即停止自动跳歌（会员过期不是曲目问题，
      // 跳完整个队列也一首都播不出，反而每首都浪费一次取链请求）
      if (vipRelated) {
        vipFailStreak += 1;
        if (vipFailStreak >= 3) {
          api.stop().catch(() => {});
          set({ playing: false, pos: 0 });
          get().toast(
            tr(
              `已连续 ${vipFailStreak} 首 VIP/付费曲目无法播放——账号会员可能已过期，已停止自动跳歌（续费或换免费曲目后继续）`,
              `${vipFailStreak} VIP/paid tracks failed in a row — membership may have expired, auto-skip stopped (renew or switch to free tracks)`
            ),
            "error"
          );
          return;
        }
      }
      // 连跳上限：队列长度与 8 取小——自动续页会让队列越跳越长，
      // 只按长度上限会表现为"无限跳下一首"（issue#8-3）
      if (streak < Math.min(queue.length, 8)) {
        // 失败自动跳歌必须绕过单曲循环：repeat-one 下 next(true) 会重播
        // 刚失败的同一首，坏歌被反复重试直到 failStreak 追平队列长度
        get().next(true, false, true);
      } else {
        api.stop().catch(() => {});
        set({ playing: false, pos: 0 });
        get().toast(
          tr(
            `已连续 ${streak} 首无法播放——已停止自动跳歌，请检查网络或登录状态后重试`,
            `${streak} tracks failed to play — auto-skip stopped; check your network or login status and retry`
          ),
          "error"
        );
      }
    };
    // 开播成功则清零连跳计数（含 VIP 熔断计数），并自愈清除本曲历史置灰标记
    //（元数据后补/状态恢复后同一曲目仍可正常播放，kugou 等无登录态
    // 刷新路径的来源也由此恢复；登录刷新的前缀清理只作兜底）
    const ok = () => {
      if (myPlayGen !== playRequestGen) return;
      vipFailStreak = 0;
      const resumeMs = pendingColdSeekMs;
      pendingColdSeekMs = null;
      coldRestoredSession = false;
      set((s) => {
        const key = `${item.kind}:${item.id}`;
        if (s.unavailable[key] == null)
          return { failStreak: 0, failToastId: null };
        const { [key]: _cleared, ...rest } = s.unavailable;
        return { unavailable: rest, failStreak: 0, failToastId: null };
      });
      if (resumeMs != null && resumeMs > 1000) {
        get().seek(resumeMs);
      }
    };

    if (item.kind === "track") {
      api.playTrack(item.id).then(ok).catch((e) => fail(String(e)));
    } else if (item.kind === "netease") {
      const t = get().neteaseCache[item.id];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      api
        .neteasePlay({
          id: t.id,
          title: t.name,
          artist: t.ar.map((a) => a.name).join(" / "),
          album: t.al?.name ?? "",
          cover: t.al?.picUrl ?? "",
          durationMs: t.dt,
        })
        .then(ok)
        .catch((e) => fail(String(e)));
    } else if (item.kind === "qq") {
      const t = get().qqCache[item.id];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      api
        .qqPlay({
          songmid: t.id,
          title: t.name,
          artist: t.singer,
          album: t.album,
          albumMid: t.albumMid,
          mediaMid: t.mediaMid,
          durationMs: t.durationMs,
          vip: t.vip ?? false,
        })
        .then(ok)
        .catch((e) => fail(String(e)));
    } else if (item.kind === "kugou") {
      const t = get().kugouCache[item.id];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      api
        .kugouPlay({
          hash: t.id,
          title: t.name,
          artist: t.singer,
          album: t.album,
          cover: t.cover,
          durationMs: t.durationMs,
          vip: t.vip ?? false,
          albumAudioId: t.albumAudioId ?? 0,
          albumId: t.albumId ?? 0,
          hqHash: t.hqHash ?? "",
          sqHash: t.sqHash ?? "",
          superHash: t.superHash ?? "",
        })
        .then(ok)
        .catch((e) => fail(String(e)));
    } else if (item.kind === "navidrome") {
      const t = get().ndCache[item.id as string];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      const server = localStorage.getItem("navidrome.ui.server") ?? "";
      const username = localStorage.getItem("navidrome.ui.username") ?? "";
      api
        .navidromePlay(server, username, {
          id: item.id as string,
          title: t.title,
          artist: t.artist,
          album: t.album,
          cover: t.cover,
          durationMs: t.durationMs,
        })
        .then(ok)
        .catch((e) => fail(String(e)));
    } else if (item.kind === "bilibili") {
      const t = get().biliCache[item.id as string];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      api
        .bilibiliPlay({
          rid: t.rid,
          title: t.title,
          artist: t.artist,
          album: t.album,
          cover: t.cover,
          durationMs: t.durationMs,
        })
        .then(ok)
        .catch((e) => fail(String(e)));
    } else if (item.kind === "url") {
      api.playSource(item.id).then(ok).catch((e) => fail(String(e)));
    }
  },
  togglePlay() {
    const { current, queue, qIndex, tracks } = get();
    if (!current) {
      if (queue.length) {
        get().playQueueIndex(Math.max(0, qIndex));
      } else if (tracks.length) {
        get().playTracks(tracks, 0);
      }
      return;
    }
    // 冷启动恢复的上次听歌现场：后端引擎尚未装载音频流，首次点播放直接按当前索引装载并跳转至上次进度
    if (coldRestoredSession && !get().playing && queue.length) {
      coldRestoredSession = false;
      const savedPos = get().pos;
      pendingColdSeekMs = savedPos > 1000 ? savedPos : null;
      get().playQueueIndex(Math.max(0, Math.min(qIndex, queue.length - 1)));
      return;
    }
    // 队列已自然播完：按“播放”= 从队列第一首（随机模式为洗牌首项）重新开始
    if (get().queueFinished && queue.length) {
      const st = get();
      const firstIdx =
        st.shuffle && queue.length > 1
          ? buildShuffleOrder(queue.length, -1, st.qIndex)[0] ?? 0
          : 0;
      set((s) => ({
        qIndex: firstIdx,
        shuffleOrder: s.shuffle ? buildShuffleOrder(queue.length, firstIdx) : [],
      }));
      get().playQueueIndex(firstIdx);
      return;
    }
    api.playPause().catch((e) => get().toast(String(e), "error"));
  },

  next(auto = false, ended = false, bypassRepeatOne = false) {
    clearColdRestoredSession();
    const st0 = get();
    const { queue } = st0;
    if (!queue.length) return;

    const idx = peekNextIdx(st0, auto, bypassRepeatOne);
    if (idx == null) {
      if (ended || !get().playing) set({ playing: false, pos: 0 });
      if (ended) {
        set({ queueFinished: true });
        api.stop().catch(() => {});
      }
      return;
    }
    set((s) => {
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
    });
    get().playQueueIndex(idx);
  },
  prev() {
    const { queue, qIndex, shuffle, history } = get();
    if (!queue.length) return;
    // shuffle：按播放历史回跳——history 是每次切歌记录的"来时的位置"，
    // 逐个弹出直到找到可播项；历史耗尽再走常规回绕（此后 prev 继续回绕）
    if (shuffle && history.length > 0) {
      let h = [...history];
      let guard = h.length;
      while (guard-- > 0) {
        const last = h[h.length - 1];
        h = h.slice(0, -1);
        const item = last >= 0 ? queue[last] : undefined;
        if (
          item &&
          get().unavailable[`${item.kind}:${item.id}`] == null
        ) {
          set({ qIndex: last, history: h });
          get().playQueueIndex(last);
          return;
        }
      }
    }
    // 直接切到上一曲（到列表头则回绕到最后一首），跳过已知失败项
    let idx = qIndex > 0 ? qIndex - 1 : queue.length - 1;
    let guard = queue.length;
    while (guard-- > 0) {
      const q = queue[idx];
      if (get().unavailable[`${q.kind}:${q.id}`] == null) break;
      idx = idx > 0 ? idx - 1 : queue.length - 1;
    }
    if (get().unavailable[`${queue[idx].kind}:${queue[idx].id}`] != null) return;
    set((s) => ({ qIndex: idx, history: [...s.history.slice(-50), s.qIndex] }));
    get().playQueueIndex(idx);
  },

  setScrubbing(v) {
    if (v) seekRequestGen += 1;
    set({ scrubbing: v });
  },

  seek(ms) {
    if (coldRestoredSession) {
      // 冷恢复暂停态下用户先拖了进度条：更新待恢复起点，点播放时直达新位置
      pendingColdSeekMs = Math.max(0, Math.round(ms));
      set({ pos: ms, scrubbing: false });
      pushDesktopLyrics(get());
      persistPlaySession(get());
      return;
    }
    const mySeekGen = ++seekRequestGen;
    // scrubbing 保持锁定直到本次后端 seek 完成（FLAC 重建耗时数百 ms）；
    // 若期间开始了新一轮拖动，旧请求的 finally 不会误解新锁
    set({ pos: ms });
    // 暂停中拖动进度条不会有后续 pos 事件帧（引擎只在播放中发）：
    // 主动推一帧，否则桌面歌词停在旧行不动
    pushDesktopLyrics(get());
    api
      .seek(Math.round(ms))
      .catch((e) => get().toast(tr(`跳转失败：${e}`, `Seek failed: ${e}`), "error"))
      .finally(() => {
        if (mySeekGen === seekRequestGen) set({ scrubbing: false });
      });
  },

  seekForward(stepMs = 5000) {
    if (!get().current) return;
    const { pos, dur } = get();
    const maxDur = dur || (pos + stepMs);
    const target = Math.min(pos + stepMs, maxDur);
    get().seek(target);
  },

  seekBackward(stepMs = 5000) {
    if (!get().current) return;
    const { pos } = get();
    const target = Math.max(0, pos - stepMs);
    get().seek(target);
  },

  setVolume(v) {
    const vol = Math.max(0, Math.min(1, v));
    set({ volume: vol });
    // 1) 实时音频增益：30ms 节流（首尾双触发），拖动滑块与长按快捷键期间音量实时丝滑跟随，零 SQLite 锁竞争
    const now = performance.now();
    const elapsed = now - lastVolumeLiveAt;
    if (elapsed >= 30) {
      lastVolumeLiveAt = now;
      pendingVolumeLive = null;
      if (volumeLiveTimer) {
        clearTimeout(volumeLiveTimer);
        volumeLiveTimer = null;
      }
      api.setVolumeLive(vol).catch(() => {});
    } else {
      pendingVolumeLive = vol;
      if (!volumeLiveTimer) {
        volumeLiveTimer = setTimeout(() => {
          volumeLiveTimer = null;
          lastVolumeLiveAt = performance.now();
          if (pendingVolumeLive != null) {
            const target = pendingVolumeLive;
            pendingVolumeLive = null;
            api.setVolumeLive(target).catch(() => {});
          }
        }, 30 - elapsed);
      }
    }
    // 2) SQLite 持久化：400ms 尾部防抖落盘，仅在停止拖动后写一次数据库
    if (volumeTimer) clearTimeout(volumeTimer);
    volumeTimer = setTimeout(() => {
      volumeTimer = null;
      api.setVolume(vol).catch(() => {});
    }, 400);
  },

  setSleepTimer(min) {
    if (sleepTimerRef) {
      clearTimeout(sleepTimerRef);
      sleepTimerRef = null;
    }
    if (min == null) {
      set({ sleepAt: null, sleepStopAfterTrack: false, sleepStopAfterQueue: false });
      api.sleepTimerSet(0).catch(() => {});
      return;
    }
    const deadline = Date.now() + min * 60000;
    set({ sleepStopAfterTrack: false, sleepStopAfterQueue: false, sleepAt: deadline });
    // 同步截止时间给后端 monitor 线程，确保主窗口托盘挂起期间也能准时停播
    api.sleepTimerSet(deadline).catch(() => {});
    sleepTimerRef = setTimeout(() => {
      sleepTimerRef = null;
      if (get().sleepAt == null) return;
      set({ sleepAt: null, playing: false, pos: 0 });
      api.sleepTimerSet(0).catch(() => {});
      api.stop().catch(() => {});
      get().toast(tr("定时时间到，已停止播放", "Sleep timer ended, playback stopped"), "info");
    }, min * 60000);
  },

  setSleepMode(mode) {
    if (mode === "track") {
      // 两种模式互斥；到点模式也一并取消（用户显式选择了新模式）
      if (sleepTimerRef) {
        clearTimeout(sleepTimerRef);
        sleepTimerRef = null;
      }
      api.sleepTimerSet(0).catch(() => {});
      set({ sleepStopAfterTrack: true, sleepStopAfterQueue: false, sleepAt: null });
      get().toast(tr("将在播完当前歌曲后停止", "Will stop after current track"), "info");
    } else if (mode === "queue") {
      if (sleepTimerRef) {
        clearTimeout(sleepTimerRef);
        sleepTimerRef = null;
      }
      api.sleepTimerSet(0).catch(() => {});
      // 快照当前剩余待播曲数作为目标（而非整队长度），避免中间开启时多播一整圈
      const rem = Math.max(1, get().queue.length - Math.max(0, get().qIndex));
      sleepQueueTarget = get().queue.length > 0 ? rem : 0;
      sleepQueueCount = 0;
      set({ sleepStopAfterTrack: false, sleepStopAfterQueue: true, sleepAt: null });
      get().toast(
        sleepQueueTarget > 0
          ? tr(
              `将在播完当前列表（剩 ${sleepQueueTarget} 首）后停止`,
              `Will stop after current queue (${sleepQueueTarget} tracks left)`
            )
          : tr("将在播完当前列表后停止", "Will stop after current queue"),
        "info"
      );
    } else {
      set({ sleepStopAfterTrack: false, sleepStopAfterQueue: false });
    }
  },

  setSpeed(v) {
    set({ speed: v });
    api.setSpeed(v).catch(() => {});
  },

  setRepeat(m) {
    set({ repeat: m });
    persistPlaySession(get());
  },

  toggleShuffle() {
    set((s) => {
      const next = !s.shuffle;
      return {
        shuffle: next,
        shuffleOrder: next ? buildShuffleOrder(s.queue.length, s.qIndex) : [],
      };
    });
    persistPlaySession(get());
  },
  addToQueue(item) {
    set((s) => {
      const newIdx = s.queue.length;
      const nextQueue = [...s.queue, item];
      let nextOrder = s.shuffleOrder;
      if (s.shuffle) {
        if (nextOrder.length === s.queue.length) {
          nextOrder = [...nextOrder];
          const curPos = Math.max(0, nextOrder.indexOf(s.qIndex));
          const insertPos = curPos + 1 + Math.floor(Math.random() * (nextOrder.length - curPos));
          nextOrder.splice(insertPos, 0, newIdx);
        } else {
          nextOrder = buildShuffleOrder(nextQueue.length, s.qIndex);
        }
      }
      return { queue: nextQueue, shuffleOrder: nextOrder };
    });
    get().toast(tr("已加入播放队列", "Added to queue"), "success");
  },

  addManyToQueue(items) {
    if (!items.length) return;
    set((s) => {
      const oldLen = s.queue.length;
      const nextQueue = [...s.queue, ...items];
      let nextOrder = s.shuffleOrder;
      if (s.shuffle) {
        if (nextOrder.length === oldLen) {
          const added = items.map((_, k) => oldLen + k);
          for (let i = added.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const t = added[i];
            added[i] = added[j];
            added[j] = t;
          }
          nextOrder = [...nextOrder, ...added];
        } else {
          nextOrder = buildShuffleOrder(nextQueue.length, s.qIndex);
        }
      }
      return { queue: nextQueue, shuffleOrder: nextOrder };
    });
    get().toast(
      tr(
        `已把 ${items.length} 首加入队列`,
        `Added ${items.length} ${items.length === 1 ? "track" : "tracks"} to queue`,
      ),
      "success",
    );
  },

  playNext(item) {
    set((s) => {
      const q = [...s.queue];
      const insertAt = Math.min(q.length, Math.max(0, s.qIndex + 1));
      q.splice(insertAt, 0, item);
      const history = s.history.map((h) => (h >= insertAt ? h + 1 : h));
      let shuffleOrder = s.shuffleOrder;
      if (s.shuffle) {
        if (shuffleOrder.length === s.queue.length) {
          const shifted = shuffleOrder.map((idx) => (idx >= insertAt ? idx + 1 : idx));
          const curPos = Math.max(0, shifted.indexOf(s.qIndex));
          shifted.splice(curPos + 1, 0, insertAt);
          shuffleOrder = shifted;
        } else {
          shuffleOrder = buildShuffleOrder(q.length, s.qIndex);
        }
      }
      return {
        queue: q,
        upNextCount: s.upNextCount + 1,
        history,
        shuffleOrder,
      };
    });
    get().toast(tr("将在当前曲目后优先播放", "Queued to play next"), "success");
  },

  removeQueueItem(i) {
    set((s) => {
      const q = s.queue.filter((_, idx) => idx !== i);
      let qIndex = s.qIndex;
      let upNextCount = s.upNextCount;
      if (i > s.qIndex && i <= s.qIndex + s.upNextCount) {
        upNextCount = Math.max(0, upNextCount - 1);
      }
      if (i <= s.qIndex) qIndex = Math.max(-1, qIndex - 1);
      const history = s.history
        .filter((h) => h !== i)
        .map((h) => (h > i ? h - 1 : h));
      const shuffleOrder = s.shuffle
        ? s.shuffleOrder
            .filter((idx) => idx !== i)
            .map((idx) => (idx > i ? idx - 1 : idx))
        : [];
      return { queue: q, qIndex, upNextCount, history, shuffleOrder };
    });
  },

  reorderQueue(from, to) {
    set((s) => {
      if (
        from === to ||
        from < 0 ||
        to < 0 ||
        from >= s.queue.length ||
        to >= s.queue.length
      ) {
        return {};
      }
      const remap = (idx: number): number => {
        if (idx === from) return to;
        if (from < to && idx > from && idx <= to) return idx - 1;
        if (to < from && idx >= to && idx < from) return idx + 1;
        return idx;
      };
      const q = [...s.queue];
      const [moved] = q.splice(from, 1);
      q.splice(to, 0, moved);
      const qIndex = s.qIndex >= 0 ? remap(s.qIndex) : s.qIndex;
      const history = s.history.map(remap);
      const shuffleOrder = s.shuffle
        ? s.shuffleOrder.length === s.queue.length
          ? s.shuffleOrder.map(remap)
          : buildShuffleOrder(q.length, qIndex)
        : [];
      // 用户在队列面板把某首歌拖到紧贴当前歌曲下方时，视同显式插队，确保随机模式下也紧接着播
      let upNextCount = s.upNextCount;
      if (to === qIndex + 1 && from !== qIndex) {
        upNextCount = Math.max(1, upNextCount);
      }
      return { queue: q, qIndex, upNextCount, history, shuffleOrder };
    });
  },

  async saveQueueAsPlaylist(name) {
    const clean = name.trim();
    const st = get();
    if (!clean || !st.queue.length) return;
    const pid = await st.createPlaylist(clean);
    if (pid < 0) return;
    const localIds: number[] = [];
    const onlineRows: Parameters<Store["addOnlineTracksToPlaylist"]>[1] = [];
    for (const item of st.queue) {
      if (item.kind === "track") {
        localIds.push(item.id);
      } else if (item.kind === "netease") {
        const t = st.neteaseCache[item.id];
        if (t) {
          onlineRows.push({
            kind: "netease",
            id: t.id,
            name: t.name,
            artist: t.ar.map((a) => a.name).join(" / "),
            album: t.al?.name ?? "",
            cover: t.al?.picUrl ?? "",
            durationMs: t.dt,
            vip: t.fee === 1,
          });
        }
      } else if (item.kind === "qq") {
        const t = st.qqCache[item.id];
        if (t) {
          onlineRows.push({
            kind: "qq",
            id: t.id,
            name: t.name,
            artist: t.singer,
            album: t.album,
            cover: t.albumMid
              ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${t.albumMid}.jpg`
              : "",
            durationMs: t.durationMs,
            mediaMid: t.mediaMid,
            vip: t.vip,
          });
        }
      } else if (item.kind === "kugou") {
        const t = st.kugouCache[item.id];
        if (t) {
          onlineRows.push({
            kind: "kugou",
            id: t.id,
            name: t.name,
            artist: t.singer,
            album: t.album,
            cover: t.cover,
            durationMs: t.durationMs,
            mediaMid: t.albumAudioId ? String(t.albumAudioId) : "",
            vip: t.vip,
          });
        }
      } else if (item.kind === "bilibili") {
        const t = st.biliCache[item.id];
        if (t) {
          onlineRows.push({
            kind: "bilibili",
            id: t.rid,
            name: t.title,
            artist: t.artist,
            album: t.album,
            cover: t.cover,
            durationMs: t.durationMs,
          });
        }
      } else if (item.kind === "navidrome") {
        const t = st.ndCache[item.id];
        if (t) {
          onlineRows.push({
            kind: "navidrome",
            id: item.id,
            name: t.title,
            artist: t.artist,
            album: t.album,
            cover: t.cover,
            durationMs: t.durationMs,
          });
        }
      }
    }
    if (localIds.length) await st.addTracksToPlaylist(pid, localIds);
    if (onlineRows.length) await st.addOnlineTracksToPlaylist(pid, onlineRows);
  },

  clearQueue() {
    const { current } = get();
    const keep = current ? [get().queue[get().qIndex]] : [];
    const filtered = keep.filter(Boolean);
    set((s) => ({
      queue: filtered,
      qIndex: 0,
      upNextCount: 0,
      shuffleOrder: s.shuffle && filtered.length ? [0] : [],
      history: [],
      queueExtender: null,
    }));
    get().toast(tr("已清空播放队列（保留正在播放的曲目）", "Queue cleared (kept current track)"), "info");
  },

  /** 睡眠“播完列表”已播计数（ended 事件每次消费时 +1；uiSlice 调用） */
  bumpSleepQueueCount() {
    sleepQueueCount += 1;
  },
  /** 睡眠“播完列表”是否已到目标 */
  sleepQueueReached(): boolean {
    return sleepQueueTarget > 0 && sleepQueueCount >= sleepQueueTarget;
  },

  clearQueueFromCurrent() {
    const { queue, qIndex } = get();
    if (qIndex >= queue.length - 1) {
      get().toast(tr("当前曲目之后没有待播放项", "No upcoming tracks after current"), "info");
      return;
    }
    const removed = queue.length - 1 - qIndex;
    const nextQueue = queue.slice(0, qIndex + 1);
    set((s) => ({
      queue: nextQueue,
      upNextCount: 0,
      shuffleOrder: s.shuffle ? buildShuffleOrder(nextQueue.length, qIndex) : [],
    }));
    get().toast(
      tr(`已清除当前之后的 ${removed} 首队列项`, `Cleared ${removed} upcoming track(s)`),
      "info"
    );
  },

  dedupeQueue() {
    const { queue, qIndex } = get();
    const cur = queue[qIndex];
    const seen = new Set<string>();
    const firstIdxOf = new Map<string, number>();
    const next: typeof queue = [];
    const idxMap: number[] = [];
    queue.forEach((q) => {
      const key = `${q.kind}:${q.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        firstIdxOf.set(key, next.length);
        idxMap.push(next.length);
        next.push(q);
      } else {
        idxMap.push(-1);
      }
    });
    if (next.length === queue.length) {
      get().toast(tr("队列中没有重复项", "No duplicates in queue"), "info");
      return;
    }
    const removed = queue.length - next.length;
    const newQIndex = cur
      ? idxMap[qIndex] >= 0
        ? idxMap[qIndex]
        : (firstIdxOf.get(`${cur.kind}:${cur.id}`) ?? 0)
      : 0;
    set((s) => ({
      queue: next,
      qIndex: newQIndex,
      upNextCount: 0,
      shuffleOrder: s.shuffle ? buildShuffleOrder(next.length, newQIndex) : [],
    }));
    get().toast(tr(`已去重：移除 ${removed} 首重复项`, `Deduplicated: removed ${removed} item(s)`), "success");
  },

  jumpTo(i) {
    clearColdRestoredSession();
    vipFailStreak = 0;
    set((s) => ({
      qIndex: i,
      upNextCount: 0,
      history: [...s.history.slice(-50), s.qIndex],
    }));
    get().playQueueIndex(i);
  },
  setEq(gains, enabled, preamp, antiClip) {
    const nextPreamp = preamp ?? get().eqPreamp;
    const nextAntiClip = antiClip ?? get().eqAntiClip;
    set({
      eqGains: [...gains],
      eqEnabled: enabled,
      eqPreamp: nextPreamp,
      eqAntiClip: nextAntiClip,
    });
    // 拖动滑块每个中间值都会调到这里：防抖 150ms 只发最后一帧，
    // 避免一次拖动发几十次 set_eq IPC（后端每帧都要重算滤波器）
    if (eqTimer) clearTimeout(eqTimer);
    eqTimer = setTimeout(() => {
      eqTimer = null;
      api.setEq(gains, enabled, nextPreamp, nextAntiClip).catch(() => {});
    }, 150);
  },

  setReplayGain(enabled) {
    const prev = get().replayGain;
    set({ replayGain: enabled });
    api.setAudioDsp({ replayGain: enabled }).catch((e) => {
      set({ replayGain: prev });
      get().toast(String(e), "error");
    });
  },

  setPitchPreserve(enabled) {
    const prev = get().pitchPreserve;
    set({ pitchPreserve: enabled });
    api.setAudioDsp({ pitchPreserve: enabled }).catch((e) => {
      set({ pitchPreserve: prev });
      get().toast(String(e), "error");
    });
  },
  // ---------- 歌词 ----------

  async loadLyricsByKey(key) {
    // 同 key 且已在加载/已加载：跳过（防止 pos 事件高频触发重复请求）；
    // 用单调代际号消除 A→B→A 切歌时的 ABA 竞态
    if (get().lyricsFor === key) return;
    const myGen = ++lyricsRequestGen;
    set({ lyricsLoading: true, lyricsFor: key, lyrics: null });
    const [kind, ...rest] = key.split("-");
    const id = rest.join("-");
    try {
      const payload =
        kind === "net"
          ? await api.neteaseLyric(Number(id))
          : kind === "qq"
            ? await api.qqLyric(id)
            : kind === "kug"
              ? await api.kugouLyric(id)
              : kind === "nd"
                ? await api.navidromeLyric(id)
                : kind === "bili"
                  ? await api.biliLyric(id)
                  : await api.getLyrics(Number(id));
      if (myGen === lyricsRequestGen && get().lyricsFor === key) {
        set({ lyrics: payload, lyricsLoading: false });
        pushDesktopLyrics(get());
      }
    } catch {
      // lyricsFor 一并清空：留着 key 会把后续所有重试拦在
      // "if (get().lyricsFor === key) return" 上——一次网络抖动，
      // 这首歌的歌词直到切歌都出不来
      if (myGen === lyricsRequestGen && get().lyricsFor === key)
        set({ lyricsLoading: false, lyrics: null, lyricsFor: null });
    }
  },

  async loadLyrics(trackId) {
    get().loadLyricsByKey(`track-${trackId}`);
  },

  applyMediaControl(action, value) {
    const s = get();
    switch (action) {
      case "play":
        if (!s.playing) {
          if (coldRestoredSession || (s.queueFinished && s.queue.length)) {
            s.togglePlay();
          } else {
            api.resume().catch(() => {});
          }
        }
        break;
      case "pause":
        if (s.playing) api.pause().catch(() => {});
        break;
      case "toggle":
        s.togglePlay();
        break;
      case "next":
        s.next(false);
        break;
      case "prev":
        s.prev();
        break;
      case "stop":
        api.stop().catch(() => {});
        break;
      case "seek_fwd":
        s.seekForward(value ?? 5000);
        break;
      case "seek_back":
        s.seekBackward(value ?? 5000);
        break;
      case "set_pos":
        if (value != null) s.seek(value);
        break;
      case "show":
        break;
      case "volume_sync":
        if (value != null && Number.isFinite(value)) {
          set({ volume: Math.max(0, Math.min(1, value)) });
        }
        break;
      case "like_current": {
        const cur = s.current;
        if (!cur) break;
        if (cur.kind === "track" && cur.id != null) {
          s.toggleLike(cur.id);
        } else if (cur.kind === "netease" && cur.nid != null) {
          void s.toggleLikeOnline({
            kind: "netease",
            id: cur.nid,
            name: cur.title,
            artist: cur.artist,
            album: cur.album,
            cover: cur.cover,
            durationMs: cur.durationMs,
          });
        } else if (cur.kind === "qq" && cur.qid != null) {
          void s.toggleLikeOnline({
            kind: "qq",
            id: cur.qid,
            name: cur.title,
            artist: cur.artist,
            album: cur.album,
            cover: cur.cover,
            durationMs: cur.durationMs,
          });
        } else if (cur.kind === "kugou" && cur.kgid != null) {
          void s.toggleLikeOnline({
            kind: "kugou",
            id: cur.kgid,
            name: cur.title,
            artist: cur.artist,
            album: cur.album,
            cover: cur.cover,
            durationMs: cur.durationMs,
          });
        } else if ((cur.kind === "bilibili" || cur.kind === "navidrome") && cur.qid != null) {
          void s.toggleLikeOnline({
            kind: cur.kind,
            id: cur.qid,
            name: cur.title,
            artist: cur.artist,
            album: cur.album,
            cover: cur.cover,
            durationMs: cur.durationMs,
          });
        }
        break;
      }
      case "dlyrics_toggle":
        if (!s.desktopLyricsOn) {
          s.openDesktopLyrics();
        } else if (s.desktopLyricsLock) {
          s.unlockDesktopLyrics();
        } else {
          s.closeDesktopLyrics();
        }
        break;
    }
  },
});
