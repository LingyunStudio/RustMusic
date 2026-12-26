//! 后端播放态同步（applyPlayState / pullPlayState）与下一曲引擎预载订阅（setupEnginePreload）。
import type { StoreApi } from "zustand";
import { api, type PreloadTrack, type ListenerUnbind } from "../../api";
import type { PlayState, QueueItem, RepeatMode } from "../../types";
import type { Store } from "../contract";
import { advanceQueue, peekNextIdx, consumePendingColdSeekMs, isColdRestoredSession, maybeExtendQueue, resetVipFailStreak } from "../playSession";
import { pushDesktopLyrics } from "../util";

export type SetFn = (partial: Partial<Store> | ((s: Store) => Partial<Store>)) => void;
export type GetFn = () => Store;

/** 根据当前播放曲目派生统一歌词缓存键 */
export function lyricKeyOf(p: {
  kind: string;
  id?: number | null;
  nid?: number | null;
  qid?: string | null;
  kgid?: string | null;
}): string | null {
  if (p.kind === "track" && p.id != null) return `track-${p.id}`;
  if (p.kind === "netease" && p.nid != null) return `net-${p.nid}`;
  if (p.kind === "qq" && p.qid != null) return `qq-${p.qid}`;
  if (p.kind === "kugou" && p.kgid != null) return `kug-${p.kgid}`;
  if (p.kind === "bilibili" && p.qid != null) return `bili-${p.qid}`;
  if (p.kind === "navidrome" && p.qid != null) return `nd-${p.qid}`;
  return null;
}

/** 应用后端播放状态：player://state 事件与挂起恢复后的主动拉取共用。
 *  posOverride：拉取快照自带进度时直接采用（事件路径由 isFreshStart 决定是否归零）。 */
export function applyPlayState(
  set: SetFn,
  get: GetFn,
  p: PlayState,
  posOverride?: number,
): void {
  const prev = get();
  if (p.seq != null && p.seq < prev.playSeq) return;
  if (!p.playing && !prev.current && p.seq === prev.playSeq) return;
  const liked =
    p.kind === "track" && p.id != null
      ? prev.tracks.find((t) => t.id === p.id)?.liked ?? false
      : false;
  const isFreshStart =
    p.seq != null ? p.seq > prev.playSeq : p.playing && !prev.playing;
  const resumeItem = prev.queue[prev.qIndex];
  const resumeId = p.kind === "track" ? p.id : p.kind === "netease" ? p.nid
    : p.kind === "kugou" ? p.kgid : p.qid;
  const resumeMatches = resumeItem?.kind === p.kind &&
    (p.kind === "url" || String(resumeItem.id) === String(resumeId));
  const cur = prev.current;
  const sameTrack =
    cur != null &&
    cur.kind === p.kind &&
    cur.id === (p.id ?? null) &&
    cur.path === p.path &&
    cur.title === p.title &&
    cur.artist === p.artist &&
    cur.album === p.album &&
    cur.cover === p.cover &&
    cur.durationMs === p.durationMs &&
    cur.nid === (p.nid ?? null) &&
    cur.qid === (p.qid ?? null) &&
    cur.kgid === (p.kgid ?? null) &&
    cur.quality === (p.quality ?? null) &&
    cur.liked === liked;

  set((s) => {
    const patch: Partial<Store> = {
      ...(p.seq != null ? { playSeq: p.seq } : {}),
      ...(sameTrack
        ? {}
        : {
            current: {
              id: p.id ?? null,
              kind: p.kind,
              path: p.path,
              title: p.title,
              artist: p.artist,
              album: p.album,
              cover: p.cover,
              durationMs: p.durationMs,
              nid: p.nid ?? null,
              qid: p.qid ?? null,
              kgid: p.kgid ?? null,
              quality: p.quality ?? null,
              liked,
            },
          }),
      playing: p.playing,
      dur: p.durationMs,
      pos: posOverride != null ? posOverride : isFreshStart ? 0 : s.pos,
    };

    if (isFreshStart) {
      patch.queueFinished = false;
      patch.failStreak = 0;
      patch.failToastId = null;
      if (p.kind !== "url" && s.queue[s.qIndex]?.kind !== "url") patch.playingSourceId = null;
      const id = resumeId;
      const matches = (q?: QueueItem) => id != null && q?.kind === p.kind && String(q.id) === String(id);
      if (p.preloadIndex != null) {
        const next = matches(s.queue[p.preloadIndex]) ? p.preloadIndex : peekNextIdx(s, true);
        if (next != null && matches(s.queue[next])) Object.assign(patch, advanceQueue(s, next));
      } else if (id != null && !matches(s.queue[s.qIndex])) {
        const index = s.queue.findIndex(matches);
        if (index >= 0) patch.qIndex = index;
      }
      const item = s.queue[patch.qIndex ?? s.qIndex];
      if (item && (matches(item) || item.kind === "url")) {
        patch.playingSourceId = item.kind === "url" ? item.id : null;
        const key = `${item.kind}:${item.id}`;
        if (s.unavailable[key] != null) {
          const { [key]: _removed, ...rest } = s.unavailable;
          patch.unavailable = rest;
        }
      }
    }
    if (isFreshStart && p.id != null && p.kind === "track") {
      const idx = s.tracks.findIndex((t) => t.id === p.id);
      if (idx >= 0) {
        const now = Math.floor(Date.now() / 1000);
        const nextTracks = s.tracks.slice();
        const t = nextTracks[idx];
        nextTracks[idx] = { ...t, lastPlayed: now, playCount: t.playCount + 1 };
        patch.tracks = nextTracks;
      }
    }
    return patch;
  });

  const key = lyricKeyOf(p);
  if (key) get().loadLyricsByKey(key);
  else if (get().lyricsFor || get().lyrics) set({ lyrics: null, lyricsFor: null, lyricsLoading: false });
  if (isFreshStart) {
    resetVipFailStreak();
    if (resumeMatches && p.playing && !isColdRestoredSession()) {
      const resume = consumePendingColdSeekMs();
      if (resume != null && p.preloadIndex == null) get().seek(resume);
    }
    if (p.preloadIndex != null) maybeExtendQueue(set, get);
  }
  if (isFreshStart && p.kind !== "track") get().refreshRecentOnline();
  pushDesktopLyrics(get());
}

