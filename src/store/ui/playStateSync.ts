//! 后端播放态同步（applyPlayState / pullPlayState）与下一曲引擎预载订阅（setupEnginePreload）。
import type { StoreApi } from "zustand";
import { api, type ListenerUnbind } from "../../api";
import type { PlayState, QueueItem, RepeatMode } from "../../types";
import type { Store } from "../contract";
import { peekNextIdx } from "../playSession";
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
  const liked =
    p.kind === "track" && p.id != null
      ? prev.tracks.find((t) => t.id === p.id)?.liked ?? false
      : false;
  const isFreshStart =
    p.seq != null ? p.seq > prev.playSeq : p.playing && !prev.playing;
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

    if (isFreshStart && p.id != null && p.kind === "track") {
      const curItem = s.queue[s.qIndex];
      if (!(curItem?.kind === "track" && curItem.id === p.id)) {
        const qi = s.queue.findIndex((q) => q.kind === "track" && q.id === p.id);
        if (qi >= 0 && qi !== s.qIndex) {
          patch.qIndex = qi;
          if (s.upNextCount > 0 && qi > s.qIndex && qi <= s.qIndex + s.upNextCount) {
            patch.upNextCount = Math.max(0, s.upNextCount - (qi - s.qIndex));
          }
        }
      }
      const idx = s.tracks.findIndex((t) => t.id === p.id);
      if (idx >= 0) {
        const now = Math.floor(Date.now() / 1000);
        const nextTracks = s.tracks.slice();
        const t = nextTracks[idx];
        nextTracks[idx] = { ...t, lastPlayed: now, playCount: t.playCount + 1 };
        patch.tracks = nextTracks;
      }
    } else if (isFreshStart && p.kind !== "track") {
      const oid =
        p.kind === "netease" && p.nid != null
          ? p.nid
          : p.kind === "kugou"
            ? p.kgid
            : p.qid;
      if (oid != null) {
        const curItem = s.queue[s.qIndex];
        if (!(curItem?.kind === p.kind && String(curItem.id) === String(oid))) {
          const qi = s.queue.findIndex(
            (q) => q.kind === p.kind && String(q.id) === String(oid),
          );
          if (qi >= 0 && qi !== s.qIndex) {
            patch.qIndex = qi;
            if (s.upNextCount > 0 && qi > s.qIndex && qi <= s.qIndex + s.upNextCount) {
              patch.upNextCount = Math.max(0, s.upNextCount - (qi - s.qIndex));
            }
          }
        }
      }
    }
    return patch;
  });

  const key = lyricKeyOf(p);
  if (key) get().loadLyricsByKey(key);
  if (isFreshStart && p.kind !== "track") get().refreshRecentOnline();
  pushDesktopLyrics(get());
}

/** 主动拉取后端播放状态快照（挂起恢复 / 引擎静默看门狗共用） */
export function pullPlayState(set: SetFn, get: GetFn): Promise<void> {
  return api
    .getPlayState()
    .then((p) => {
      if (p) applyPlayState(set, get, p, p.pos);
      else set({ playing: false });
    })
    .catch(() => {});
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
    currentId: string | number | null;
    playSeq: number;
  } | null = null;

  const planPreload = () => {
    const st = get();
    const currentId = st.current ? `${st.current.kind}:${st.current.id}` : null;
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
      prevPreloadDeps.playSeq === st.playSeq
    ) {
      return;
    }
    const seqChanged = prevPreloadDeps != null && prevPreloadDeps.playSeq !== st.playSeq;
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
      playSeq: st.playSeq,
    };

    const item =
      !st.sleepStopAfterTrack && !st.sleepStopAfterQueue
        ? peekNextIdx(st, true, false)
        : null;
    const nextEntry = item != null ? st.queue[item] : null;
    let payload: Parameters<typeof api.enginePreloadNext>[0] = null;
    if (nextEntry?.kind === "track") {
      payload = { kind: "track", id: nextEntry.id as number };
    } else if (nextEntry?.kind === "netease") {
      const t = st.neteaseCache[nextEntry.id as number];
      if (t) {
        payload = {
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
        payload = {
          kind: "qq",
          onlineId: t.id,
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
        payload = {
          kind: "kugou",
          onlineId: t.id,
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
        payload = {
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
        payload = {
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
    const key = payload ? `${payload.kind}:${payload.id ?? payload.onlineId ?? ""}` : "";
    if (key === lastPreloadKey && !(seqChanged && st.repeat === "one" && payload != null)) return;
    lastPreloadKey = key;
    void api.enginePreloadNext(payload).catch(() => {});
  };

  planPreload();
  return store.subscribe(planPreload);
}
