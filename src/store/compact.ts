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
  rows?: { title: string; artist: string; cover?: string }[];
};

/** Only the main WebView owns the queue. Serialise labels once per edit,
 * never on position ticks or while the flyout is hidden. */
export function compactBridge(store: StoreApi<Store>) {
  let stop: (() => void) | undefined;
  let revision = 0;
  const close = () => { stop?.(); stop = undefined; };

  function sync(queue: boolean) {
    close();
    const publish = (s: Store, prev?: Store) => {
      const changed = !prev || s.queue !== prev.queue;
      const updateLabels = queue && (changed || !prev || s.tracks !== prev.tracks ||
        s.sources !== prev.sources || s.neteaseCache !== prev.neteaseCache ||
        s.qqCache !== prev.qqCache || s.kugouCache !== prev.kugouCache ||
        s.biliCache !== prev.biliCache || s.ndCache !== prev.ndCache);
      if (!updateLabels && prev && s.volume === prev.volume && (!queue ||
        (s.qIndex === prev.qIndex && s.playing === prev.playing && s.upNextCount === prev.upNextCount))) return;

      if (changed) revision++;
      const patch: CompactState = {
        volume: s.volume,
        playing: s.playing,
        index: s.qIndex,
        upNextCount: s.upNextCount ?? 0,
        revision,
      };
      if (updateLabels) {
        const ctx: LabelCtx = {
          tracksById: new Map(s.tracks.map((t) => [t.id, t])),
          sources: new Map(s.sources.map((t) => [t.id, t])),
          netease: s.neteaseCache, qq: s.qqCache, kugou: s.kugouCache,
          bili: s.biliCache, nd: s.ndCache,
        };
        patch.rows = s.queue.map((item) => {
          const { title, artist, cover } = queueLabel(item, ctx, tr);
          return cover ? { title, artist, cover } : { title, artist };
        });
      }
      void emitTo("compact", "compact://update", patch).catch(() => {});
    };
    publish(store.getState());
    stop = store.subscribe(publish);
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
      if (action === "compact_play_" + revision) {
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
