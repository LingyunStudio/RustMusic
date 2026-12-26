//! 任务栏歌词（Windows）：当前歌词行显示在任务栏托盘折叠图标左侧，
//! Rust 侧嵌入任务栏的原生图层窗口渲染（taskbar_lyric 模块）。
//! 与菜单栏歌词（Linux）/悬浮歌词窗口相互独立，可单独开启。
//! 窗口常驻本进程：应用退出即销毁，无需菜单栏方案的心跳/过期协议。
import { api } from "../api";
import { PLATFORM } from "../platform";
import { resolveCurrentLyricText } from "../utils/lyrics";
import type { Store } from "./contract";

const LS_KEY = "rustmusic.dlyricsTaskbar";
const LS_KEY_COLOR = "rustmusic.dlyricsTaskbarColor";
const LS_KEY_DISPLAY = "rustmusic.dlyricsTaskbarDisplay";

let enabled = false;
let color = ""; // 空 = 默认色（Rust 侧随任务栏深浅取黑/白）
let display = "all"; // "all" = 全部显示器；其它 = 显示器设备名
let lastText: string | null = null; // null = 尚未写过（下次必写）
let lastLyrics: unknown = null; // 歌词对象身份（变化时整包推行）
let lastOffset = 0;

/** 状态帧同步：歌词对象变化时整包推行（Rust monitor 按位置自动推进，
 *  挂起期间前端停摆也能继续更新）；当前行仅在开启/换词瞬间即时推一次 */
export function syncTaskbarLyrics(
  s: Pick<Store, "lyrics" | "pos" | "current"> & { lyricOffsetMs?: number }
) {
  // 应用图标的窗口缩略图也需要时间轴，与嵌入歌词开关无关。
  if (PLATFORM !== "windows") return;
  const offset = s.lyricOffsetMs ?? 0;
  if (s.lyrics !== lastLyrics || offset !== lastOffset) {
    lastLyrics = s.lyrics;
    lastOffset = offset;
    // 保留原始逐字时间，让后端统一偏移播放位置，避免提前播放时截掉首句。
    const lines = s.lyrics?.synced ? s.lyrics.lines : [];
    void api.dlyricsTaskbarSetLines(lines, offset).catch(() => {});
    lastText = null; // 行数据已换，下面的当前行推送立即生效
  }
  if (!enabled) return;
  const text = resolveCurrentLyricText(s);
  if (text === lastText) return;
  lastText = text;
  void api.dlyricsTaskbarLine(text, color).catch(() => {});
}

/** 歌词颜色（空 = 默认随任务栏深浅）：独立命令即时生效，当前行由
 *  monitor 按存储色重渲染（ULW 每次渲染都读最新色） */
export function setTaskbarLyricsColor(c: string) {
  color = c.trim();
  try {
    localStorage.setItem(LS_KEY_COLOR, color);
  } catch {
    // localStorage 不可用：仅本次会话生效
  }
  lastText = null;
  void api.dlyricsTaskbarColor(color).catch(() => {});
}

export function getTaskbarLyricsColor(): string {
  return color;
}

/** 显示范围（"all" = 全部显示器）：切换后 ≤200ms 内生效（定时器兜底重建窗口） */
export function setTaskbarLyricsDisplay(d: string) {
  display = d.trim() || "all";
  try {
    localStorage.setItem(LS_KEY_DISPLAY, display);
  } catch {
    // localStorage 不可用：仅本次会话生效
  }
  void api.taskbarLyricsSetDisplay(display).catch(() => {});
}

export function getTaskbarLyricsDisplay(): string {
  return display;
}

/** 开关（含持久化）。关闭时立即清空显示，窗口由 Rust 侧销毁 */
export async function setTaskbarLyricsEnabled(on: boolean) {
  await api.taskbarLyricsSetEnabled(on);
  enabled = on;
  try {
    localStorage.setItem(LS_KEY, on ? "1" : "0");
  } catch {
    // 隐私模式等 localStorage 不可用：仅本次会话生效
  }
  lastText = null;
}

/** 应用启动恢复上次开关状态与颜色；返回状态供 store 同步 UI */
export function initTaskbarLyrics(): boolean {
  color = localStorage.getItem(LS_KEY_COLOR) ?? "";
  display = localStorage.getItem(LS_KEY_DISPLAY) || "all";
  void api.taskbarLyricsSetDisplay(display).catch(() => {});
  if (color) void api.dlyricsTaskbarColor(color).catch(() => {});
  const on = localStorage.getItem(LS_KEY) === "1";
  if (on) void setTaskbarLyricsEnabled(true).catch(() => {});
  return on;
}
