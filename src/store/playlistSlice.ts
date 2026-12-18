//! 播放列表域：歌单增删改、条目管理（本地 + 在线）、手动排序持久化。
import type { StateCreator } from "zustand";
import { api } from "../api";
import { tr } from "../i18n";
import type { ListSortPref, PinnedFolder, SortableList, SortKey } from "../types";
import { dirBaseName, isTrackInFolder, normalizeDirPath } from "../utils/libraryFolders";
import type { Store } from "./contract";
import { jsonEq } from "./util";
import { trimPlaylistEntries, touchEntries } from "./playlistCache";

const LIST_SORT_STORAGE_KEY = "rustmusic.listSort";
const PINNED_FOLDERS_STORAGE_KEY = "rustmusic.pinnedFolders";
const VALID_SORT_KEYS: ReadonlySet<SortKey> = new Set([
  "manual",
  "added",
  "title",
  "artist",
  "album",
  "duration",
]);
const DEFAULT_LIST_SORT: ListSortPref = { key: "added", dir: -1 };

function normalizeListSortPref(raw: unknown): ListSortPref {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_LIST_SORT };
  const rec = raw as Record<string, unknown>;
  const key =
    typeof rec.key === "string" && VALID_SORT_KEYS.has(rec.key as SortKey)
      ? (rec.key as SortKey)
      : DEFAULT_LIST_SORT.key;
  const dir: 1 | -1 = rec.dir === 1 ? 1 : -1;
  return { key, dir };
}

function loadListSort(): Record<SortableList, ListSortPref> {
  try {
    const raw = localStorage.getItem(LIST_SORT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return {
        library: normalizeListSortPref(parsed?.library),
        liked: normalizeListSortPref(parsed?.liked),
      };
    }
  } catch {
    // 损坏或隐私模式不可用时回落默认排序
  }
  return {
    library: { ...DEFAULT_LIST_SORT },
    liked: { ...DEFAULT_LIST_SORT },
  };
}

