import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Keep the real queue label resolver and bridge. Replace only the Tauri event transport.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "@tauri-apps/api/event") return {
      shortCircuit: true,
      url: "data:text/javascript,export async function emitTo(...args){ globalThis.compactEvents.push(args) }",
    };
    if (name === "../i18n") return {
      shortCircuit: true, url: "data:text/javascript,export const tr=zh=>zh",
    };
    if (name === "../utils/queueLabel") return next(name + ".ts", context);
    return next(name, context);
  },
});
const { compactBridge } = await import("../src/store/compact.ts");
hooks.deregister();

function fixture() {
  const events = globalThis.compactEvents = [];
  const calls = [];
  const listeners = new Set();
  let state = {
    tracks: [{ id: 1, title: "A", artist: "Alice" }, { id: 2, title: "B", artist: "Bob" }],
    sources: [], queue: [{ id: 1, kind: "track" }, { id: 2, kind: "track" }],
    current: { id: 1 }, qIndex: 0, playing: false, volume: 0.5,
    setVolume: (volume) => update({ volume }), togglePlay: () => calls.push("toggle"),
    jumpTo: (i) => calls.push("jump:" + i), removeQueueItem: (i) => calls.push("remove:" + i),
    applyMediaControl: (act) => calls.push(act),
  };
  function update(patch) {
    const prev = state;
    state = { ...state, ...patch };
    for (const fn of listeners) fn(state, prev);
  }
  const bridge = compactBridge({
    getState: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  });
  return { ...bridge, update, calls, events, state: () => state };
}

test("小窗首次打开同步队列，进度不触发刷新，收起后取消订阅", () => {
  const { control, events, update, close } = fixture();
  control("compact_sync", 1);
  assert.deepEqual(events[0].slice(0, 2), ["compact", "compact://update"]);
  assert.deepEqual(events[0][2].rows.map(r => r.title), ["A", "B"]);
  update({ pos: 23000 });
  assert.equal(events.length, 1);
  update({ qIndex: 1, playing: true });
  assert.equal(events[1][2].index, 1);
  assert.equal(events[1][2].rows, undefined);
  close();
  update({ volume: 0.1 });
  assert.equal(events.length, 2);
});

test("播放列表区分暂停和跳转，切换后拒绝旧列表点击及越界操作", () => {
  const { control, events, calls, update } = fixture();
  control("compact_sync", 1);
  const revision = events[0][2].revision;
  control("compact_play_" + revision, 0);
  control("compact_play_" + revision, 1);
  control("compact_remove_" + revision, 1);
  control("compact_remove_" + revision, -1);
  update({ queue: [{ id: 2, kind: "track" }] });
  control("compact_remove_" + revision, 0);
  control("next");
  assert.deepEqual(calls, ["toggle", "jump:1", "remove:1", "next"]);
});

test("长队列只传当前页，翻页和点击使用绝对下标，关闭或换队后丢弃旧请求", () => {
  const { control, events, update, calls, close } = fixture();
  const tracks = Array.from({ length: 10000 }, (_, id) => ({ id, title: String(id), artist: "A" }));
  const queue = tracks.map(({ id }) => ({ kind: "track", id }));
  update({ tracks, queue, qIndex: 5000 });
  control("compact_sync", 1);
  const { count, offset, rows, revision } = events.at(-1)[2];
  assert.equal(count, queue.length);
  assert.equal(rows.length, 64);
  assert.equal(rows[5000 - offset].title, "5000");
  const page = "compact_page_" + revision;
  control(page, 9999);
  assert.equal(events.at(-1)[2].offset, 9936);
  assert.equal(events.at(-1)[2].rows.at(-1).title, "9999");
  control("compact_play_" + revision, 9999);
  assert.deepEqual(calls, ["jump:9999"]);
  update({ tracks: tracks.slice() });
  assert.equal(events.at(-1)[2].offset, 9936);
  control(page, 0);
  assert.equal(events.at(-1)[2].offset, 0);
  control(page, 10000);
  control(page, -1);
  assert.equal(events.length, 4);
  update({ queue: queue.slice(0, 200), qIndex: 120 });
  const replacement = events.at(-1)[2];
  control(page, 0);
  close();
  control("compact_page_" + replacement.revision, 0);
  assert.equal(events.length, 5);
  assert.equal(replacement.count, 200);
  assert.equal(replacement.rows[120 - replacement.offset].title, "120");
});

test("音量窗不复制播放队列，音量被限制在 0–100%，滚轮步长 5%", () => {
  const { control, events, state } = fixture();
  control("compact_sync", 0);
  assert.equal(events[0][2].rows, undefined);
  control("compact_level", 1.3);
  assert.equal(state().volume, 1);
  control("compact_step", -1);
  assert.equal(state().volume, 0.95);
  control("compact_level", Number.NaN);
  assert.equal(state().volume, 0.95);
  control("compact_level", -0.05);
  assert.equal(state().volume, 0);
  assert.equal(events.at(-1)[2].volume, 0);
});
