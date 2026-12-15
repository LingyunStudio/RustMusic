import { api } from "../../api";
import { capOnlineCache, pinnedIdsOf, useStore } from "../../store";
import type { KgSong, NeteaseTrack, OnlineRecState, QqSong } from "../../types";
import { qqCover, type OnlineRow, type Source } from "../../utils/online";

export function neteaseToRow(t: NeteaseTrack): OnlineRow {
  return {
    kind: "netease",
    id: t.id,
    name: t.name,
    artist: t.ar.map((a) => a.name).join(" / "),
    album: t.al?.name ?? "",
    cover: t.al?.picUrl ?? "",
    durationMs: t.dt,
    vip: t.fee === 1,
    mediaMid: "",
  };
}

export function qqToRow(t: QqSong): OnlineRow {
  return {
    kind: "qq",
    id: t.id,
    name: t.name,
    artist: t.singer,
    album: t.album,
    cover: qqCover(t.albumMid),
    durationMs: t.durationMs,
    vip: t.vip,
    mediaMid: t.mediaMid,
  };
}

export function kugouToRow(t: KgSong): OnlineRow {
  return {
    kind: "kugou",
    id: t.id,
    name: t.name,
    artist: t.singer,
    album: t.album,
    cover: t.cover,
    durationMs: t.durationMs,
    vip: t.vip,
    // mediaMid 通道复用：存专辑音频 ID，收藏/下载/恢复播放都要用
    mediaMid: String(t.albumAudioId ?? ""),
  };
}

/** 推荐曲目写入 store 缓存：与搜索结果一致，保证“下一首播放/加入队列”在未播放过时也能解析元数据 */
export function cacheRecSongs(r: OnlineRecState): void {
  if (r.netease) {
    useStore.setState((s) => ({
      neteaseCache: capOnlineCache(
        "netease",
        { ...s.neteaseCache, ...Object.fromEntries(r.netease!.map((t) => [t.id, t])) },
        s.neteaseCache,
        pinnedIdsOf("netease", s),
      ),
    }));
  } else if (r.qq) {
    useStore.setState((s) => ({
      qqCache: capOnlineCache(
        "qq",
        { ...s.qqCache, ...Object.fromEntries(r.qq!.map((t) => [t.id, t])) },
        s.qqCache,
        pinnedIdsOf("qq", s),
      ),
    }));
  } else if (r.kugou) {
    useStore.setState((s) => ({
      kugouCache: capOnlineCache(
        "kugou",
        { ...s.kugouCache, ...Object.fromEntries(r.kugou!.map((t) => [t.id, t])) },
        s.kugouCache,
        pinnedIdsOf("kugou", s),
      ),
    }));
  }
}

export function mergeUniqueById<T extends { id?: string | number }>(
  old: T[] | undefined,
  add: T[],
): T[] {
  const seen = new Set((old ?? []).map((x) => String(x.id)));
  const fresh = add.filter((x) => !seen.has(String(x.id)));
  return [...(old ?? []), ...fresh];
}

export interface ToplistBrief {
  id: number;
  name: string;
  cover: string;
}

export async function fetchSourceToplists(source: Source): Promise<ToplistBrief[]> {
  if (source === "netease") {
    const r = await api.neteaseToplists();
    return (r.toplists ?? []).map((t) => ({ id: t.id, name: t.name, cover: t.cover }));
  }
  if (source === "qq") {
    const r = await api.qqToplists();
    return (r.toplists ?? []).map((t) => ({ id: t.id, name: t.title, cover: t.pic }));
  }
  const r = await api.kugouToplists();
  return (r.toplists ?? []).map((t) => ({ id: t.id, name: t.name, cover: t.pic }));
}
