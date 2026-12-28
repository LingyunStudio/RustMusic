import test from "node:test";
import assert from "node:assert/strict";
import { lyricLayout } from "../src/desktop-lyrics/layout.ts";

test("最小高度留出控制区，双行歌词不会撑出窗口，长句缩小", () => {
  for (const width of [256, 760, 1920]) {
    for (const height of [72, 93, 94, 118, 150]) {
      const layout = lyricLayout(width, height);
      const heightUsed = layout.primary(6) * 1.25 + (layout.showSecond ? layout.secondary(6) * 1.2 + 2 : 0);
      assert.ok(heightUsed <= height - 44);
      assert.equal(layout.showSecond, height >= 94);
      assert.ok(layout.primary(width / 5) < layout.primary(6));
    }
  }
});