function saveListSort(next: Record<SortableList, ListSortPref>) {
  try {
    localStorage.setItem(LIST_SORT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // localStorage 不可用时仅本次会话生效
  }
}

function loadPinnedFolders(): PinnedFolder[] {
  try {
    const raw = localStorage.getItem(PINNED_FOLDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: PinnedFolder[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const path = typeof item.path === "string" ? item.path.trim() : "";
      if (!path) continue;
      const key = normalizeDirPath(path);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const name =
        typeof item.name === "string" && item.name.trim()
          ? item.name.trim()
          : dirBaseName(path);
      out.push({ key, path, name });
    }
    return out;
  } catch {
    return [];
  }
}

function savePinnedFolders(list: PinnedFolder[]) {
  try {
    localStorage.setItem(PINNED_FOLDERS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // localStorage 不可用时仅本次会话生效
  }
}

type Fields = Pick<
  Store,
  | "playlists"
  | "manualOrder"
  | "manualOrderLoaded"
  | "listSort"
  | "setListSort"
  | "pinnedFolders"
  | "pinFolderToPlaylists"
  | "unpinFolderFromPlaylists"
  | "renamePinnedFolder"
  | "convertFolderToPlaylist"
  | "refreshPlaylists"
  | "ensurePlaylistEntries"
  | "createPlaylist"
  | "deletePlaylist"
  | "deletePlaylists"
  | "renamePlaylist"
  | "addToPlaylist"
  | "addTracksToPlaylist"
  | "exportPlaylistM3u"
  | "importPlaylistM3u"
  | "removeFromPlaylist"
  | "addOnlineToPlaylist"
  | "addOnlineTracksToPlaylist"
  | "removePlaylistEntryRow"
  | "removePlaylistEntryRows"
  | "rowKeyOf"
  | "loadManualOrder"
  | "saveManualOrder"
  | "reorderPlaylist"
  | "reorderPlaylists"
>;

export const createPlaylistSlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  playlists: [],
  /** 手动排序序号缓存：{ list → row_key → pos } */
  manualOrder: {},
  manualOrderLoaded: {},
  /** “资料库 / 我喜欢”各自独立的当前排序方式（跨页与重启持久化） */
  listSort: loadListSort(),
  setListSort(list, key, dir) {
    const next: Record<SortableList, ListSortPref> = {
      ...get().listSort,
      [list]: { key, dir },
    };
    set({ listSort: next });
    saveListSort(next);
  },
  /** 用户添加到侧边栏“播放列表”区的自定义本地目录 */
  pinnedFolders: loadPinnedFolders(),
  pinFolderToPlaylists(path, name) {
    const cleanPath = path.trim();
    const key = normalizeDirPath(cleanPath);
    if (!key) return;
    const prev = get().pinnedFolders;
    const exists = prev.find((f) => f.key === key);
    if (exists) {
      get().toast(
        tr(`目录「${exists.name}」已在播放列表区中`, `Folder "${exists.name}" is already in Playlists`),
        "info"
      );
      return;
    }
    const label = (name?.trim() || dirBaseName(cleanPath)) || cleanPath;
    const next = [...prev, { key, path: cleanPath, name: label }];
    set({ pinnedFolders: next });
    savePinnedFolders(next);
    get().toast(
      tr(`已将目录「${label}」添加到播放列表区`, `Added folder "${label}" to Playlists`),
      "success"
    );
  },
  unpinFolderFromPlaylists(key) {
    const prev = get().pinnedFolders;
    const target = prev.find((f) => f.key === key);
    if (!target) return;
    const next = prev.filter((f) => f.key !== key);
    set({ pinnedFolders: next });
    savePinnedFolders(next);
    if (get().view === "folder" && get().activeFolderKey === key) {
      set({ view: "library", activeFolderKey: "" });
    }
    get().toast(
      tr(`已从播放列表区移出「${target.name}」`, `Removed folder "${target.name}" from Playlists`),
      "info"
    );
  },
  renamePinnedFolder(key, name) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const next = get().pinnedFolders.map((f) =>
      f.key === key ? { ...f, name: trimmed } : f
    );
    set({ pinnedFolders: next });
    savePinnedFolders(next);
  },
  async convertFolderToPlaylist(path, name) {
    const key = normalizeDirPath(path);
    const ids = get()
      .tracks.filter((t) => !t.missing && isTrackInFolder(t.path, key))
      .map((t) => t.id);
    if (!ids.length) {
      get().toast(tr("该目录下暂无可添加的歌曲", "No tracks found in this folder"), "info");
      return;
    }
    const label = (name.trim() || dirBaseName(path)) || tr("目录歌单", "Folder Playlist");
    const pid = await get().createPlaylist(label);
    if (pid >= 0) {
      await get().addTracksToPlaylist(pid, ids);
    }
  },
  async refreshPlaylists() {
    try {
      const summaries = await api.listPlaylists();
      const activePid = get().view === "playlist" ? get().viewParam : null;
      let activeEntries: import("../types").PlaylistEntryMeta[] | null = null;
      if (activePid != null && summaries.some((p) => p.id === activePid)) {
        activeEntries = await api.getPlaylistEntries(activePid).catch(() => null);
      }
      const prevById = new Map(get().playlists.map((p) => [p.id, p] as const));
      const playlists = summaries.map((p) => {
        if (activePid === p.id && activeEntries != null) {
          return {
            ...p,
            entries: activeEntries,
            entryCount: activeEntries.length,
            entriesLoaded: true,
          };
        }
        const old = prevById.get(p.id);
        // 若此前已拉过明细且曲目总数未变化，保留本地缓存避免切页二次拉取
        if (old?.entriesLoaded && (old.entryCount ?? old.entries.length) === (p.entryCount ?? 0)) {
          return {
            ...p,
            entries: old.entries,
            entriesLoaded: true,
          };
        }
        return p;
      });
      const current = get();
      const keep = current.view === "playlist" ? current.viewParam : null;
      const trimmed = trimPlaylistEntries(playlists, keep);
      if (!jsonEq(trimmed, current.playlists)) set({ playlists: trimmed });
    } catch {}
  },

  async ensurePlaylistEntries(pid) {
    const cur = get().playlists.find((p) => p.id === pid);
    if (!cur) return [];
    if (cur.entriesLoaded) {
      touchEntries(cur.entries);
      const st = get();
      const trimmed = trimPlaylistEntries(st.playlists, st.view === "playlist" ? st.viewParam : null);
      if (trimmed !== st.playlists) set({ playlists: trimmed });
      return cur.entries;
    }
    try {
      const entries = await api.getPlaylistEntries(pid);
      touchEntries(entries);
      set((s) => {
        const updated = s.playlists.map((p) =>
          p.id === pid && !p.entriesLoaded
            ? { ...p, entries, entryCount: entries.length, entriesLoaded: true }
            : p
        );
        return { playlists: trimPlaylistEntries(updated, s.view === "playlist" ? s.viewParam : null) };
      });
      return entries;
    } catch {
      return cur.entries;
    }
  },
  // ---------- 播放列表 ----------

  async createPlaylist(name) {
    try {
      const id = await api.createPlaylist(name);
      await get().refreshPlaylists();
      get().toast(tr(`已创建播放列表「${name}」`, `Created playlist "${name}"`), "success");
      return id;
    } catch (e) {
      get().toast(String(e), "error");
      return -1;
    }
  },

  async deletePlaylist(id) {
    try {
      await api.deletePlaylist(id);
      await get().refreshPlaylists();
      if (get().view === "playlist" && get().viewParam === id) {
        set({ view: "library" });
      }
      get().toast(tr("播放列表已删除", "Playlist deleted"), "success");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async deletePlaylists(ids) {
    try {
      await api.deletePlaylists(ids);
      await get().refreshPlaylists();
      if (
        get().view === "playlist" &&
        get().viewParam != null &&
        ids.includes(get().viewParam as number)
      ) {
        set({ view: "library" });
      }
      get().toast(
        tr(`已删除 ${ids.length} 个播放列表`, `Deleted ${ids.length} playlist${ids.length === 1 ? "" : "s"}`),
        "success"
      );
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async renamePlaylist(id, name) {
    try {
      await api.renamePlaylist(id, name);
      await get().refreshPlaylists();
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async addToPlaylist(pid, tid) {
    try {
      await api.addToPlaylist(pid, tid);
      await get().refreshPlaylists();
      const pl = get().playlists.find((p) => p.id === pid);
      const plName = pl?.name ?? tr("播放列表", "Playlist");
      get().toast(tr(`已添加到「${plName}」`, `Added to "${plName}"`), "success");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async addTracksToPlaylist(pid, tids) {
    if (!tids.length) return;
    try {
      const added = await api.addTracksToPlaylist(pid, tids);
      await get().refreshPlaylists();
      const pl = get().playlists.find((p) => p.id === pid);
      const plName = pl?.name ?? tr("播放列表", "Playlist");
      get().toast(
        added > 0
          ? tr(`已添加 ${added} 首到「${plName}」`, `Added ${added} track${added === 1 ? "" : "s"} to "${plName}"`)
          : tr(`所选歌曲都已在「${plName}」中`, `Selected tracks are already in "${plName}"`),
        added > 0 ? "success" : "info"
      );
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async exportPlaylistM3u(pid, path) {
    try {
      const n = await api.exportPlaylistM3u(pid, path);
      get().toast(
        tr(`已导出 ${n} 条到 ${path}`, `Exported ${n} track${n === 1 ? "" : "s"} to ${path}`),
        "success"
      );
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async importPlaylistM3u(name, path) {
    try {
      const r = await api.importPlaylistM3u(name, path);
      await get().refreshPlaylists();
      get().toast(
        tr(
          `已导入「${name}」：${r.added} 首${r.skipped > 0 ? `（跳过 ${r.skipped} 条无效条目）` : ""}`,
          `Imported "${name}": ${r.added} track${r.added === 1 ? "" : "s"}${r.skipped > 0 ? ` (${r.skipped} invalid skipped)` : ""}`
        ),
        "success"
      );
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async removeFromPlaylist(pid, tid) {
    try {
      await api.removeFromPlaylist(pid, tid);
      await get().refreshPlaylists();
    } catch (e) {
      get().toast(String(e), "error");
    }
  },
  async addOnlineToPlaylist(pid, row) {
    try {
      const rid = String(row.id);
      let mediaMid = row.mediaMid ?? "";
      if (!mediaMid && row.kind === "qq") {
        mediaMid = get().qqCache[rid]?.mediaMid ?? "";
      } else if (!mediaMid && row.kind === "kugou") {
        const aa = get().kugouCache[rid]?.albumAudioId;
        if (aa) mediaMid = String(aa);
      }
      await api.addOnlineToPlaylist({
        playlistId: pid,
        kind: row.kind,
        rid,
        title: row.name,
        artist: row.artist,
        album: row.album,
        cover: row.cover,
        durationMs: row.durationMs,
        mediaMid,
        vip: row.vip ?? false,
      });
      await get().refreshPlaylists();
      const pl = get().playlists.find((p) => p.id === pid);
      const plName = pl?.name ?? tr("播放列表", "Playlist");
      get().toast(tr(`已添加到「${plName}」`, `Added to "${plName}"`), "success");
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async addOnlineTracksToPlaylist(pid, rows) {
    if (!rows.length) return;
    if (rows.length === 1) {
      await get().addOnlineToPlaylist(pid, rows[0]);
      return;
    }
    try {
      const st = get();
      const batch = rows.map((row) => {
        const rid = String(row.id);
        let mediaMid = row.mediaMid ?? "";
        if (!mediaMid && row.kind === "qq") {
          mediaMid = st.qqCache[rid]?.mediaMid ?? "";
        } else if (!mediaMid && row.kind === "kugou") {
          const aa = st.kugouCache[rid]?.albumAudioId;
          if (aa) mediaMid = String(aa);
        }
        return {
          kind: row.kind,
          rid,
          title: row.name,
          artist: row.artist,
          album: row.album,
          cover: row.cover,
          durationMs: row.durationMs,
          mediaMid,
          vip: row.vip ?? false,
        };
      });
      const added = await api.addOnlineTracksToPlaylist(pid, batch);
      // 强制失效目标歌单明细缓存并在需要时按需刷新
      set((s) => ({
        playlists: s.playlists.map((p) =>
          p.id === pid ? { ...p, entriesLoaded: false } : p
        ),
      }));
      await get().refreshPlaylists();
      const pl = get().playlists.find((p) => p.id === pid);
      const plName = pl?.name ?? tr("播放列表", "Playlist");
      get().toast(
        added > 0
          ? tr(
              `已添加 ${added} 首到「${plName}」`,
              `Added ${added} track${added === 1 ? "" : "s"} to "${plName}"`
            )
          : tr(
              `所选歌曲都已在「${plName}」中`,
              `Selected tracks are already in "${plName}"`
            ),
        added > 0 ? "success" : "info"
      );
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async removePlaylistEntryRow(rowid) {
    try {
      await api.removePlaylistEntry(rowid);
      await get().refreshPlaylists();
    } catch (e) {
      get().toast(String(e), "error");
    }
  },

  async removePlaylistEntryRows(rowids) {
    try {
      await api.removePlaylistEntries(rowids);
      await get().refreshPlaylists();
      get().toast(
        tr(`已从歌单中移除 ${rowids.length} 首歌曲`, `Removed ${rowids.length} track${rowids.length === 1 ? "" : "s"} from playlist`),
        "success"
      );
    } catch (e) {
      get().toast(String(e), "error");
    }
  },
  // ---------- 手动排序（拖拽调序） ----------

  rowKeyOf(e) {
    if (e.kind === "local") return `track:${e.trackId ?? 0}`;
    return `${e.kind}:${e.onlineId ?? ""}`;
  },

  async loadManualOrder(list) {
    try {
      const map = await api.getManualOrder(list);
      set((s) => ({
        manualOrder: { ...s.manualOrder, [list]: map },
        manualOrderLoaded: { ...s.manualOrderLoaded, [list]: true },
      }));
    } catch {
      // 静默：无排序记录时按默认排序展示
      set((s) => ({
        manualOrderLoaded: { ...s.manualOrderLoaded, [list]: true },
      }));
    }
  },

  async saveManualOrder(list, keys) {
    // 乐观更新：立即写入本地缓存，失败时回滚旧值
    const prev = get().manualOrder[list] ?? {};
    try {
      const next: Record<string, number> = {};
      keys.forEach((k, i) => (next[k] = i + 1));
      set((s) => ({ manualOrder: { ...s.manualOrder, [list]: next } }));
      await api.saveManualOrder(list, keys);
    } catch (e) {
      set((s) => ({ manualOrder: { ...s.manualOrder, [list]: prev } }));
      get().toast(tr("顺序保存失败", "Failed to save order"), "error");
    }
  },

  async reorderPlaylist(pid, rowids) {
    // 乐观更新：useDragList 的提交契约要求 onSubmit 同步重渲染，
    // 否则松手清空 transform 的瞬间 DOM 会闪回旧顺序（SQLite 往返期间）。
    // 本地按 rowid 序列重排 entries，持久化失败回滚
    const prev = get().playlists;
    const next = prev.map((p) => {
      if (p.id !== pid) return p;
      const byRowid = new Map(p.entries.map((e) => [e.rowid, e] as const));
      const ordered = rowids
        .map((rid) => byRowid.get(rid))
        .filter((e): e is (typeof p.entries)[number] => e != null);
      if (ordered.length !== p.entries.length) {
        for (const e of p.entries) {
          if (!rowids.includes(e.rowid)) ordered.push(e);
        }
      }
      return { ...p, entries: ordered };
    });
    set({ playlists: next });
    try {
      await api.reorderPlaylist(pid, rowids);
    } catch (e) {
      set({ playlists: prev });
      get().toast(tr("顺序保存失败", "Failed to save order"), "error");
    }
  },

  async reorderPlaylists(ids) {
    // 乐观更新：拖拽结束本地顺序立即生效（useDragList 依赖提交触发的
    // 同步重渲染），持久化失败回滚旧顺序
    const prev = get().playlists;
    const byId = new Map(prev.map((p) => [p.id, p] as const));
    const next = ids
      .map((id) => byId.get(id))
      .filter((p): p is (typeof prev)[number] => p != null);
    // 竞态下未出现在 ids 里的列表（拖拽中新建等）按原顺序补在末尾
    if (next.length !== prev.length) {
      for (const p of prev) if (!ids.includes(p.id)) next.push(p);
    }
    set({ playlists: next });
    try {
      await api.reorderPlaylists(ids);
    } catch {
      set({ playlists: prev });
      get().toast(tr("顺序保存失败", "Failed to save order"), "error");
    }
  },
});
