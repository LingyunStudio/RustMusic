//! 媒体库域：曲目/文件夹/在线音源列表数据与刷新、扫描、喜欢（本地曲目）。
import type { StateCreator } from "zustand";
import { api } from "../api";
import { tr } from "../i18n";
import { normalizeDirPath } from "../utils/libraryFolders";
import type { Store } from "./contract";
import { clearColdRestoredSession } from "./playSession";
import { jsonEq, pushDesktopLyrics } from "./util";

type Fields = Pick<
  Store,
  | "tracks"
  | "folders"
  | "sources"
  | "refreshTracks"
  | "refreshFolders"
  | "refreshSources"
  | "addFolderByDialog"
  | "removeFolder"
  | "rescan"
  | "deleteTrack"
  | "deleteTracks"
  | "addSource"
  | "deleteSource"
  | "addBilibili"
  | "toggleLike"
>;

export const createLibrarySlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  tracks: [],
  folders: [],
  sources: [],
  // ---------- 数据刷新 ----------

  async refreshTracks() {
    try {
      const tracks = await api.listTracks();
      // 数据未变化时保持旧引用（挂起恢复的刷新不该引起整页重渲染闪烁）
      if (!jsonEq(tracks, get().tracks)) set({ tracks });
    } catch {}
  },

  async refreshFolders() {
    try {
      const folders = await api.listFolders();
      if (!jsonEq(folders, get().folders)) set({ folders });
    } catch {}
  },

  async refreshSources() {
    try {
      set({ sources: await api.listSources() });
    } catch {}
  },
  toggleLike(id) {
    const t = get().tracks.find((x) => x.id === id);
    if (!t) return;
    const liked = !t.liked;
    const prevLikedAt = t.likedAt;
    const nextLikedAt = liked ? Math.floor(Date.now() / 1000) : 0;
    const apply = (v: boolean, at: number) =>
      set((s) => ({
        tracks: s.tracks.map((x) => (x.id === id ? { ...x, liked: v, likedAt: at } : x)),
        current:
          s.current && s.current.id === id ? { ...s.current, liked: v } : s.current,
      }));
    apply(liked, nextLikedAt);
    api.likeTrack(id, liked).catch(() => {
      // 失败回滚，避免 UI 与数据库状态不一致（重启后状态跳回）
      apply(!liked, prevLikedAt);
      get().toast(tr("喜欢状态同步失败", "Failed to sync favorite state"), "error");
    });
  },
  // ---------- 媒体库 ----------

  async addFolderByDialog() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: true,
        multiple: false,
        title: tr("选择音乐文件夹", "Select Music Folder"),
      });
      if (!selected || typeof selected !== "string") return;
      await api.addFolder(selected);
      await get().refreshFolders();
      get().toast(tr("文件夹已添加，正在扫描…", "Folder added, scanning…"), "success");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async removeFolder(id) {
    try {
      const target = get().folders.find((f) => f.id === id);
      await api.removeFolder(id);
      await get().refreshFolders();
      // 若当前资料库记忆的目录筛选位于已移除的监控目录下，复位为全部歌曲
      const curKey = get().libraryFolderKey;
      if (target && curKey) {
        const removedKey = normalizeDirPath(target.path);
        const prefix = removedKey.endsWith("/") ? removedKey : `${removedKey}/`;
        if (curKey === removedKey || curKey.startsWith(prefix)) {
          get().setLibraryFolderKey(null);
        }
      }
      get().toast(tr("文件夹已移除，正在重新扫描…", "Folder removed, rescanning…"), "info");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  rescan() {
    api.rescan().catch((e) => get().toast(String(e), "error"));
  },

  async deleteTrack(id) {
    await get().deleteTracks([id]);
  },

  async deleteTracks(ids) {
    try {
      if (!ids.length) return;
      const before = get();
      const deleted = new Set(await api.deleteTracks(ids));
      const s = get();
      const remap = new Map<number, number>();
      const queue = s.queue.filter((q, i) => {
        if (q.kind === "track" && deleted.has(q.id)) return false;
        remap.set(i, remap.size);
        return true;
      });
      const removed = s.current?.kind === "track" && s.current.id != null && deleted.has(s.current.id);
      const survivingBefore = [...remap.keys()].filter(i => i < s.qIndex).length;
      const qIndex = s.qIndex < 0 ? -1 : remap.get(s.qIndex) ?? Math.min(survivingBefore, queue.length - 1);
      const mapIndices = (arr: number[]) => arr.filter(i => remap.has(i)).map(i => remap.get(i)!);
      const upcoming = [...remap.keys()].filter(i => i > s.qIndex && i <= s.qIndex + s.upNextCount);
      const cancelled = s.loadingTrack?.kind === "track" && deleted.has(s.loadingTrack.id);
      if (cancelled) void api.stop(!!s.current && !removed).catch(() => {});
      if (removed || cancelled) clearColdRestoredSession();
      set({
        tracks: s.tracks.filter(t => !deleted.has(t.id)),
        queue, qIndex,
        ...(cancelled ? { loadingTrack: null } : {}),
        history: mapIndices(s.history),
        shuffleOrder: mapIndices(s.shuffleOrder),
        upNextCount: Math.max(0, upcoming.length - (removed ? 1 : 0)),
        ...(removed ? { current: null, playing: false, pos: 0, dur: 0, scrubbing: false, queueFinished: false, playingSourceId: null, lyrics: null, lyricsFor: null, lyricsLoading: false } : {}),
      });
      if (removed) {
        void pushDesktopLyrics(get());
        if (queue.length && before.playing && before.current?.id === s.current?.id) get().playQueueIndex(qIndex);
      }
      get().refreshPlaylists().catch(() => {});
      const failed = new Set(ids).size - deleted.size;
      get().toast(failed
        ? tr(`已删除 ${deleted.size} 首，${failed} 首未删除`, `Deleted ${deleted.size}, skipped ${failed}`)
        : tr(`已从硬盘删除 ${deleted.size} 首歌曲`, `Deleted ${deleted.size} tracks from disk`),
        failed ? "error" : "success");
    } catch (e) {
      get().toast(tr(`删除失败：${e}`, `Delete failed: ${e}`), "error");
    }
  },

  async addSource(url, title) {
    try {
      await api.addSource(url, title);
      await get().refreshSources();
      get().toast(tr("音源已添加", "Source added"), "success");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async deleteSource(id) {
    try {
      await api.deleteSource(id);
      await get().refreshSources();
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  /** 解析 B 站视频加入在线音源列表（多P视频每个分P各加一条） */
  async addBilibili(input: string) {
    try {
      const n = await api.bilibiliAdd(input);
      await get().refreshSources();
      if (n > 0) {
        get().toast(
          n > 1
            ? tr(`已解析并添加 ${n} 个分P`, `Parsed and added ${n} parts`)
            : tr("已添加 B 站视频音频", "Added Bilibili video audio"),
          "success"
        );
      } else {
        get().toast(tr("该视频已在在线音源列表中", "Video already exists in online sources"), "info");
      }
    } catch (e) {
      get().toast(String(e), "error");
    }
  },
});
