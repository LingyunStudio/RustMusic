import assert from "node:assert/strict";
import test from "node:test";
import { applySkinColors, loadSkinColors, saveSkinColors } from "../src/skins/colors.ts";
import { applySkinOpacityVars } from "../src/skins/custom.ts";

const values = new Map();
const dataset = {};
globalThis.document = { documentElement: { dataset, style: {
  setProperty: (key, value) => values.set(key, value),
  removeProperty: (key) => values.delete(key),
} } };
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};

test("壁纸保持原默认亮度，最大值完整显示原图", () => {
  for (const [setting, image, scrim] of [[70, 0.754, 1], [85, 0.877, 0.5], [100, 1, 0]]) {
    applySkinOpacityVars(setting);
    assert.equal(Number(values.get("--skin-img-opacity")), image);
    assert.equal(Number(values.get("--skin-scrim-opacity")), scrim);
  }
});

test("内容背景独立调节，关闭壁纸不丢失各区域的配色", () => {
  const colors = { surface: "#111222", opacity: 0, brand: "#abc123", content: "#deadbe", menu: "#345678" };
  saveSkinColors(colors);
  assert.equal(values.get("--skin-surface"), "#11122200");
  applySkinOpacityVars(70);
  assert.equal(values.get("--skin-surface"), "#11122200");
  applySkinColors({});
  assert.equal(dataset.skinColors, undefined);
  assert.equal(values.has("--skin-menu"), false);
  assert.deepEqual(loadSkinColors(), colors);
  applySkinColors({ ...loadSkinColors(), opacity: 100 });
  assert.equal(values.get("--skin-surface"), "#111222ff");
  for (const key of ["brand", "content", "menu"]) assert.equal(values.get(`--skin-${key}`), colors[key]);
});

test("忽略损坏的颜色值并限制不透明度", () => {
  storage.set("rustmusic.skin.colors", '{"version":2,"surface":"#0077ff","opacity":110,"menu":"#12","brand":123}');
  assert.deepEqual(loadSkinColors(), { surface: "#0077ff", opacity: 100 });
  storage.set("rustmusic.skin.colors", "{");
  assert.deepEqual(loadSkinColors(), {});
});

test("旧配色迁移后，控制条可单独修改、清空和重载", () => {
  const old = { surface: "#113388", opacity: 0, content: "#ccffaa" };
  storage.set("rustmusic.skin.colors", JSON.stringify(old));
  assert.deepEqual(loadSkinColors(), {
    ...old, playerSurface: old.surface, playerOpacity: 0, playerText: old.content,
  });
  saveSkinColors({ ...old, playerSurface: "#fff1de", playerOpacity: 100, playerText: "#221155" });
  assert.equal(values.get("--skin-surface"), "#11338800");
  assert.equal(values.get("--skin-content"), "#ccffaa");
  assert.equal(values.get("--skin-player-surface"), "#fff1deff");
  assert.equal(values.get("--skin-player-text"), "#221155");
  saveSkinColors(old);
  assert.deepEqual(loadSkinColors(), old);
  assert.equal(values.has("--skin-player-text"), false);
  assert.equal(values.has("--skin-player-surface"), false);
});
