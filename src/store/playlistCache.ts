import type { Playlist } from "../types";

// 当前详情页始终驻留。其余按最近访问顺序保留，超大的单个歌单离开后可释放。
const MAX_INACTIVE = 4;
const MAX_ENTRIES = 2000;
const visits = new WeakMap<Playlist["entries"], number>();
let clock = 0;

export function touchEntries(entries: Playlist["entries"]) {
  visits.set(entries, ++clock);
}

export function trimPlaylistEntries(playlists: Playlist[], active: number | null) {
  const candidates: Playlist[] = [];
  for (const p of playlists) {
    if (!p.entries.length) continue;
    if (p.id === active) touchEntries(p.entries);
    else candidates.push(p);
  }
  candidates.sort((a, b) => (visits.get(b.entries) ?? 0) - (visits.get(a.entries) ?? 0));
  let count = 0;
  let remaining = MAX_ENTRIES;
  const evict = new Set<number>();
  for (const p of candidates) {
    if (!p.entriesLoaded || count >= MAX_INACTIVE || p.entries.length > remaining) {
      evict.add(p.id);
    } else {
      remaining -= p.entries.length;
      count++;
    }
  }
  if (!evict.size) return playlists;
  return playlists.map(p => evict.has(p.id)
    ? { ...p, entryCount: p.entryCount ?? p.entries.length, entriesLoaded: false, entries: [] }
    : p);
}
