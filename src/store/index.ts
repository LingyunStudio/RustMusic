//! 全局状态入口：按领域组合各 slice 并统一暴露公共工具（视图层不再穿透引用内部文件）。
import { create } from "zustand";
import type { Store } from "./contract";
import { createLibrarySlice } from "./librarySlice";
import { createOnlineSlice } from "./online";
import { createPlayerSlice } from "./player";
import { createPlaylistSlice } from "./playlistSlice";
import { createSettingsSlice } from "./settingsSlice";
import { createUiSlice } from "./ui";

export type { Store } from "./contract";
export { getMenubarLyricsColor, setMenubarLyricsColor } from "./menubar";
export {
  getTaskbarLyricsAlign,
  getTaskbarLyricsColor,
  getTaskbarLyricsDisplay,
  setTaskbarLyricsAlign,
  setTaskbarLyricsColor,
  setTaskbarLyricsDisplay,
  type TaskbarLyricsAlign,
} from "./taskbar";
export { capOnlineCache, pinnedIdsOf } from "./onlineCache";
export { scheduleMemoryTrim } from "./util";

export const useStore = create<Store>()((...a) => ({
  ...createUiSlice(...a),
  ...createLibrarySlice(...a),
  ...createPlaylistSlice(...a),
  ...createPlayerSlice(...a),
  ...createOnlineSlice(...a),
  ...createSettingsSlice(...a),
}));
