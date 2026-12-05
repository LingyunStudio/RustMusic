//! store 内部共享的小工具（无领域归属）。
import { loadDesktopLyricsColors, type DesktopLyricsColors } from "../theme";
import type { Store } from "./contract";
import { syncMenubarLyrics } from "./menubar";
import { syncTaskbarLyrics } from "./taskbar";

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

/** 推一帧歌词/进度给桌面歌词窗口（事件式，窗口不存在时 emit 静默无副作用）。
 *  歌词行数组只在变化时随帧携带（逐字歌词可达几十 KB，250ms 一帧全量序列化
 *  是持续的 GC 压力）；歌词窗口对缺失的 lines 字段沿用上一次的值。
 *  菜单栏歌词（Linux）与任务栏歌词（Windows）吃同一批状态帧：
 *  行变化才 IPC，与悬浮窗独立。 */
let lastPushedLines: unknown = undefined; // undefined = 尚未推过（下次必带 lines）
let cachedEmit: typeof import("@tauri-apps/api/event").emit | null = null;
export async function pushDesktopLyrics(
  s: Pick<
    Store,
    | "lyrics"
    | "pos"
    | "dur"
    | "playing"
    | "current"
    | "desktopLyricsOn"
    | "speed"
    | "lyricOffsetMs"
  > & { dlyricsColors?: DesktopLyricsColors }
) {
  syncMenubarLyrics(s);
  syncTaskbarLyrics(s);
  if (!s.desktopLyricsOn) return;
  try {
    const lines = s.lyrics?.lines ?? null;
    const includeLines = lines !== lastPushedLines;
    lastPushedLines = lines;
    if (!cachedEmit) {
      const mod = await import("@tauri-apps/api/event");
      cachedEmit = mod.emit;
    }
    cachedEmit(
      "dlyrics://push",
      {
        ...(includeLines ? { lines } : {}),
        synced: s.lyrics?.synced ?? false,
        pos: s.pos,
        dur: s.dur,
        playing: s.playing,
        speed: s.speed ?? 1,
        lyricOffsetMs: s.lyricOffsetMs ?? 0,
        title: s.current?.title ?? "",
        artist: s.current?.artist ?? "",
        colors: s.dlyricsColors ?? loadDesktopLyricsColors(),
      } as Record<string, unknown>
    );
  } catch {
    // 桌面歌词窗口未开/已关：忽略
  }
}

/** 桌面歌词窗口就绪/新开后强制下一帧携带完整歌词 */
export function resetDesktopLyricsFrame() {
  lastPushedLines = undefined;
}
