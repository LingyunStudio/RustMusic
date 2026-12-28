import test from "node:test";
import assert from "node:assert/strict";
import { parsePalette, applyPalette } from "../src/skins/palette.ts";

test("配色校验只接受十六进制颜色，限制透明度，保留 0%", () => {
  assert.deepEqual(parsePalette(null), { content: {}, player: {} });
  assert.deepEqual(parsePalette({
    content: { opacity: -1, ink: "bad", fill: "#ffeedd" },
    player: { opacity: 300, ink: "#AABBCC" },
    brand: "var(--invalid)", navigation: "#112233",
  }), {
    content: { opacity: 0, fill: "#ffeedd" }, player: { opacity: 100, ink: "#AABBCC" }, navigation: "#112233",
  });
});

test("按区重置时移除主题覆盖，保留其它区域", () => {
  const values = new Map();
  const active = new Set();
  globalThis.document = {
    documentElement: {
      toggleAttribute: (key, yes) => yes ? active.add(key) : active.delete(key),
      style: { setProperty: (k, v) => values.set(k, v), removeProperty: k => values.delete(k) },
    },
  };
  try {
    const player = { opacity: 0, ink: "#123456" };
    applyPalette({ content: { fill: "#ff0000" }, player });
    assert.ok(active.has("data-content-surface"));
    applyPalette({ content: {}, player });
    assert.ok(!active.has("data-content-surface"));
    assert.ok(!values.has("--content-surface"));
    assert.ok(active.has("data-player-clear"));
    assert.match(values.get("--player-surface"), / 0%, transparent/);
    assert.equal(values.get("--player-text"), "#123456");
    applyPalette(parsePalette(null));
    assert.equal(values.size, 0);
    assert.equal(active.size, 0);
  } finally { delete globalThis.document; }
});
