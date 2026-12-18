/** 判断是否为需经后端拉取落盘的远程封面（含逻辑 Navidrome `nd-cover://` URI） */
export function isRemoteCover(src?: string | null): boolean {
  return (
    !!src &&
    (src.startsWith("http://") ||
      src.startsWith("https://") ||
      src.startsWith("nd-cover://"))
  );
}

// 已完成的请求只留路径。列表有 4 个并发位，当前播放的封面可优先使用第 5 个。
const REMOTE_COVER_CACHE_MAX = 600;
const LIST_CONCURRENCY = 4;
const remoteCoverResolved = new Map<string, string>();
interface CoverJob {
  url: string;
  fetcher: (src: string) => Promise<string>;
  promise: Promise<string | null>;
  resolve: (path: string | null) => void;
  consumers: number;
}
const jobs = new Map<string, CoverJob>();
const pending = new Set<CoverJob>();
const playback = new Set<CoverJob>();
let running = 0;

function pump() {
  while (running <= LIST_CONCURRENCY) {
    const queue = playback.size ? playback : pending;
    if (queue === pending && running === LIST_CONCURRENCY) break;
    const next = queue.values().next().value;
    if (!next) break;
    queue.delete(next);
    void run(next);
  }
}

async function run(job: CoverJob) {
  running++;
  let path: string | null = null;
  try {
    path = (await job.fetcher(job.url)) || null;
  } catch {
    // 网络失败允许下次进入视口时重试。
  }
  running--;
  if (jobs.get(job.url) === job) {
    jobs.delete(job.url);
    if (path) {
      remoteCoverResolved.set(job.url, path);
      if (remoteCoverResolved.size > REMOTE_COVER_CACHE_MAX) {
        const oldest = remoteCoverResolved.keys().next().value;
        if (oldest !== undefined) remoteCoverResolved.delete(oldest);
      }
    }
    job.resolve(path);
  }
  pump();
}

export function getCachedRemoteCover(url: string): string | null {
  const path = remoteCoverResolved.get(url);
  if (!path) return null;
  remoteCoverResolved.delete(url);
  remoteCoverResolved.set(url, path);
  return path;
}

/** 驱逐单个失效的远程封面缓存（缓存目录清空/LRU 回收后允许自愈重下） */
export function evictRemoteCover(url: string): void {
  remoteCoverResolved.delete(url);
}

/** 清空全部远程封面内存缓存（用户清空缓存或切换缓存目录时调用） */
export function clearRemoteCoverCache(): void {
  for (const job of jobs.values()) job.resolve(null);
  pending.clear();
  playback.clear();
  jobs.clear();
  remoteCoverResolved.clear();
}

export function fetchRemoteCover(
  url: string,
  fetcher: (src: string) => Promise<string>,
  signal?: AbortSignal,
  priority = false,
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const hit = getCachedRemoteCover(url);
  if (hit) return Promise.resolve(hit);
  let job = jobs.get(url);
  if (!job) {
    let resolve!: CoverJob["resolve"];
    const promise = new Promise<string | null>((done) => { resolve = done; });
    job = { url, fetcher, promise, resolve, consumers: 0 };
    jobs.set(url, job);
    pending.add(job);
  }
  const request = job;
  request.consumers++;
  if (priority && pending.delete(request)) playback.add(request);
  pump();
  // 不打断已开始的 IPC。快速滑过且无人再用的排队项直接丢弃。
  if (signal && (pending.has(request) || playback.has(request))) {
    const release = () => {
      if (--request.consumers === 0 && (pending.delete(request) || playback.delete(request))) {
        jobs.delete(url);
        request.resolve(null);
      }
    };
    signal.addEventListener("abort", release, { once: true });
    void request.promise.then(() => signal.removeEventListener("abort", release));
  }
  return request.promise;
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
