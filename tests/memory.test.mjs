import { touchEntries, trimPlaylistEntries } from "../src/store/playlistCache.ts";
// Node 22.18+ 运行 node --test tests/memory.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { virtualRows } from "../src/hooks/useVirtualWindow.ts";
import { visibleSubscription } from "../src/store/visibleStore.ts";
import { createStore } from "zustand";
import {
  clearRemoteCoverCache,
  fetchRemoteCover,
  getCachedRemoteCover,
} from "../src/utils/coverCache.ts";

test("隐藏时播放和弹窗订阅照常工作，主界面恢复只读取最后一次变更", () => {
  const page = new EventTarget();
  const store = createStore(() => ({ index: 0 }));
  const subscribe = visibleSubscription(store, page);
  const rendered = [], played = [];
  const stop = subscribe(() => rendered.push(store.getState().index));
  store.subscribe(s => played.push(s.index));
  store.setState({ index: 1 });
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  store.setState({ index: 2 });
  store.setState({ index: 3 });
  assert.deepEqual(played, [1, 2, 3]);
  assert.deepEqual(rendered, [1]);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  stop();
  store.setState({ index: 4 });
  assert.deepEqual(rendered, [1, 3]);
});

test("200 首歌单跨屏拖拽只多挂一行，占位和总高度不变", () => {
  const rows = Array.from({ length: 200 }, (_, i) => i);
  const win = { start: 70, end: 100, rowHeight: 60 };
  for (const pinned of [-1, 0, 69, 70, 82, 99, 100, 199]) {
    const children = virtualRows(rows, win, pinned, (row) => row);
    const mounted = [];
    let height = 0;
    for (const child of children) {
      if (typeof child === "number") {
        assert.equal(height, child * win.rowHeight);
        mounted.push(child);
        height += win.rowHeight;
      } else {
        height += child.props.style.height;
      }
    }
    assert.equal(height, rows.length * win.rowHeight);
    assert.deepEqual(mounted, rows.filter(i => i === pinned || (i >= win.start && i < win.end)));
  }
});

test("快速滚动取消无人使用的排队项，播放封面优先，同图只请求一次", async () => {
  clearRemoteCoverCache();
  const started = [];
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  const fetcher = async url => {
    started.push(url);
    await gate;
    return url + ".jpg";
  };
  const controllers = Array.from({ length: 200 }, () => new AbortController());
  const requests = controllers.map((c, i) => fetchRemoteCover(String(i), fetcher, c.signal));
  assert.deepEqual(started, ["0", "1", "2", "3"]);
  const shared = fetchRemoteCover("180", fetcher);
  const playing = fetchRemoteCover("199", fetcher, undefined, true);
  assert.deepEqual(started, ["0", "1", "2", "3", "199"]);
  controllers.forEach(c => c.abort());
  unblock();
  await Promise.all(requests);
  assert.equal(await shared, "180.jpg");
  assert.equal(await playing, "199.jpg");
  assert.equal(await requests[101], null);
  assert.deepEqual(started, ["0", "1", "2", "3", "199", "180"]);
});

test("清空缓存后迟到的旧请求不能覆盖新路径，失败可以重试", async () => {
  let finish;
  const old = fetchRemoteCover("same", () => new Promise(resolve => { finish = resolve; }));
  clearRemoteCoverCache();
  assert.equal(await old, null);
  assert.equal(await fetchRemoteCover("same", async () => { throw new Error(); }), null);
  await fetchRemoteCover("same", async () => "new.jpg");
  finish("old.jpg");
  await Promise.resolve();
  assert.equal(getCachedRemoteCover("same"), "new.jpg");
  clearRemoteCoverCache();
});

test("歌单缓存限制非活跃条目数量，保留当前页和最近访问明细", () => {
  const lists = [200, 200, 200, 200, 200, 2500, 5000].map((n, id) => ({
    id, entries: Array(n).fill({}), entriesLoaded: true, entryCount: n,
  }));
  lists.forEach(p => touchEntries(p.entries));
  touchEntries(lists[0].entries);
  const kept = trimPlaylistEntries(lists, 6);
  assert.deepEqual(kept.map(p => p.entries.length), [200, 0, 200, 200, 200, 0, 5000]);
  assert.equal(kept[1].entriesLoaded, false);
  assert.equal(kept[1].entryCount, 200);
  assert.equal(kept[6], lists[6]);
  const many = [0, 1, 2].map(id => ({ id, entriesLoaded: true, entries: Array(900).fill({}) }));
  many.forEach(p => touchEntries(p.entries));
  assert.deepEqual(trimPlaylistEntries(many, null).map(p => p.entries.length), [0, 900, 900]);
});
