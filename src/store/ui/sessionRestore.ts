//! 冷启动播放会话恢复与队列/进度防抖落盘订阅。
import type { StoreApi } from "zustand";
import type { ListenerUnbind } from "../../api";
import type { QueueItem, RepeatMode, SourceItem, TrackMeta } from "../../types";
import type { Store } from "../contract";
import {
  buildShuffleOrder,
  markColdRestoredSession,
  persistPlaySession,
  PLAY_SESSION_STORAGE_KEY,
} from "../playSession";
import { lyricKeyOf, type GetFn, type SetFn } from "./playStateSync";

/** 从 localStorage 恢复上次退出的循环/随机模式、播放队列、曲目及进度（暂停态就绪） */
export function restoreColdPlaySession(
  set: SetFn,
  get: GetFn,
  tracks: TrackMeta[],
  sources: SourceItem[],
): void {
  try {
    const rawSession = localStorage.getItem(PLAY_SESSION_STORAGE_KEY);
    if (!rawSession) return;
    const saved = JSON.parse(rawSession);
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
    let adjustedQIdx = 0;
    rawQueue.forEach((q, idx) => {
      if (!q || typeof q.kind !== "string") return;
      if (q.kind === "track" && !trackIdSet.has(q.id as number)) {
        if (idx < origQIdx) adjustedQIdx--;
        return;
      }
      if (q.kind === "url" && !sourceIdSet.has(q.id as number)) {
        if (idx < origQIdx) adjustedQIdx--;
        return;
      }
      if (idx === origQIdx) adjustedQIdx = filteredQueue.length;
      filteredQueue.push(q);
    });
    const clampedIdx =
      filteredQueue.length > 0
        ? Math.max(0, Math.min(adjustedQIdx, filteredQueue.length - 1))
        : 0;
    const caches = saved.caches ?? {};
    const restoredPos = Math.max(0, Number(saved.pos) || 0);
    const head = filteredQueue[clampedIdx];
    let restoredCurrent = saved.current ?? null;
    if (restoredCurrent && head) {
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
        };
      }
    } else if (restoredCurrent?.kind === "track" && restoredCurrent.id != null) {
      const lt = tracks.find((t) => t.id === restoredCurrent.id);
      if (lt) restoredCurrent = { ...restoredCurrent, liked: lt.liked, cover: lt.cover };
    }
    const restoredDur = Math.max(0, Number(saved.dur) || restoredCurrent?.durationMs || 0);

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
        Math.max(0, Number(saved.upNextCount) || 0),
        Math.max(0, filteredQueue.length - 1 - clampedIdx),
      ),
      shuffleOrder:
        savedShuffle && filteredQueue.length > 0
          ? buildShuffleOrder(filteredQueue.length, clampedIdx)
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
      if (key) void get().loadLyricsByKey(key);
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
      if (
        !isAppend &&
        st.upNextCount > 0 &&
        st.upNextCount === prev.upNextCount &&
        st.history !== prev.history &&
        st.history.length === 0
      ) {
        patch.upNextCount = 0;
      }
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
    } else if (st.pos !== prev.pos && Date.now() - lastPosPersistAt >= 8000) {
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
