import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { lyricLineProgress, resolveCurrentLyricText } from "../src/utils/lyrics.ts";

// 只替换 WebView 桥接层，测试实际队列、持久化、歌词和更新状态机。
const calls = [];
let bridgeOverride = null;
globalThis.bridge = new Proxy({}, {
  get: (_, key) => async (...args) => {
    calls.push([key, ...args]);
    if (bridgeOverride) return bridgeOverride(key, ...args);
  },
});
const hooks = registerHooks({
  resolve(name, context, next) {
    const mock = {
      "../../api": "export const api = globalThis.bridge",
      "../api": "export const api = globalThis.updateBridge",
      "./util": "export function pushDesktopLyrics() {} export function jsonEq() {}",
      "../utils/libraryFolders": "export function normalizeDirPath() {}",
      "../store": "export const useStore = {}",
      "../../i18n": "export const tr = zh => zh",
      "../i18n": "export const tr = zh => zh",
      "../util": "export function pushDesktopLyrics() {}",
    }[name];
    if (mock) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) };
    return next(name.startsWith(".") && !/\.\w+$/.test(name) ? name + ".ts" : name, context);
  },
});
globalThis.updateBridge = {};
const { createPlayerSlice } = await import("../src/store/player/index.ts");
const { restoreColdPlaySession } = await import("../src/store/ui/sessionRestore.ts");
const { applyPlayState } = await import("../src/store/ui/playStateSync.ts");
const { useUpdateStore } = await import("../src/store/updateDialog.ts");
const session = await import("../src/store/playSession.ts");
const { createLibrarySlice } = await import("../src/store/librarySlice.ts");
const { createSearchActions } = await import("../src/store/online/searchActions.ts");
hooks.deregister();

const tracks = [1, 2, 3, 4].map(id => ({ id, title: "T" + id, duration: id * 60 }));
const queue = tracks.map(({ id }) => ({ kind: "track", id }));
const online = tracks.map(({ id }) => ({ kind: "netease", id }));
const neteaseCache = Object.fromEntries(tracks.map(({ id }) => [id, { id, name: "N" + id, ar: [], dt: 240000 }]));
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(patch = {}) {
  session.clearColdRestoredSession();
  calls.length = 0;
  let state;
  const get = () => state;
  const set = p => { state = { ...state, ...(typeof p === "function" ? p(state) : p) }; };
  state = { ...createPlayerSlice(set, get), tracks, queue, neteaseCache,
    toast() {}, loadLyricsByKey() {}, refreshRecentOnline() {}, ...patch };
  return { get, set };
}

function cold(items, current, library = tracks) {
  const { get, set } = fixture();
  const saved = { v: 1, repeat: "off", queue: items, qIndex: items.length - 1, current, pos: 45000, dur: 240000 };
  globalThis.localStorage = { getItem: () => JSON.stringify(saved) };
  try { restoreColdPlaySession(set, get, library, []); }
  finally { delete globalThis.localStorage; }
  return { get, set };
}

test("冷恢复时原曲已删，替补歌曲不继承进度与时长", () => {
  const { get } = cold(queue, { kind: "track", id: 4 }, tracks.slice(0, 1));
  assert.equal(get().current.id, 1);
  assert.equal(get().pos, 0);
  assert.equal(get().dur, 60000);
});

test("冷启动末曲按下一首后，播放仍先加载并等待真正开播再定位", async () => {
  const { get, set } = cold(online, { kind: "netease", nid: 4 });
  get().next();
  get().togglePlay();
  await tick();
  assert.deepEqual(calls.map(c => c[0]), ["neteasePlay"]);
  const p = { kind: "netease", nid: 4, playing: true, seq: 1, durationMs: 240000 };
  applyPlayState(set, get, p);
  applyPlayState(set, get, p);
  assert.deepEqual(calls.slice(1), [["seek", 45000]]);
});

test("下载被受理不算开播，连续失败一轮后停播", async () => {
  const { get } = fixture({ queue: online, repeat: "all", qIndex: 0 });
  get().playQueueIndex(0);
  for (const _ of online) {
    await tick();
    get().reportPlaybackFailure("network timeout");
  }
  assert.equal(get().failStreak, 4);
  assert.deepEqual(calls.map(c => c[0]), [...online.map(() => "neteasePlay"), "stop"]);
});

test("单曲循环保留插队与历史，去重后索引仍指向原曲", () => {
  const { get, set } = fixture({ qIndex: 1, upNextCount: 2, history: [0] });
  set(session.advanceQueue(get(), 1));
  assert.deepEqual(get().history, [0]);
  assert.equal(get().upNextCount, 2);
  set({ queue: [queue[0], queue[0], ...queue.slice(1)], qIndex: 2, history: [1, 4] });
  get().dedupeQueue();
  assert.deepEqual(get().history, [0, 3]);
  assert.equal(get().qIndex, 1);
  assert.equal(get().upNextCount, 2);
  get().reorderQueue(2, 0);
  assert.equal(get().upNextCount, 1);
});

test("随机播放按洗牌后的剩余曲数停止", () => {
  const { get } = fixture({ shuffle: true, qIndex: 3, shuffleOrder: [3, 0, 1, 2] });
  get().setSleepMode("queue");
  for (let i = 1; i <= 4; i++) {
    get().bumpSleepQueueCount();
    assert.equal(get().sleepQueueReached(), i === 4);
  }
  get().setSleepMode("off");
});

