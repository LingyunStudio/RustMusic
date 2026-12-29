import test from "node:test";
import assert from "node:assert/strict";
import { lyricLayout } from "../src/desktop-lyrics/layout.ts";

test("最小高度留出控制区，双行歌词不会撑出窗口，长句缩小", () => {
  for (const width of [256, 359, 760, 860, 1920]) {
    for (const height of [72, 93, 94, 106, 107, 118, 150, 345]) {
      const layout = lyricLayout(width, height);
      const heightUsed = layout.primary(6) * 1.25 + (layout.showSecond ? layout.secondary(6) * 1.2 + 2 : 0);
      assert.ok(heightUsed + layout.chrome <= height - 2, `${width}×${height}`);
      assert.equal(layout.showSecond, height >= 94);
      assert.ok(layout.primary(width / 5) < layout.primary(6));
    }
  }
});

test("恢复大窗口时短句背景只包住工具栏和歌词", () => {
  const layout = lyricLayout(860, 345);
  const panel = layout.chrome + 1.25 * layout.primary(22) + 1.2 * layout.secondary(12) + 2;
  assert.ok(panel < 136);
});

test("下一句字号支持从默认比例调至与正在播放的主行等大且不溢出窗口", () => {
  for (const ratio of [0.58, 0.75, 0.9, 1.0]) {
    for (const [width, height] of [[360, 118], [760, 118], [760, 150], [1200, 220]]) {
      const layout = lyricLayout(width, height, ratio);
      const heightUsed = layout.primary(8) * 1.25 + (layout.showSecond ? layout.secondary(8) * 1.2 + 2 : 0);
      assert.ok(heightUsed + layout.chrome <= height - 2, `ratio=${ratio} ${width}×${height}`);
      if (ratio === 1.0) {
        assert.equal(layout.secondary(10), layout.primary(10));
      }
    }
  }
});
