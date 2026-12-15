export type Source = "netease" | "qq" | "kugou";

export interface OnlineRow {
  kind: Source;
  id: number | string;
  name: string;
  artist: string;
  album: string;
  cover: string;
  durationMs: number;
  vip: boolean;
  mediaMid: string;
}

export const qqCover = (albumMid: string) =>
  albumMid
    ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg`
    : "";

/** 在线搜索历史（localStorage，按平台独立存放，跨会话保留） */
export const SEARCH_HISTORY_KEY = "rustmusic_search_history";
export const searchHistoryKeyOf = (source: Source | "bilibili") =>
  `${SEARCH_HISTORY_KEY}_${source}`;

export function loadSearchHistory(source: Source | "bilibili"): string[] {
  try {
    const raw = localStorage.getItem(searchHistoryKeyOf(source));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list)
      ? list.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

export function saveSearchHistory(source: Source | "bilibili", list: string[], max = 12): void {
  try {
    localStorage.setItem(searchHistoryKeyOf(source), JSON.stringify(list.slice(0, max)));
  } catch {
    // 隐私模式或存储受限时静默忽略
  }
}

/** 播放量简写（如 1.2万 / 4.2亿 / 1.2M） */
export function fmtPlayCount(n: number, en = false): string {
  if (!n || n <= 0) return "";
  if (en) {
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(n);
  }
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return String(n);
}
