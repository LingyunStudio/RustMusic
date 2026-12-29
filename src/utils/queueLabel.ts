import type { QueueItem } from "../types";

/** 行标签解析需要的各域缓存（选取粒度收敛到真正用到的字段） */
export interface LabelCtx {
  tracksById: Map<number, { title: string; artist: string; cover: string }>;
  netease: Record<number, import("../types").NeteaseTrack>;
  qq: Record<string, import("../types").QqSong>;
  kugou: Record<string, import("../types").KgSong>;
  bili: Record<string, import("../types").BiliTrack>;
  nd: Record<string, { title: string; artist: string; cover: string }>;
  sources: Map<number, import("../types").SourceItem>;
}

export function queueLabel(
  item: QueueItem,
  ctx: LabelCtx,
  tr: (zh: string, en: string) => string
): { title: string; artist: string; cover?: string } {
  if (item.kind === "track") {
    const t = ctx.tracksById.get(item.id as number);
    if (t)
      return {
        title: t.title,
        artist: t.artist || tr("未知艺术家", "Unknown Artist"),
        cover: t.cover,
      };
    return { title: tr(`曲目 #${item.id}`, `Track #${item.id}`), artist: "" };
  }
  if (item.kind === "netease") {
    const t = ctx.netease[item.id as number];
    if (t)
      return {
        title: t.name,
        artist: t.ar.map((a) => a.name).join(" / ") || tr("网易云", "NetEase"),
        cover: t.al?.picUrl ?? undefined,
      };
    return {
      title: tr(`网易云 #${item.id}`, `NetEase #${item.id}`),
      artist: tr("在线曲库", "Online Music"),
    };
  }
  if (item.kind === "qq") {
    const t = ctx.qq[item.id as string];
    if (t)
      return {
        title: t.name,
        artist: t.singer || tr("QQ音乐", "QQ Music"),
        cover: t.albumMid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${t.albumMid}.jpg`
          : undefined,
      };
    return {
      title: tr(`QQ音乐 #${item.id}`, `QQ Music #${item.id}`),
      artist: tr("在线曲库", "Online Music"),
    };
  }
  if (item.kind === "kugou") {
    const t = ctx.kugou[item.id as string];
    if (t)
      return {
        title: t.name,
        artist: t.singer || tr("酷狗", "KuGou"),
        cover: t.cover || undefined,
      };
    return {
      title: tr(`酷狗 #${item.id}`, `KuGou #${item.id}`),
      artist: tr("在线曲库", "Online Music"),
    };
  }
  if (item.kind === "bilibili") {
    const t = ctx.bili[item.id as string];
    if (t)
      return {
        title: t.title,
        artist: t.artist || tr("哔哩哔哩", "Bilibili"),
        cover: t.cover || undefined,
      };
    return {
      title: tr(`B站 #${item.id}`, `Bilibili #${item.id}`),
      artist: tr("哔哩哔哩", "Bilibili"),
    };
  }
  if (item.kind === "navidrome") {
    const t = ctx.nd[item.id as string];
    if (t)
      return { title: t.title, artist: t.artist || "Navidrome", cover: t.cover || undefined };
    return { title: `Navidrome #${item.id}`, artist: "Navidrome" };
  }
  const src = ctx.sources.get(item.id as number);
  return {
    title: src?.title || src?.url.split("/").pop() || tr("在线音源", "Online Source"),
    artist: tr("在线音源", "Online Source"),
  };
}
