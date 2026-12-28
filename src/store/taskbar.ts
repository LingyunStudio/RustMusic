//! Windows 任务栏与缩略图共用桌面歌词时间轴，前端只推送偏好和播放模式。
//! Rust 侧嵌入任务栏的原生图层窗口渲染（taskbar_lyric 模块）。
//! 与菜单栏歌词（Linux）/悬浮歌词窗口相互独立，可单独开启。
//! 窗口常驻本进程：应用退出即销毁，无需菜单栏方案的心跳/过期协议。
import { api } from "../api";

const LS_KEY = "rustmusic.dlyricsTaskbar";
const LS_KEY_COLOR = "rustmusic.dlyricsTaskbarColor";
const LS_KEY_DISPLAY = "rustmusic.dlyricsTaskbarDisplay";

let color = ""; // 空 = 默认色（Rust 侧随任务栏深浅取黑/白）
let display = "all"; // "all" = 全部显示器；其它 = 显示器设备名
/** 歌词颜色（空 = 默认随任务栏深浅）：独立命令即时生效，当前行由
 *  monitor 按存储色重渲染（ULW 每次渲染都读最新色） */
export function setTaskbarLyricsColor(c: string) {
  color = c.trim();
  try {
    localStorage.setItem(LS_KEY_COLOR, color);
  } catch {
    // localStorage 不可用：仅本次会话生效
  }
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
export async function setTaskbarLyricsEnabled(on: boolean, confirm = false) {
  await api.taskbarLyricsSetEnabled(on, confirm);
  try {
    localStorage.setItem(LS_KEY, on ? "1" : "0");
  } catch {
    // 隐私模式等 localStorage 不可用：仅本次会话生效
  }
}

/** 应用启动恢复上次开关状态与颜色；返回状态供 store 同步 UI */
export function initTaskbarLyrics(): boolean {
  color = localStorage.getItem(LS_KEY_COLOR) ?? "";
  display = localStorage.getItem(LS_KEY_DISPLAY) || "all";
  void api.taskbarLyricsSetDisplay(display).catch(() => {});
  if (color) void api.dlyricsTaskbarColor(color).catch(() => {});
  const on = localStorage.getItem(LS_KEY) === "1";
  if (on) void api.taskbarLyricsSetEnabled(true).catch(() => {});
  return on;
}
