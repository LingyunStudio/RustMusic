import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

// 用真实 store 动作测试队列，替换只有 WebView 中才能用的桥接模块。
const hooks = registerHooks({
  resolve(name, context, next) {
    const mock = {
      "../../api": "export const api = { stop: async () => {} };",
      "../i18n": "export const tr = zh => zh;",
      "../../i18n": "export const tr = zh => zh;",
      "../util": "export function pushDesktopLyrics() {}",
    }[name];
    if (mock) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
    if (name === "../playSession") return next(name + ".ts", context);
    return next(name, context);
  },
});
const { applyPlayState } = await import("../src/store/ui/playStateSync.ts");
const { createQueueActions } = await import("../src/store/player/queueActions.ts");
const session = await import("../src/store/playSession.ts");
hooks.deregister();

function fixture() {
  let state = {
    queue: [1, 2, 1, 3].map(id => ({ kind: "track", id })),
    qIndex: 1, playSeq: 5, history: [0], playing: true, shuffle: false, repeat: "off",
    upNextCount: 1, unavailable: {}, shuffleOrder: [], tracks: [],
    loadLyricsByKey() {}, playQueueIndex(i) { this.started = i; },
  };
  const get = () => state;
  const set = patch => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; };
  return { get, set, actions: createQueueActions(set, get) };
}

test("预载第二个 A 后继续到 C，更新随机历史和插队计数，忽略过期快照", () => {
  const { get, set } = fixture();
  set({ shuffle: true, shuffleOrder: [0, 1, 2, 3] });
  const event = { id: 1, kind: "track", seq: 6, playing: true, preloadIndex: 2 };
  applyPlayState(set, get, event);
  assert.equal(get().qIndex, 2);
  assert.deepEqual(get().history, [0, 1]);
  assert.equal(get().upNextCount, 0);
  assert.equal(session.peekNextIdx(get(), true), 3);
  applyPlayState(set, get, { ...event, seq: 5, id: 2 });
  assert.equal(get().current.id, 1);
  assert.equal(get().playSeq, 6);
});

test("相邻同曲预载仍推进队列，快照重放不重复记历史", () => {
  const { get, set } = fixture();
  set({ queue: [1,1,1].map(id => ({ kind: "track", id })) });
  const event = { id: 1, kind: "track", seq: 6, playing: true, preloadIndex: 2 };
  applyPlayState(set, get, event);
  applyPlayState(set, get, event);
  assert.equal(get().qIndex, 2);
  assert.deepEqual(get().history, [0,1]);
});

test("移除当前项时切到后继，暂停状态不会自动开始播放", () => {
  for (const playing of [true, false]) {
    const { get, set, actions } = fixture();
    set({ playing });
    actions.removeQueueItem(1);
    assert.equal(get().qIndex, 1);
    assert.equal(get().started, playing ? 1 : undefined);
    assert.equal(get().upNextCount, 0);
    if (!playing) assert.equal(get().current, null);
  }
});
