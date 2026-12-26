import assert from "node:assert/strict";
import test from "node:test";
import { lyricSizing } from "../src/desktop-lyrics/sizing.ts";

test("等比例改变窗口尺寸时主行、副行、曲名同步缩放", () => {
  const base = lyricSizing(800, 112, 20);
  for (const ratio of [1, 1.25, 1.5, 2, 2.5]) {
    const current = lyricSizing(800 * ratio, 112 * ratio, 20);
    for (const font of ["mainFont", "nextFont", "headerFont"]) {
      assert.equal(current[font], base[font] * ratio);
    }
  }
});

test("跨越副行和工具栏断点时不反向缩字，着色行预留足够高度", () => {
  for (const width of [224, 299, 300, 480, 800, 1600]) {
    let prev = 0;
    for (let h = 64; h <= 220; h++) {
      const { compact, smallControls, mainFont, nextFont } = lyricSizing(width, h, 20);
      assert.ok(mainFont >= prev);
      assert.equal(compact, h < 84);
      const used = (smallControls ? 40 : 47) + mainFont * 1.25 + (compact ? 0 : nextFont * 1.2 + 2);
      assert.ok(used <= h + 0.01, `${width}×${h}`);
      prev = mainFont;
    }
  }
});
