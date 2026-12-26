import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

// 用真实 store 动作测试队列，替换只有 WebView 中才能用的桥接模块。
const mockApi = "data:text/javascript," + encodeURIComponent(`
  export const plans = [];
  export const api = { stop: async () => {}, enginePreloadNext: async (...args) => { plans.push(args); } };
`);
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "../../api") return { shortCircuit: true, url: mockApi };
    const mock = {
      "../i18n": "export const tr = zh => zh;",
      "../../i18n": "export const tr = zh => zh;",
      "../util": "export function pushDesktopLyrics() {}",
    }[name];
    if (mock) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
    if (name === "../playSession") return next(name + ".ts", context);
    return next(name, context);
  },
});
const { plans } = await import(mockApi);
const { applyPlayState, upcomingIndices, setupEnginePreload } = await import("../src/store/ui/playStateSync.ts");
const { createQueueActions } = await import("../src/store/player/queueActions.ts");
const { createAudioActions } = await import("../src/store/player/audioActions.ts");
const session = await import("../src/store/playSession.ts");
hooks.deregister();

test("预加载只在计划变化后下发，手动切歌先保留目标，开播后补齐第五首", () => {
  const { get, set } = fixture();
  const queue = Array.from({ length: 7 }, (_, i) => ({ kind: "track", id: i + 1 }));
  set({ queue, current: queue[0], qIndex: 0, upNextCount: 0 });
  const update = setupEnginePreload(get, { subscribe: listener => listener });
  assert.deepEqual(plans.at(-1), [queue.slice(1, 6), 5, 1]);
  set({ pos: 2460 });
  update();
  set({ qIndex: 1 });
  update();
  assert.equal(plans.length, 1);
  set({ current: queue[1], playSeq: 6 });
  update();
  assert.deepEqual(plans.at(-1), [queue.slice(2), 6, 2]);
  const track = { kind: "netease", id: 77 };
  set({ queue: [...queue.slice(0, 6), track], neteaseCache: {
    77: { id: 77, name: "test", ar: [{ name: "demo" }], dt: 45678 },
  } });
  update();
  assert.equal(plans.at(-1)[0][4].onlineId, "77");
  assert.equal(plans.at(-1)[0][4].durationMs, 45678);
  set({ queue: [queue[0], queue[1], { kind: "url", id: 8 }, queue[3]] });
  update();
  assert.deepEqual(plans.at(-1), [[queue[3]], 6, null]);
  set({ sleepStopAfterTrack: true });
  update();
  assert.deepEqual(plans.at(-1), [[], 6, null]);
});

test("前瞻五首，跳过不可播放项，并遵守队尾和定时停止", () => {
  const st = { ...fixture().get(), current: {kind:"track", id:1}, qIndex:0, upNextCount:0,
    queue: Array.from({ length: 8 }, (_, i) => ({ kind:"track", id:i + 1 })),
    unavailable: { "track:3": "missing" } };
  assert.deepEqual(upcomingIndices(st), [1, 3, 4, 5, 6]);
  assert.deepEqual(upcomingIndices({...st, qIndex:6}), [7]);
  assert.deepEqual(upcomingIndices({...st, qIndex:6, repeat:"all"}), [7, 0, 1, 3, 4]);
  assert.deepEqual(upcomingIndices({...st, repeat:"one"}), [0]);
  for (const key of ["sleepStopAfterTrack", "sleepStopAfterQueue", "queueFinished"]) {
    assert.deepEqual(upcomingIndices({...st, [key]:true}), []);
  }
});

test("前瞻按插队及随机顺序规划，不修改原队列或越过未生成的洗牌轮次", () => {
  const st = { ...fixture().get(), current: {kind:"track", id:2}, shuffle:true, repeat:"all",
    shuffleOrder:[1, 3, 2, 0], upNextCount:1 };
  const copy = structuredClone(st.shuffleOrder);
  assert.deepEqual(upcomingIndices(st), [2, 0]);
  assert.deepEqual(upcomingIndices({...st, upNextCount:0}), [3, 2, 0]);
  assert.deepEqual(st.shuffleOrder, copy);
  assert.equal(st.qIndex, 1);
});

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

test("任务栏播放模式按列表随机、列表循环、单曲循环切换", () => {
  const { get, set, actions } = fixture();
  const { applyMediaControl } = createAudioActions(set, get);
  set({ ...actions, shuffle: true, repeat: "all", shuffleOrder: [1, 0, 2, 3] });
  for (const [shuffle, repeat] of [[false, "all"], [false, "one"], [true, "all"]]) {
    applyMediaControl("taskbar_cycle_mode");
    assert.equal(get().shuffle, shuffle);
    assert.equal(get().repeat, repeat);
    assert.equal(get().shuffleOrder.length, shuffle ? get().queue.length : 0);
  }
});

test("先打开目标歌词再关闭原窗口，弹出失败保留任务栏", async () => {
  const { get, set } = fixture();
  const { applyMediaControl } = createAudioActions(set, get);
  set({
    desktopLyricsOn: true,
    async setTaskbarLyrics(on) { set({ taskbarLyricsOn: on }); },
    async closeDesktopLyrics() { set({ desktopLyricsOn: false }); },
    async openDesktopLyrics() {},
  });
  applyMediaControl("dlyrics_embed");
  await Promise.resolve();
  assert.equal(get().taskbarLyricsOn, true);
  assert.equal(get().desktopLyricsOn, false);
  applyMediaControl("dlyrics_popout");
  await Promise.resolve();
  assert.equal(get().taskbarLyricsOn, true);
  set({ async openDesktopLyrics() { set({ desktopLyricsOn: true }); } });
  applyMediaControl("dlyrics_popout");
  await Promise.resolve();
  assert.equal(get().taskbarLyricsOn, false);
  assert.equal(get().desktopLyricsOn, true);
});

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

test("1500 首队列进度更新只写小记录，切歌和跨窗口后仍能恢复", () => {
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
    assert.equal(writes[3][0], writes[0][0]);
    items.set(session.PLAY_SESSION_STORAGE_KEY, JSON.stringify({ v: 1, pos: 42 }));
    assert.equal(session.readPlaySession().pos, 42);
  } finally {
    delete globalThis.localStorage;
  }
});
