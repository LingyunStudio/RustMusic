//! 冷启动播放会话恢复与队列/进度防抖落盘订阅。
import type { StoreApi } from "zustand";
import type { ListenerUnbind } from "../../api";
import type { QueueItem, RepeatMode, SourceItem, TrackMeta } from "../../types";
import type { Store } from "../contract";
import {
  buildShuffleOrder,
  markColdRestoredSession,
  persistPlaySession,
  readPlaySession,
} from "../playSession";
import { lyricKeyOf, type GetFn, type SetFn } from "./playStateSync";

function localTrackQuality(lt: TrackMeta): string | null {
  if (lt.bitDepth >= 16 && lt.sampleRate >= 44100) {
    const bits = Math.max(16, lt.bitDepth);
    const khz =
      lt.sampleRate % 1000 === 0
        ? String(lt.sampleRate / 1000)
        : (lt.sampleRate / 1000).toFixed(1);
    return `${khz}kHz/${bits}bit`;
  }
  const rawBr =
    lt.bitrate > 0
      ? lt.bitrate
      : lt.size > 0 && lt.duration > 0.5
        ? Math.round((lt.size * 8) / (lt.duration * 1000))
        : 0;
  const kbps = rawBr >= 10000 ? Math.round(rawBr / 1000) : rawBr;
  return kbps > 0 ? `${kbps}kbps` : null;
}

/** 从 localStorage 恢复上次退出的循环/随机模式、播放队列、曲目及进度（暂停态就绪） */
export function restoreColdPlaySession(
  set: SetFn,
  get: GetFn,
  tracks: TrackMeta[],
  sources: SourceItem[],
): void {
  try {
    const saved = readPlaySession();
    if (!saved || saved.v !== 1) return;

    const savedRepeat: RepeatMode =
      saved.repeat === "all" || saved.repeat === "one" ? saved.repeat : "off";
    const savedShuffle = Boolean(saved.shuffle);
    const trackIdSet = new Set(tracks.map((t) => t.id));
    const sourceIdSet = new Set(sources.map((x) => x.id));
    const rawQueue: QueueItem[] = Array.isArray(saved.queue) ? saved.queue : [];
    const origQIdx =
      typeof saved.qIndex === "number" && Number.isFinite(saved.qIndex)
        ? Math.max(0, Math.floor(saved.qIndex))
        : 0;
    const filteredQueue: QueueItem[] = [];
    const remap = new Map<number, number>();
    let adjustedQIdx = 0;
    rawQueue.forEach((q, idx) => {
      if (!q || typeof q.kind !== "string") return;
      if (q.kind === "track" && !trackIdSet.has(q.id as number)) return;
      if (q.kind === "url" && !sourceIdSet.has(q.id as number)) return;
      if (idx < origQIdx) adjustedQIdx++;
      remap.set(idx, filteredQueue.length);
      filteredQueue.push(q);
    });
    const clampedIdx =
      filteredQueue.length > 0
        ? Math.max(0, Math.min(adjustedQIdx, filteredQueue.length - 1))
        : 0;
    const order = Array.isArray(saved.shuffleOrder)
      ? saved.shuffleOrder.map((i: number) => remap.get(i)).filter((i: number | undefined) => i != null)
      : [];
    const validOrder = order.length === filteredQueue.length && new Set(order).size === order.length;
    const caches = saved.caches ?? {};
    const originalSurvived = rawQueue[origQIdx] === filteredQueue[clampedIdx];
    const head = filteredQueue[clampedIdx];
    let restoredCurrent = saved.current ?? null;
    if (restoredCurrent && head && originalSurvived) {
      const headMatches =
        (head.kind === "track" &&
          restoredCurrent.kind === "track" &&
          restoredCurrent.id === head.id) ||
        (head.kind === "netease" &&
          restoredCurrent.kind === "netease" &&
          restoredCurrent.nid === head.id) ||
        (head.kind === "qq" &&
          restoredCurrent.kind === "qq" &&
          restoredCurrent.qid === head.id) ||
        (head.kind === "kugou" &&
          restoredCurrent.kind === "kugou" &&
          restoredCurrent.kgid === head.id) ||
        ((head.kind === "bilibili" || head.kind === "navidrome") &&
          restoredCurrent.kind === head.kind &&
          String(restoredCurrent.qid ?? "") === String(head.id)) ||
        (head.kind === "url" && restoredCurrent.kind === "url");
      if (!headMatches) restoredCurrent = null;
    } else {
      restoredCurrent = null;
    }
    const keepProgress = !!restoredCurrent;
    const restoredPos = keepProgress ? Math.max(0, Number(saved.pos) || 0) : 0;
    if (!restoredCurrent && head?.kind === "track") {
      const lt = tracks.find((t) => t.id === head.id);
      if (lt) {
        restoredCurrent = {
          id: lt.id,
          kind: "track",
          path: lt.path,
          title: lt.title,
          artist: lt.artist,
          album: lt.album,
          cover: lt.cover,
          durationMs: Math.round(lt.duration * 1000),
          liked: lt.liked,
          quality: localTrackQuality(lt),
        };
      }
    } else if (restoredCurrent?.kind === "track" && restoredCurrent.id != null) {
      const lt = tracks.find((t) => t.id === restoredCurrent.id);
      if (lt) {
        restoredCurrent = {
          ...restoredCurrent,
          liked: lt.liked,
          cover: lt.cover,
          quality: localTrackQuality(lt),
        };
      }
    }
    const restoredDur = Math.max(0, (keepProgress ? Number(saved.dur) : 0) || restoredCurrent?.durationMs || 0);

    set((s) => ({
      repeat: savedRepeat,
      shuffle: savedShuffle,
      neteaseCache: { ...caches.netease, ...s.neteaseCache },
      qqCache: { ...caches.qq, ...s.qqCache },
      kugouCache: { ...caches.kugou, ...s.kugouCache },
      biliCache: { ...caches.bili, ...s.biliCache },
      ndCache: { ...caches.nd, ...s.ndCache },
      queue: filteredQueue,
      qIndex: clampedIdx,
      upNextCount: Math.min(
        Math.max(0, keepProgress ? Number(saved.upNextCount) || 0 : 0),
        Math.max(0, filteredQueue.length - 1 - clampedIdx),
      ),
      shuffleOrder:
        savedShuffle && filteredQueue.length > 0
          ? validOrder ? order : buildShuffleOrder(filteredQueue.length, clampedIdx)
          : [],
      ...(restoredCurrent
        ? {
            current: restoredCurrent,
            pos: Math.min(restoredPos, restoredDur || restoredPos),
            dur: restoredDur,
            playing: false,
          }
        : {}),
    }));

    if (restoredCurrent && filteredQueue.length > 0) {
      markColdRestoredSession(restoredPos);
      const key = lyricKeyOf(restoredCurrent);
      if (key) void get().loadLyricsByKey(key, restoredCurrent.kind === "track");
    }
  } catch {
    // 损坏的旧会话快照静默跳过
  }
}

