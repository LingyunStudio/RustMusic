/** 判断是否为需经后端拉取落盘的远程封面（含逻辑 Navidrome `nd-cover://` URI） */
export function isRemoteCover(src?: string | null): boolean {
  return (
    !!src &&
    (src.startsWith("http://") ||
      src.startsWith("https://") ||
      src.startsWith("nd-cover://"))
  );
}

/** 远程封面 URL → 后端落盘路径的进程内 LRU 缓存（Promise 复用 + 同步命中表，防重复下载与滚动闪烁；
 *  失败结果自动驱逐不永久缓存，容量上限 600 防内存泄漏）。 */
const REMOTE_COVER_CACHE_MAX = 600;
export const remoteCoverCache = new Map<string, Promise<string | null>>();
const remoteCoverResolved = new Map<string, string>();

export function getCachedRemoteCover(url: string): string | null {
  return remoteCoverResolved.get(url) ?? null;
}

/** 驱逐单个失效的远程封面缓存（缓存目录清空/LRU 回收后允许自愈重下） */
export function evictRemoteCover(url: string): void {
  remoteCoverCache.delete(url);
  remoteCoverResolved.delete(url);
}

/** 清空全部远程封面内存缓存（用户清空缓存或切换缓存目录时调用） */
export function clearRemoteCoverCache(): void {
  remoteCoverCache.clear();
  remoteCoverResolved.clear();
}

export function fetchRemoteCover(
  url: string,
  fetcher: (src: string) => Promise<string>
): Promise<string | null> {
  const hit = remoteCoverCache.get(url);
  if (hit) {
    // 刷新 LRU 位置
    remoteCoverCache.delete(url);
    remoteCoverCache.set(url, hit);
    return hit;
  }
  const p = fetcher(url)
    .then((path) => path || null)
    .catch(() => null)
    .then((res) => {
      if (res) {
        remoteCoverResolved.set(url, res);
        while (remoteCoverResolved.size > REMOTE_COVER_CACHE_MAX) {
          const oldest = remoteCoverResolved.keys().next().value;
          if (oldest !== undefined) remoteCoverResolved.delete(oldest);
          else break;
        }
      } else if (remoteCoverCache.get(url) === p) {
        remoteCoverCache.delete(url);
      }
      return res;
    });
  remoteCoverCache.set(url, p);
  while (remoteCoverCache.size > REMOTE_COVER_CACHE_MAX) {
    const oldest = remoteCoverCache.keys().next().value;
    if (oldest !== undefined) remoteCoverCache.delete(oldest);
    else break;
  }
  return p;
}

/** 封面色板提取进程内 LRU 缓存：DynamicBackdrop / NowPlaying / 拟物播放页共享一次 IPC 结果 */
const COVER_PALETTE_CACHE_MAX = 128;
const coverPaletteCache = new Map<string, Promise<string[]>>();

export function extractCoverPaletteCached(
  cover: string,
  fetcher: (c: string) => Promise<string[]>
): Promise<string[]> {
  const hit = coverPaletteCache.get(cover);
  if (hit) {
    coverPaletteCache.delete(cover);
    coverPaletteCache.set(cover, hit);
    return hit;
  }
  const p = fetcher(cover)
    .then((rows) => (Array.isArray(rows) ? rows : []))
    .catch(() => [] as string[])
    .then((res) => {
      if (res.length === 0 && coverPaletteCache.get(cover) === p) {
        coverPaletteCache.delete(cover);
      }
      return res;
    });
  coverPaletteCache.set(cover, p);
  while (coverPaletteCache.size > COVER_PALETTE_CACHE_MAX) {
    const oldest = coverPaletteCache.keys().next().value;
    if (oldest !== undefined) coverPaletteCache.delete(oldest);
    else break;
  }
  return p;
}
