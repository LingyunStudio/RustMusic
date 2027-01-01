//! 播放队列管理动作（增删改序、下一首插队、随机/循环切换、去重、保存为歌单）。
import { pushDesktopLyrics } from "../util";
import { api } from "../../api";
import { tr } from "../../i18n";
import type { Store } from "../contract";
import {
  buildShuffleOrder,
  clearColdRestoredSession,
  persistPlaySession,
  resetVipFailStreak,
} from "../playSession";

type SetFn = (partial: Partial<Store> | ((s: Store) => Partial<Store>)) => void;
type GetFn = () => Store;

type QueueActionKeys =
  | "setRepeat"
  | "toggleShuffle"
  | "addToQueue"
  | "addManyToQueue"
  | "playNext"
  | "removeQueueItem"
  | "reorderQueue"
  | "saveQueueAsPlaylist"
  | "clearQueue"
  | "clearQueueFromCurrent"
  | "dedupeQueue"
  | "jumpTo";

export function createQueueActions(set: SetFn, get: GetFn): Pick<Store, QueueActionKeys> {
  return {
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
    const before = get();
    if (!before.queue[i]) return;
    const removedCurrent = i === before.qIndex;
    set((s) => {
      const q = s.queue.filter((_, idx) => idx !== i);
      let qIndex = s.qIndex;
      let upNextCount = s.upNextCount;
      if (i > s.qIndex && i <= s.qIndex + s.upNextCount) {
        upNextCount = Math.max(0, upNextCount - 1);
      }
      if (i < s.qIndex) qIndex--;
      if (removedCurrent) {
        qIndex = q.length ? Math.min(i, q.length - 1) : -1;
        upNextCount = Math.max(0, upNextCount - 1);
      }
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
    if (removedCurrent) {
      const { qIndex, queue } = get();
      if (queue.length && before.playing) {
        get().playQueueIndex(qIndex);
      } else {
        clearColdRestoredSession();
        set({ current: null, loadingTrack: null, playing: false, playingSourceId: null, pos: 0, dur: 0,
          lyrics: null, lyricsFor: null, lyricsLoading: false, scrubbing: false, queueFinished: false });
        void pushDesktopLyrics(get());
        void api.stop().catch(() => {});
      }
    }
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
      const priority = new Set(Array.from({ length: s.upNextCount }, (_, k) => remap(s.qIndex + k + 1)));
      if (to === qIndex + 1 && from !== s.qIndex) priority.add(to);
      let upNextCount = 0;
      while (priority.has(qIndex + upNextCount + 1)) upNextCount++;
      if (s.shuffle && upNextCount) {
        const next = Array.from({ length: upNextCount }, (_, k) => qIndex + k + 1);
        const others = shuffleOrder.filter(i => i <= qIndex || i > qIndex + upNextCount);
        others.splice(others.indexOf(qIndex) + 1, 0, ...next);
        return { queue: q, qIndex, upNextCount, history, shuffleOrder: others };
      }
      return { queue: q, qIndex, upNextCount, history, shuffleOrder };
    });
  },

  async saveQueueAsPlaylist(name) {
    const clean = name.trim();
    const st = get();
    if (!clean || !st.queue.length) return;
    type OnlineRow = Parameters<Store["addOnlineTracksToPlaylist"]>[1][number];
    const rows: (number | OnlineRow)[] = [];
    for (const item of st.queue) {
      if (item.kind === "track") {
        rows.push(item.id);
      } else if (item.kind === "netease") {
        const t = st.neteaseCache[item.id];
        if (t) {
          rows.push({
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
          rows.push({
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
          rows.push({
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
          rows.push({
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
          rows.push({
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
    if (!rows.length) {
      st.toast(tr("没有可保存的歌曲，请检查音源和歌曲信息", "No supported tracks with metadata to save"), "error");
      return;
    }
    try {
      const added = await api.saveQueuePlaylist(clean, rows.map(row => typeof row === "number"
        ? row : { ...row, rid: String(row.id), title: row.name }));
      await st.refreshPlaylists();
      const skipped = st.queue.length - added;
      st.toast(skipped
        ? tr(`已保存 ${added} 首，跳过 ${skipped} 首重复、信息缺失或不支持的歌曲`,
             `Saved ${added} tracks, skipped ${skipped} duplicates, missing or unsupported tracks`)
        : tr(`已保存 ${added} 首到「${clean}」`, `Saved ${added} tracks to "${clean}"`),
        skipped ? "info" : "success");
    } catch (e) {
      st.toast(String(e), "error");
    }
  },

  clearQueue() {
    const { current, queue, qIndex, loadingTrack } = get();
    const id = current?.kind === "track" ? current.id : current?.kind === "netease" ? current.nid
      : current?.kind === "kugou" ? current.kgid : current?.qid;
    const matches = (item: Store["queue"][number]) =>
      item.kind === "url"
        ? current?.kind === "url" || (current?.kind === "bilibili" && item.id === get().playingSourceId)
        : item.kind === current?.kind && String(item.id) === String(id);
    let kept = queue[qIndex] && matches(queue[qIndex]) ? queue[qIndex] : queue.find(matches);
    // Replacing the whole playlist can remove the audible item before the
    // next request completes. Preserve it until a new start is confirmed.
    if (!kept && current && id != null && current.kind !== "url") {
      kept = { kind: current.kind, id } as Store["queue"][number];
    }
    const filtered = kept ? [kept] : [];
    if (loadingTrack) {
      clearColdRestoredSession();
      void api.stop(!!current).catch(() => {});
    }
    set((s) => ({
      queue: filtered,
      loadingTrack: null,
      qIndex: filtered.length ? 0 : -1,
      upNextCount: 0,
      shuffleOrder: s.shuffle && filtered.length ? [0] : [],
      history: [],
      queueExtender: null,
    }));
    get().toast(tr("已清空播放队列（保留正在播放的曲目）", "Queue cleared (kept current track)"), "info");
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
      history: s.history.filter(i => i <= qIndex),
      queueExtender: null,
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
        idxMap.push(firstIdxOf.get(key)!);
      }
    });
    if (next.length === queue.length) {
      get().toast(tr("队列中没有重复项", "No duplicates in queue"), "info");
      return;
    }
    const removed = queue.length - next.length;
    const newQIndex = cur ? idxMap[qIndex] : -1;
    set((s) => {
      const remap = (arr: number[]) => arr.map(i => idxMap[i]).filter(i => i != null);
      const upcoming = new Set(idxMap.slice(qIndex + 1, qIndex + 1 + s.upNextCount));
      let upNextCount = 0;
      while (upcoming.has(newQIndex + upNextCount + 1)) upNextCount++;
      return {
        queue: next, qIndex: newQIndex, upNextCount,
        history: remap(s.history),
        shuffleOrder: s.shuffle ? [...new Set(remap(s.shuffleOrder))] : [],
      };
    });
    get().toast(tr(`已去重：移除 ${removed} 首重复项`, `Deduplicated: removed ${removed} item(s)`), "success");
  },

  jumpTo(i) {
    clearColdRestoredSession();
    resetVipFailStreak();
    set((s) => ({
      qIndex: i,
      upNextCount: 0,
      history: [...s.history.slice(-50), s.qIndex],
    }));
    get().playQueueIndex(i);
  },
  };
}
