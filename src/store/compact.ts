import { emitTo } from "@tauri-apps/api/event";
import type { StoreApi } from "zustand";
import type { Store } from "./contract";
import { tr } from "../i18n";
import { queueLabel, type LabelCtx } from "../utils/queueLabel";

export type CompactState = {
  volume: number;
  playing: boolean;
  index: number;
  upNextCount?: number;
  revision: number;
  count?: number;
  offset?: number;
  rows?: { title: string; artist: string; cover?: string }[];
};

// 仅在主窗口保留完整队列。弹窗每次取当前视口附近的行，避免跨 WebView
// 复制长队列，或为几行本地歌曲重复建立整个曲库的索引。
const PAGE_SIZE = 64;

function pageIndex<T extends { id: number }>(list: T[], ids: Set<number>) {
  const result = new Map<number, T>();
  if (ids.size) {
    for (const item of list) {
      if (ids.delete(item.id)) result.set(item.id, item);
      if (!ids.size) break;
    }
  }
  return result;
}

function queuePage(s: Store, center: number) {
  const count = s.queue.length;
  const offset = Math.max(0, Math.min(count - PAGE_SIZE, center - PAGE_SIZE / 2));
  const page = s.queue.slice(offset, offset + PAGE_SIZE);
  const tracks = new Set<number>();
  const sources = new Set<number>();
  for (const item of page) {
    if (item.kind === "track") tracks.add(item.id);
    if (item.kind === "url") sources.add(item.id);
  }
  const ctx: LabelCtx = {
    tracksById: pageIndex(s.tracks, tracks),
    sources: pageIndex(s.sources, sources),
    netease: s.neteaseCache, qq: s.qqCache, kugou: s.kugouCache,
    bili: s.biliCache, nd: s.ndCache,
  };
  return { count, offset, rows: page.map((item) => queueLabel(item, ctx, tr)) };
}

export function compactBridge(store: StoreApi<Store>) {
  let stop: (() => void) | undefined;
  let requestPage: ((center: number) => void) | undefined;
  let revision = 0;
  const close = () => {
    stop?.();
    stop = undefined;
    requestPage = undefined;
  };

  function send(s: Store, center?: number) {
    const patch: CompactState = {
      volume: s.volume,
      playing: s.playing,
      index: s.qIndex,
      upNextCount: s.upNextCount ?? 0,
      revision,
    };
    if (center != null) Object.assign(patch, queuePage(s, center));
    void emitTo("compact", "compact://update", patch).catch(() => {});
  }

  function sync(queue: boolean) {
    close();
    const initial = store.getState();
    let center = initial.qIndex;
    revision++;
    send(initial, queue ? center : undefined);
    if (queue) {
      requestPage = (i) => {
        center = i;
        send(store.getState(), center);
      };
    }
    stop = store.subscribe((s, prev) => {
      const changed = s.queue !== prev.queue;
      const updateLabels = queue && (changed || s.tracks !== prev.tracks ||
        s.sources !== prev.sources || s.neteaseCache !== prev.neteaseCache ||
        s.qqCache !== prev.qqCache || s.kugouCache !== prev.kugouCache ||
        s.biliCache !== prev.biliCache || s.ndCache !== prev.ndCache);
      if (!updateLabels && s.volume === prev.volume && (!queue ||
        (s.qIndex === prev.qIndex && s.playing === prev.playing && s.upNextCount === prev.upNextCount))) return;

      if (changed) {
        revision++;
        center = s.qIndex;
      }
      send(s, updateLabels ? center : undefined);
    });
  }

  function control(action: string, value?: number) {
    const s = store.getState();
    if (action === "compact_sync") return sync(value === 1);
    if (action === "compact_level") {
      if (value != null && Number.isFinite(value)) s.setVolume(Math.min(1, Math.max(0, value)));
      return;
    }
    if (action === "compact_step") {
      if (value === 1 || value === -1) s.setVolume(Math.min(1, Math.max(0, s.volume + value * 0.05)));
      return;
    }
    if (action.startsWith("compact_")) {
      // A queued click from the old list must not affect a replacement row.
      if (!stop || value == null || !Number.isInteger(value) || value < 0 || value >= s.queue.length) return;
      if (action === "compact_page_" + revision) {
        requestPage?.(value);
      } else if (action === "compact_play_" + revision) {
        if (value === s.qIndex && s.current) s.togglePlay();
        else s.jumpTo(value);
      } else if (action === "compact_remove_" + revision) {
        s.removeQueueItem(value);
      }
      return;
    }
    s.applyMediaControl(action, value);
  }
  return { control, close };
}