/** 订阅队列外部变更（同步 shuffleOrder 与 upNextCount）以及会话状态自动防抖落盘 */
export function setupSessionPersistence(
  set: SetFn,
  get: GetFn,
  store: StoreApi<Store>,
): ListenerUnbind[] {
  let prevSubState = get();
  let sessionDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPosPersistAt = Date.now();
  let reconcilingQueue = false;

  const unsubStore = store.subscribe((st) => {
    const prev = prevSubState;
    prevSubState = st;
    if (!reconcilingQueue && st.queue !== prev.queue) {
      const isAppend =
        prev.queue.length > 0 &&
        st.queue.length > prev.queue.length &&
        st.queue[0] === prev.queue[0] &&
        st.qIndex === prev.qIndex;
      const patch: Partial<Store> = {};
      const available = Math.max(0, st.queue.length - st.qIndex - 1);
      if (st.upNextCount > available) patch.upNextCount = available;
      if (
        st.shuffle &&
        (st.shuffleOrder === prev.shuffleOrder || st.shuffleOrder.length !== st.queue.length)
      ) {
        if (isAppend && prev.shuffleOrder.length === prev.queue.length) {
          const added: number[] = [];
          for (let k = prev.queue.length; k < st.queue.length; k++) added.push(k);
          for (let i = added.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const t = added[i];
            added[i] = added[j];
            added[j] = t;
          }
          patch.shuffleOrder = [...prev.shuffleOrder, ...added];
        } else {
          patch.shuffleOrder = buildShuffleOrder(st.queue.length, st.qIndex);
        }
      }
      if (Object.keys(patch).length > 0) {
        reconcilingQueue = true;
        try {
          set(patch);
        } finally {
          reconcilingQueue = false;
        }
      }
    }

    const metaChanged =
      st.queue !== prev.queue ||
      st.qIndex !== prev.qIndex ||
      st.upNextCount !== prev.upNextCount ||
      st.repeat !== prev.repeat ||
      st.shuffle !== prev.shuffle ||
      st.current !== prev.current ||
      (prev.playing && !st.playing);
    if (metaChanged) {
      if (sessionDebounceTimer) clearTimeout(sessionDebounceTimer);
      sessionDebounceTimer = setTimeout(() => {
        sessionDebounceTimer = null;
        persistPlaySession(get());
        lastPosPersistAt = Date.now();
      }, 600);
    } else if (!sessionDebounceTimer && st.pos !== prev.pos && Date.now() - lastPosPersistAt >= 8000) {
      lastPosPersistAt = Date.now();
      persistPlaySession(st);
    }
  });

  const onBeforeUnload = () => {
    if (sessionDebounceTimer) {
      clearTimeout(sessionDebounceTimer);
      sessionDebounceTimer = null;
    }
    persistPlaySession(get());
  };
  window.addEventListener("beforeunload", onBeforeUnload);

  return [
    unsubStore,
    () => {
      if (sessionDebounceTimer) {
        clearTimeout(sessionDebounceTimer);
        sessionDebounceTimer = null;
      }
      window.removeEventListener("beforeunload", onBeforeUnload);
    },
  ];
}