/** 主动拉取后端播放状态快照（挂起恢复 / 引擎静默看门狗共用） */
export function pullPlayState(set: SetFn, get: GetFn): Promise<void> {
  const { playSeq, playing } = get();
  return api
    .getPlayState()
    .then((p) => {
      // 查询期间若已经收到更近的播放或暂停事件，优先保留事件状态。
      const now = get();
      if ((now.playSeq !== playSeq || now.playing !== playing) && (p?.seq ?? 0) <= now.playSeq) return;
      if (p) applyPlayState(set, get, p, p.pos);
      else set({ playing: false });
    })
    .catch(() => {});
}

/** 沿用播放器的选曲规则。只遍历已知洗牌顺序，不提前生成下一轮随机数。 */
export function upcomingIndices(st: Store): number[] {
  if (!st.current || st.queueFinished || st.sleepStopAfterTrack || st.sleepStopAfterQueue) return [];
  const result: number[] = [];
  let cursor = st;
  while (result.length < 5) {
    const next = peekNextIdx(cursor, true);
    if (next == null || !st.queue[next] || result.includes(next)) break;
    if (result.length && next === st.qIndex) break;
    result.push(next);
    if (next === cursor.qIndex || (st.shuffle && !cursor.upNextCount && st.shuffleOrder[0] === next)) break;
    const upNextCount = next > cursor.qIndex ? Math.max(0, cursor.upNextCount - (next - cursor.qIndex)) : 0;
    cursor = { ...cursor, qIndex: next, upNextCount };
  }
  return result;
}