test("批量删除部分失败后保留失败曲目，并同步历史和插队顺序", async () => {
  const { get, set } = fixture({ qIndex: 1, history: [0, 3], upNextCount: 2,
    current: { kind: "track", id: 2 }, shuffle: true, shuffleOrder: [1, 2, 3, 0],
    refreshPlaylists: async () => {} });
  globalThis.updateBridge.deleteTracks = async () => [1, 3];
  await createLibrarySlice(set, get).deleteTracks([1, 3, 4]);
  assert.deepEqual(get().tracks.map(t => t.id), [2, 4]);
  assert.deepEqual(get().queue.map(t => t.id), [2, 4]);
  assert.equal(get().qIndex, 0);
  assert.equal(get().upNextCount, 1);
  assert.deepEqual(get().history, [1]);
  assert.deepEqual(get().shuffleOrder, [0, 1]);
});

test("切到直链及暂停时移除当前曲目都清除上一曲歌词", () => {
  const { get, set } = fixture({ lyricsFor: "track-1", lyrics: { lines: [] },
    queue: [{ kind: "url", id: 2 }], qIndex: 0 });
  applyPlayState(set, get, { seq: 1, kind: "url", playing: true });
  assert.equal(get().lyricsFor, null);
  assert.equal(get().lyrics, null);
  set({ playing: false, lyricsFor: "track-2", lyrics: { lines: [] } });
  get().removeQueueItem(0);
  assert.equal(get().current, null);
  assert.equal(get().lyrics, null);
});

test("无缝预载到末项只拉取一次，切换队列后忽略旧响应", async () => {
  let finish, count = 0;
  const { get, set } = fixture({ qIndex: 2, queueExtender: () => {
    count++;
    return new Promise(resolve => { finish = resolve; });
  } });
  const p = { kind: "track", id: 4, playing: true, seq: 1, preloadIndex: 3 };
  applyPlayState(set, get, p);
  applyPlayState(set, get, p);
  assert.equal(count, 1);
  set({ queueExtender: null, queue: [queue[0]] });
  finish([queue[3]]);
  await tick();
  assert.deepEqual(get().queue, [queue[0]]);
});

test("无时间行不抢占末行，十秒逐字歌词可染色到结尾", () => {
  const lines = [{ timeMs: 0, text: "A" }, { timeMs: 3000, text: "B" }, { timeMs: null, text: "Credits" }];
  assert.equal(resolveCurrentLyricText({ current: { title: "song" }, lyrics: { synced: true, lines }, pos: 3500 }), "B");
  const line = { timeMs: 0, text: "A", words: [{ text: "A", startMs: 0, endMs: 10000 }] };
  assert.equal(lyricLineProgress(line, 10000, 5000), 1);
});

for (const action of ["cancel", "close"]) {
  test("更新 " + action + " 后重新打开弹窗，旧下载完成也不交接安装", async () => {
    let finish;
    const actions = [];
    Object.assign(globalThis.updateBridge, {
      downloadUpdate: () => new Promise(resolve => { finish = resolve; }),
      cancelUpdateDownload: async () => actions.push("cancel"),
      installUpdate: async () => actions.push("install"),
    });
    const store = useUpdateStore.getState;
    const offer = { canInstall: true, assetName: "test", assetUrl: "mock" };
    store().show(offer);
    const pending = store().confirm();
    await store()[action]();
    store().show(offer);
    finish("mock");
    await pending;
    assert.deepEqual(actions, ["cancel"]);
    assert.equal(store().phase, "available");
  });
}

test("清空后再入队（qIndex=-1）点播放失败时仍上报错误并跳下一首", async () => {
  const toasts = [];
  bridgeOverride = (key, ...args) => {
    if (key === "neteasePlay" && args[0]?.id === 1) throw new Error("vip required");
  };
  try {
    const { get } = fixture({
      current: null,
      queue: [online[0], online[1]],
      qIndex: -1,
      toast: (msg, type) => toasts.push([msg, type]),
    });
    get().togglePlay();
    await tick();
    await tick();
    assert.equal(get().qIndex, 1);
    assert.equal(calls.filter((c) => c[0] === "neteasePlay").length, 2);
    assert.ok(toasts.length >= 1);
  } finally {
    bridgeOverride = null;
  }
});

test("冷启恢复加载中途手动 seek 取消旧的待恢复定位，开播后不回弹", async () => {
  const { get, set } = cold(online, { kind: "netease", nid: 4 });
  get().togglePlay();
  await tick();
  // 曲目尚在加载中，用户主动定位到 12000ms
  get().seek(12000);
  await tick();
  // 真正开播事件到达：不应再用旧的 45000ms 覆盖用户刚做的 12000ms 定位
  applyPlayState(set, get, { kind: "netease", nid: 4, playing: true, seq: 1, durationMs: 240000 });
  assert.deepEqual(
    calls.filter((c) => c[0] === "seek"),
    [["seek", 12000]],
  );
});

test("网易云新搜索在发出请求时立即重置 neteaseReqCount 为 0", async () => {
  let rejectSearch;
  bridgeOverride = (key) => {
    if (key === "neteaseSearch") return new Promise((_, rej) => { rejectSearch = rej; });
  };
  try {
    const { get, set } = fixture({
      neteaseReqCount: 60,
      neteaseResults: [{ id: 1, name: "old", ar: [], dt: 1000 }],
      neteaseTotal: 60,
      queue: [],
      qIndex: -1,
    });
    const search = createSearchActions(set, get);
    const pending = search.neteaseSearch("new-kw", false);
    assert.equal(get().neteaseReqCount, 0);
    rejectSearch(new Error("offline"));
    await pending;
    assert.equal(get().neteaseReqCount, 0);
  } finally {
    bridgeOverride = null;
  }
});
