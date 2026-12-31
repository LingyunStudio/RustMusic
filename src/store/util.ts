//! store 内部共享的小工具（无领域归属）。
import { api } from "../api";
import {
  loadDesktopLyricsColors,
  loadDesktopLyricsSubScale,
  type DesktopLyricsColors,
} from "../theme";
import type { Store } from "./contract";
import { syncMenubarLyrics } from "./menubar";

/** 结构深度比较（挂起恢复/定时刷新用）：替代 JSON.stringify，零大字符串分配，遇首个差异立刻短路返回 */
export function jsonEq(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonEq(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  const bk = Object.keys(bo);
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    const k = ak[i];
    if (!Object.prototype.hasOwnProperty.call(bo, k) || !jsonEq(ao[k], bo[k])) {
      return false;
    }
  }
  return true;
}

/** 同步歌词/曲目/配色/偏移到 Rust 托管态（dlyrics_set_state）。
 *  进度帧（250ms）现已交由 Rust monitor 线程直接 emit_to("desktop-lyrics", "dlyrics://pos") 驱动，
 *  此处仅在歌词行、标题、歌手、偏移或颜色变化时推送一次，零高频序列化压力；
 *  且即使当前未开启桌面歌词也会写入 Rust 托管态，托盘里随时开启都能立刻显示歌词。 */
let lastPushedLines: unknown = undefined;
let lastMetaKey = "";
export async function pushDesktopLyrics(
  s: Pick<
    Store,
    | "lyrics"
    | "lyricsLoading"
    | "pos"
    | "dur"
    | "playing"
    | "current"
    | "desktopLyricsOn"
    | "speed"
    | "lyricOffsetMs"
  > & {
    dlyricsColors?: DesktopLyricsColors;
    dlyricsSubScale?: number;
    lyricsShowTrans?: boolean;
  }
) {
  syncMenubarLyrics(s);
  try {
    const lines = s.lyrics?.lines ?? null;
    const synced = s.lyrics?.synced ?? false;
    const title = s.current?.title ?? "";
    const artist = s.current?.artist ?? "";
    const lyricOffsetMs = s.lyricOffsetMs ?? 0;
    const colors = s.dlyricsColors ?? loadDesktopLyricsColors();
    const subScale = s.dlyricsSubScale ?? loadDesktopLyricsSubScale();
    const linesChanged = lines !== lastPushedLines;
    const showTrans = s.lyricsShowTrans !== false;
    const metaKey = `${s.lyricsLoading}|${showTrans}|${s.playing ? 'playing' : s.pos}|${synced ? 1 : 0}|${title}|${artist}|${lyricOffsetMs}|${colors.sung}|${colors.unsung}|${colors.next}|${subScale}`;
    if (!linesChanged && metaKey === lastMetaKey) return;
    lastPushedLines = lines;
    lastMetaKey = metaKey;
    await api.dlyricsSetState({
      ...(linesChanged ? { lines } : {}),
      synced, showTrans, lyricsLoading: s.lyricsLoading,
      pos: s.pos, playing: s.playing, dur: s.dur, speed: s.speed,
      lyricOffsetMs,
      title,
      artist,
      album: s.current?.album ?? "",
      cover: s.current?.cover ?? "",
      colors,
      subScale,
    });
  } catch {
    // 忽略
  }
}

/** 桌面歌词窗口就绪/新开后强制下一帧携带完整歌词 */
export function resetDesktopLyricsFrame() {
  lastPushedLines = undefined;
  lastMetaKey = "";
}

/** 场景切换内存回收（防抖 + 20s 前台冷却）：从高内存场景切回轻场景后延迟触发一次
 *  工作集裁剪，配合后端缓存 PID 列表避免频繁切换视图造成缺页与进程枚举开销 */
let trimTimer: ReturnType<typeof setTimeout> | null = null;
let lastTrimIssuedAt = -Infinity;
export function scheduleMemoryTrim(delayMs = 1400) {
  if (trimTimer) clearTimeout(trimTimer);
  trimTimer = setTimeout(() => {
    trimTimer = null;
    const now = performance.now();
    if (now - lastTrimIssuedAt < 18_000) return;
    lastTrimIssuedAt = now;
    void api.trimMemory().catch(() => {});
  }, delayMs);
}
