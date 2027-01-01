import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

// 用真实 store 动作测试队列，替换只有 WebView 中才能用的桥接模块。
const hooks = registerHooks({
  resolve(name, context, next) {
    const mock = {
      "../../api": "export const currentPlayRequestId = () => 100; export const api = { stop: async () => {} };",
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
const { createAudioActions } = await import("../src/store/player/audioActions.ts");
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

test("2000 首队列完整保存，切到末曲也只写小型进度记录", () => {
  const items = new Map();
  const writes = [];
  globalThis.localStorage = {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value); writes.push([key, value.length]); },
  };
  try {
    const st = {
      ...fixture().get(),
      queue: Array.from({ length: 2000 }, (_, id) => ({ kind: "track", id })),
      neteaseCache: {}, qqCache: {}, kugouCache: {}, biliCache: {}, ndCache: {},
      qIndex: 0, current: { id: 0 }, pos: 100, dur: 120000,
    };
    session.persistPlaySession(st);
    st.pos = 8100;
    session.persistPlaySession(st);
    assert.equal(session.readPlaySession().pos, 8100);
    assert.ok(writes[1][1] < 512);
    assert.notEqual(writes[0][0], writes[1][0]);
    st.qIndex = 10;
    st.current = { id: 10 };
    session.persistPlaySession(st);
    assert.equal(session.readPlaySession().qIndex, 10);
    st.qIndex = 1999;
    st.current = { id: 1999 };
    session.persistPlaySession(st);
    const saved = session.readPlaySession();
    assert.equal(saved.queue[saved.qIndex].id, 1999);
    assert.equal(saved.current.id, 1999);
    assert.equal(saved.queue.length, 2000);
    assert.equal(writes[3][0], writes[1][0]);
    assert.ok(writes[3][1] < 512);
    items.set(session.PLAY_SESSION_STORAGE_KEY, JSON.stringify({ v: 1, pos: 42 }));
    assert.equal(session.readPlaySession().pos, 42);
  } finally {
    delete globalThis.localStorage;
  }
});

test("系统模式键循环切换并保留当前曲目，单曲循环优先于随机", () => {
  const { get, set } = fixture();
  const { applyMediaControl } = createAudioActions(set, get);
  assert.equal(session.transportMode({ repeat: "one", shuffle: true }), "one");
  const queue = get().queue;
  for (const mode of ["all", "one", "shuffle", "off"]) {
    applyMediaControl("cycle_transport");
    assert.equal(session.transportMode(get()), mode);
    assert.equal(get().queue, queue);
    assert.equal(get().qIndex, 1);
    assert.deepEqual(get().history, [0]);
    if (get().shuffle) {
      assert.equal(get().shuffleOrder[0], 1);
      assert.deepEqual([...get().shuffleOrder].sort(), [0, 1, 2, 3]);
    } else assert.deepEqual(get().shuffleOrder, []);
  }
});

test("任务栏无空间或桌面打开失败时保留原来的歌词窗口", async () => {
  const { get, set } = fixture();
  const { applyMediaControl } = createAudioActions(set, get);
  let closed = 0;
  const calls = [];
  set({
    taskbarLyricsOn: true, desktopLyricsOn: false,
    setTaskbarLyrics: async (...args) => { calls.push(args); return false; },
    openDesktopLyrics: async () => {},
    closeDesktopLyrics: async () => { closed++; },
  });
  applyMediaControl("dock_lyrics");
  applyMediaControl("float_lyrics");
  await Promise.resolve();
  assert.deepEqual(calls, [[true, true]]);
  assert.equal(closed, 0);
  set({ setTaskbarLyrics: async () => true });
  applyMediaControl("dock_lyrics");
  await Promise.resolve();
  assert.equal(closed, 1);
});
