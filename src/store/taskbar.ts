//! Windows 任务栏与缩略图共用桌面歌词时间轴，前端只推送偏好和播放模式。
//! Rust 侧嵌入任务栏的原生图层窗口渲染（taskbar_lyric 模块）。
//! 与菜单栏歌词（Linux）/悬浮歌词窗口相互独立，可单独开启。
//! 窗口常驻本进程：应用退出即销毁，无需菜单栏方案的心跳/过期协议。
import { api } from "../api";

const LS_KEY = "rustmusic.dlyricsTaskbar";
const LS_KEY_COLOR = "rustmusic.dlyricsTaskbarColor";
const LS_KEY_DISPLAY = "rustmusic.dlyricsTaskbarDisplay";
const LS_KEY_ALIGN = "rustmusic.dlyricsTaskbarAlign";

export type TaskbarLyricsAlign = "left" | "center" | "right";

let color = ""; // 空 = 默认色（Rust 侧随任务栏深浅取黑/白）
let display = "all"; // "all" = 全部显示器；其它 = 显示器设备名
let align: TaskbarLyricsAlign = "right"; // 默认右对齐，贴合右侧托盘区域消除空白间隙

function normalizeAlign(raw: string | null | undefined): TaskbarLyricsAlign {
  return raw === "left" || raw === "center" || raw === "right" ? raw : "right";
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

/** 任务栏歌词对齐方式（默认右对齐） */
export function setTaskbarLyricsAlign(next: TaskbarLyricsAlign) {
  align = normalizeAlign(next);
  try {
    localStorage.setItem(LS_KEY_ALIGN, align);
  } catch {
    // localStorage 不可用：仅本次会话生效
  }
  void api.taskbarLyricsSetAlign(align).catch(() => {});
}

export function getTaskbarLyricsAlign(): TaskbarLyricsAlign {
  return align;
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

/** 应用启动恢复上次开关状态、对齐方式与显示范围；配色跟随桌面歌词配色统一由 pushDesktopLyrics 推送 */
export function initTaskbarLyrics(): boolean {
  display = localStorage.getItem(LS_KEY_DISPLAY) || "all";
  align = normalizeAlign(localStorage.getItem(LS_KEY_ALIGN));
  void api.taskbarLyricsSetDisplay(display).catch(() => {});
  void api.taskbarLyricsSetAlign(align).catch(() => {});
  const on = localStorage.getItem(LS_KEY) === "1";
  if (on) void api.taskbarLyricsSetEnabled(true).catch(() => {});
  return on;
}