function preloadTrack(st: Store, nextEntry: QueueItem): PreloadTrack | null {
  if (nextEntry?.kind === "track") {
    return { kind: "track", id: nextEntry.id as number };
  } else if (nextEntry?.kind === "netease") {
    const t = st.neteaseCache[nextEntry.id as number];
    if (t) {
      return {
        kind: "netease",
        onlineId: String(t.id),
        title: t.name,
        artist: t.ar.map((a) => a.name).join(" / "),
        album: t.al?.name ?? "",
        cover: t.al?.picUrl ?? "",
        durationMs: t.dt,
      };
    }
  } else if (nextEntry?.kind === "qq") {
    const t = st.qqCache[nextEntry.id as string];
    if (t) {
      return {
        kind: "qq",
        onlineId: t.id, mediaMid: t.mediaMid, vip: t.vip,
        title: t.name,
        artist: t.singer,
        album: t.album,
        cover: t.albumMid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${t.albumMid}.jpg`
          : "",
        durationMs: t.durationMs,
      };
    }
  } else if (nextEntry?.kind === "kugou") {
    const t = st.kugouCache[nextEntry.id as string];
    if (t) {
      return {
        kind: "kugou",
        onlineId: t.id, vip: t.vip, albumAudioId: t.albumAudioId, albumId: t.albumId,
        hqHash: t.hqHash, sqHash: t.sqHash, superHash: t.superHash,
        title: t.name,
        artist: t.singer,
        album: t.album,
        cover: t.cover,
        durationMs: t.durationMs,
      };
    }
  } else if (nextEntry?.kind === "bilibili") {
    const t = st.biliCache[nextEntry.id as string];
    if (t) {
      return {
        kind: "bilibili",
        onlineId: t.rid,
        title: t.title,
        artist: t.artist,
        album: t.album,
        cover: t.cover,
        durationMs: t.durationMs,
      };
    }
  } else if (nextEntry?.kind === "navidrome") {
    const t = st.ndCache[nextEntry.id as string];
    if (t) {
      return {
        kind: "navidrome",
        onlineId: nextEntry.id as string,
        title: t.title,
        artist: t.artist,
        album: t.album,
        cover: t.cover,
        durationMs: t.durationMs,
      };
    }
  }
  return null;
}

/** 引擎预载下一曲：队列/模式/定时停止变化即重算并下发给后端引擎 */
export function setupEnginePreload(get: GetFn, store: StoreApi<Store>): ListenerUnbind {
  let lastPreloadKey = "";
  let prevPreloadDeps: {
    queue: QueueItem[];
    qIndex: number;
    upNextCount: number;
    shuffleOrder: number[];
    repeat: RepeatMode;
    shuffle: boolean;
    unavailable: Record<string, string>;
    sleepStopAfterTrack: boolean;
    sleepStopAfterQueue: boolean;
    currentId: string | null;
    queueFinished: boolean;
    playSeq: number;
  } | null = null;

  const planPreload = () => {
    const st = get();
    const current = st.current;
    const id = current?.id ?? current?.nid ?? current?.qid ?? current?.kgid;
    const currentId = current ? `${current.kind}:${id}` : null;
    // 手动切歌时队列游标会先于引擎推进，等开播确认后再淘汰刚要使用的片段。
    const selected = st.queue[st.qIndex];
    if (selected && current && id != null && !st.queueFinished && !st.sleepStopAfterTrack &&
        !st.sleepStopAfterQueue && currentId !== `${selected.kind}:${selected.id}`) return;
    if (
      prevPreloadDeps &&
      prevPreloadDeps.queue === st.queue &&
      prevPreloadDeps.qIndex === st.qIndex &&
      prevPreloadDeps.upNextCount === st.upNextCount &&
      prevPreloadDeps.shuffleOrder === st.shuffleOrder &&
      prevPreloadDeps.repeat === st.repeat &&
      prevPreloadDeps.shuffle === st.shuffle &&
      prevPreloadDeps.unavailable === st.unavailable &&
      prevPreloadDeps.sleepStopAfterTrack === st.sleepStopAfterTrack &&
      prevPreloadDeps.sleepStopAfterQueue === st.sleepStopAfterQueue &&
      prevPreloadDeps.currentId === currentId &&
      prevPreloadDeps.queueFinished === st.queueFinished &&
      prevPreloadDeps.playSeq === st.playSeq
    ) {
      return;
    }
    prevPreloadDeps = {
      queue: st.queue,
      qIndex: st.qIndex,
      upNextCount: st.upNextCount,
      shuffleOrder: st.shuffleOrder,
      repeat: st.repeat,
      shuffle: st.shuffle,
      unavailable: st.unavailable,
      sleepStopAfterTrack: st.sleepStopAfterTrack,
      sleepStopAfterQueue: st.sleepStopAfterQueue,
      currentId,
      queueFinished: st.queueFinished,
      playSeq: st.playSeq,
    };

    const indices = upcomingIndices(st);
    const items = indices.map(i => preloadTrack(st, st.queue[i]));
    // 未知来源占据自己的播放位置，不能把后一首提前当作自动续播目标。
    const item = items[0] ? indices[0] : null;
    const batch = items.filter((t): t is PreloadTrack => t != null);
    const key = JSON.stringify([st.playSeq, item, batch]);
    if (key === lastPreloadKey) return;
    lastPreloadKey = key;
    void api.enginePreloadNext(batch, st.playSeq, item).catch(() => {
      if (key === lastPreloadKey) lastPreloadKey = "";
    });
  };

  planPreload();
  return store.subscribe(planPreload);
}
