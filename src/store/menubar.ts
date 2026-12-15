//! 菜单栏歌词（Linux / GNOME 顶栏）。
//! 当前歌词行文本经 dlyrics_menubar_line 写入会话运行时文件
//!（$XDG_RUNTIME_DIR/rustmusic-menubar.json），GNOME Shell 扩展
//!（rustmusic-lyrics@lingyunstudio，应用内可一键安装）每 400ms 轮询显示。
//! 与悬浮歌词窗口相互独立：悬浮窗未开时也可单独工作。
import { api } from "../api";
import { resolveCurrentLyricText } from "../utils/lyrics";
import type { Store } from "./contract";

const LS_KEY = "rustmusic.dlyricsMenubar";
const LS_KEY_COLOR = "rustmusic.dlyricsMenubarColor";

let enabled = false;
let color = ""; // 空 = 顶栏主题默认色
let lastText: string | null = null; // null = 尚未写过（下次必写）
let heartbeat: ReturnType<typeof setInterval> | null = null;

/** 状态帧同步：文本变化才落盘（250ms 一帧，仅行切换时产生 IPC） */
export function syncMenubarLyrics(
  s: Pick<Store, "lyrics" | "pos" | "current"> & { lyricOffsetMs?: number }
) {
  if (!enabled) return;
  const text = resolveCurrentLyricText(s);
  if (text === lastText) return;
  lastText = text;
  void api.dlyricsMenubarLine(text, color).catch(() => {});
}

/** 歌词颜色（空 = 顶栏主题默认）：改后 lastText 置空，≤250ms 或一次心跳内生效 */
export function setMenubarLyricsColor(c: string) {
  color = c.trim();
  try {
    localStorage.setItem(LS_KEY_COLOR, color);
  } catch {
    // localStorage 不可用：仅本次会话生效
  }
  lastText = null;
}

export function getMenubarLyricsColor(): string {
  return color;
}

/** 开关（含持久化）。开启时启动 5s 心跳：扩展 15s 收不到更新即隐藏，
 *  应用退出/崩溃后顶栏不残留过期歌词 */
export function setMenubarLyricsEnabled(on: boolean) {
  enabled = on;
  try {
    localStorage.setItem(LS_KEY, on ? "1" : "0");
  } catch {
    // 隐私模式等 localStorage 不可用：仅本次会话生效
  }
  if (on) {
    lastText = null;
    if (heartbeat == null) {
      heartbeat = setInterval(() => {
        if (lastText != null) void api.dlyricsMenubarLine(lastText, color).catch(() => {});
      }, 5000);
    }
  } else if (heartbeat != null) {
    clearInterval(heartbeat);
    heartbeat = null;
    lastText = null;
    void api.dlyricsMenubarLine("", color).catch(() => {});
  }
}

/** 应用启动恢复上次开关状态与颜色；返回状态供 store 同步 UI */
export function initMenubarLyrics(): boolean {
  color = localStorage.getItem(LS_KEY_COLOR) ?? "";
  const on = localStorage.getItem(LS_KEY) === "1";
  if (on) setMenubarLyricsEnabled(true);
  return on;
}
