//! 在线单曲串行下载队列与歌单批量防风控下载控制器。
import { api } from "../../api";
import { formatQualityLabel, tr } from "../../i18n";
import type { Store } from "../contract";

type SetFn = (partial: Partial<Store> | ((s: Store) => Partial<Store>)) => void;
type GetFn = () => Store;

/** 下载串行队列：download://progress 是单通道事件、download 是单槽状态，
 *  并发下载会互抢进度条，且同名文件并发写会损坏——排成队依次执行。
 *  显式队列（而非 promise 链）：排队中的任务可整队取消（批量误选后不必逐个等）。
 *  每项带 abort：取消时把等待方立即 settle（false），Promise 不悬空挂起 */
const downloadQueue: Array<{ batch?: AbortController; task: () => Promise<void>; abort: () => void }> = [];
let downloadRunning = false;
let busy = false;
function syncQueueActivity() {
  const active = downloadRunning || !!batchAbortCtrl || downloadQueue.length > 0;
  if (busy === active) return;
  busy = active;
  void api.setDownloadQueueBusy(active).catch(() => {});
}
function pumpDownloadQueue() {
  if (downloadRunning) return;
  const next = downloadQueue.shift();
  if (!next) { syncQueueActivity(); return; }
  downloadRunning = true;
  syncQueueActivity();
  void next.task().finally(() => {
    downloadRunning = false;
    pumpDownloadQueue();
  });
}

/** 歌单批量下载控制器（单并发：避免同时触发多个歌单下载造成接口并发风控） */
let batchAbortCtrl: AbortController | null = null;

/** 识别上游音源限流/风控/校验拦截类错误，触发自动退避与熔断保护账号安全 */
function isRiskControlError(msg: string): boolean {
  return /(?:^|\D)(?:412|429|-412|-460|-462|-352|104003|20010)(?:\D|$)|cheating|rate\s*limit|too\s*many|频繁|风控|限流|验证|拦截|拥挤/i.test(
    msg
  );
}

/** 已存在同名文件（跳过而不计为失败，避免误触连续失败熔断） */
function isAlreadyExistsError(msg: string): boolean {
  return /已存在同名文件|already exists/i.test(msg);
}

/** 可被 AbortSignal 立刻中断的延时（用于防风控随机间隔与分段冷却） */
function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

type DownloadActionKeys =
  | "downloadOnline"
  | "downloadPlaylistBatch"
  | "cancelBatchDownload"
  | "cancelDownloadQueue";

export function createDownloadActions(set: SetFn, get: GetFn): Pick<Store, DownloadActionKeys> {
  return {
  downloadOnline(row, opts) {
    // 返回是否成功：批量下载靠它统计失败数（错误已 toast，不 reject）
    const quiet = !!opts?.quiet;
    const subDir = opts?.subDir;
    const run = async (): Promise<boolean> => {
      if (!quiet) {
        get().toast(
          tr(`开始下载「${row.name}」…`, `Downloading "${row.name}"…`),
          "info"
        );
      }
      try {
        const kgCached =
          row.kind === "kugou" ? get().kugouCache[String(row.id)] : undefined;
        const qqCached =
          row.kind === "qq" ? get().qqCache[String(row.id)] : undefined;
        const r = await api.downloadOnline({
          kind: row.kind,
          id: String(row.id),
          title: row.name,
          artist: row.artist,
          album: row.album,
          coverUrl: row.cover,
          durationMs: row.durationMs,
          mediaMid: row.mediaMid || qqCached?.mediaMid || "",
          albumAudioId: row.albumAudioId ?? kgCached?.albumAudioId,
          hqHash: row.hqHash || kgCached?.hqHash,
          sqHash: row.sqHash || kgCached?.sqHash,
          superHash: row.superHash || kgCached?.superHash,
          subDir,
        });
        if (!quiet) {
          await get().refreshTracks();
          get().toast(
            tr(
              `已下载到资料库：${r.name}${r.quality ? `（${formatQualityLabel(r.quality)}）` : ""}`,
              `Downloaded to library: ${r.name}${r.quality ? ` (${formatQualityLabel(r.quality)})` : ""}`
            ),
            "success"
          );
        }
        return true;
      } catch (e) {
        if (!quiet) get().toast(String(e), "error");
        return false;
      }
    };
    // 入串行队列：批量下载逐个执行，进度条/文件写入不再互相干扰；
    // 排队中的任务可被 cancelDownloadQueue 整队取消（批量误选后不必逐个等）
    return new Promise<boolean>((resolve) => {
      const task = () => run().then((ok) => resolve(ok), () => resolve(false));
      downloadQueue.push({ task, abort: () => resolve(false) });
      pumpDownloadQueue();
    });
  },

  async downloadPlaylistBatch(playlistName, rows, opts) {
    if (batchAbortCtrl) {
      get().toast(
        tr(
          "已有歌单正在批量下载中，请等待完成或先取消当前任务",
          "A playlist download is already in progress. Please wait or cancel it first."
        ),
        "info"
      );
      return;
    }
    if (!rows.length) {
      get().toast(
        tr("该歌单内没有可下载的在线歌曲", "No downloadable online tracks in this playlist"),
        "info"
      );
      return;
    }

    const ctrl = new AbortController();
    batchAbortCtrl = ctrl;
    syncQueueActivity();
    let prepared: { subDir: string; fullPath: string };
    try {
      prepared = await api.preparePlaylistDownloadDir(playlistName);
    } catch (e) {
      batchAbortCtrl = null;
      syncQueueActivity();
      get().toast(String(e), "error");
      return;
    }

    const { subDir } = prepared;
    const total = rows.length;
    let done = 0;
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    let consecutiveRisk = 0;
    let consecutiveErr = 0;
    let publicApiCount = 0;
    let abortedReason: "user" | "risk" | "errors" | null = null;

    const updateProgress = (currentTitle: string, statusText: string) => {
      set({
        batchDownload: {
          playlistName,
          subDir,
          total,
          done,
          succeeded,
          skipped,
          failed,
          currentTitle,
          statusText,
        },
      });
    };

    const skippedLocalNote =
      opts?.skippedLocal && opts.skippedLocal > 0
        ? tr(`（已跳过 ${opts.skippedLocal} 首本地歌曲）`, ` (${opts.skippedLocal} local tracks skipped)`)
        : "";
    get().toast(
      tr(
        `开始下载歌单「${playlistName}」（${total} 首 → 子目录「${subDir}」）${skippedLocalNote}`,
        `Downloading playlist "${playlistName}" (${total} tracks → folder "${subDir}")${skippedLocalNote}`
      ),
      "info"
    );

    const runOne = (row: (typeof rows)[number]) => {
      const kgCached =
        row.kind === "kugou" ? get().kugouCache[String(row.id)] : undefined;
      const qqCached =
        row.kind === "qq" ? get().qqCache[String(row.id)] : undefined;
      // 走同一串行队列，避免与零散单曲下载并发写盘或争抢进度条
      return new Promise<{ ok: true } | { ok: false; err: string }>((resolve) => {
        if (ctrl.signal.aborted) {
          resolve({ ok: false, err: "__ABORTED__" });
          return;
        }
        const task = async () => {
          if (ctrl.signal.aborted) {
            resolve({ ok: false, err: "__ABORTED__" });
            return;
          }
          try {
            await api.downloadOnline({
              kind: row.kind,
              id: String(row.id),
              title: row.name,
              artist: row.artist,
              album: row.album,
              coverUrl: row.cover,
              durationMs: row.durationMs,
              mediaMid: row.mediaMid || qqCached?.mediaMid || "",
              albumAudioId: row.albumAudioId ?? kgCached?.albumAudioId,
              hqHash: row.hqHash || kgCached?.hqHash,
              sqHash: row.sqHash || kgCached?.sqHash,
              superHash: row.superHash || kgCached?.superHash,
              subDir,
            });
            resolve({ ok: true });
          } catch (e) {
            resolve({ ok: false, err: String(e) });
          }
        };
        downloadQueue.push({
          batch: ctrl,
          task,
          abort: () => resolve({ ok: false, err: "__ABORTED__" }),
        });
        pumpDownloadQueue();
      });
    };

    try {
      for (let i = 0; i < rows.length; i++) {
        if (ctrl.signal.aborted) {
          abortedReason = "user";
          break;
        }
        const row = rows[i];
        const isPublicApi = row.kind !== "navidrome";

        // 曲目间防风控节流：首曲立即下载，之后按随机间隔放缓节奏；
        // 公网音源每满 15 首额外冷却 5–8 秒，避免触发平台滑窗风控
        if (i > 0) {
          if (isPublicApi && publicApiCount > 0 && publicApiCount % 15 === 0) {
            const coolMs = 5000 + Math.floor(Math.random() * 3000);
            updateProgress(
              row.name,
              tr(
                `防风控冷却中（${Math.round(coolMs / 1000)}s）…`,
                `Rate-limit cooldown (${Math.round(coolMs / 1000)}s)…`
              )
            );
            if (!(await sleepAbortable(coolMs, ctrl.signal))) {
              abortedReason = "user";
              break;
            }
          } else {
            const delayMs = isPublicApi
              ? 1500 + Math.floor(Math.random() * 1500)
              : 300 + Math.floor(Math.random() * 300);
            updateProgress(
              row.name,
              tr("防风控间隔等待中…", "Pacing to avoid rate limits…")
            );
            if (!(await sleepAbortable(delayMs, ctrl.signal))) {
              abortedReason = "user";
              break;
            }
          }
        }

        updateProgress(row.name, "");
        let res = await runOne(row);
        if (isPublicApi) publicApiCount++;

        if (!res.ok && res.err === "__ABORTED__") {
          abortedReason = "user";
          break;
        }

        // 首次触发风控/限流：自动退避 12 秒并重试一次，仍受限则熔断保护账号
        if (!res.ok && isRiskControlError(res.err) && consecutiveRisk === 0) {
          updateProgress(
            row.name,
            tr("触发音源限流，冷却 12s 后重试…", "Rate limited, cooling down 12s before retry…")
          );
          if (!(await sleepAbortable(12_000, ctrl.signal))) {
            abortedReason = "user";
            break;
          }
          updateProgress(row.name, tr("正在重试…", "Retrying…"));
          res = await runOne(row);
          if (!res.ok && res.err === "__ABORTED__") {
            abortedReason = "user";
            break;
          }
        }

        done++;
        if (res.ok) {
          succeeded++;
          consecutiveRisk = 0;
          consecutiveErr = 0;
          if (succeeded % 25 === 0 && i + 1 < rows.length) {
            void get().refreshTracks();
            void get().refreshFolders();
          }
        } else if (isAlreadyExistsError(res.err)) {
          skipped++;
          consecutiveErr = 0;
        } else {
          failed++;
          consecutiveErr++;
          if (isRiskControlError(res.err)) {
            consecutiveRisk++;
            if (consecutiveRisk >= 2) {
              abortedReason = "risk";
              break;
            }
          } else {
            consecutiveRisk = 0;
            if (consecutiveErr >= 5) {
              abortedReason = "errors";
              break;
            }
          }
        }
        updateProgress(row.name, "");
      }
    } finally {
      if (batchAbortCtrl === ctrl) batchAbortCtrl = null;
      syncQueueActivity();
      set({ batchDownload: null });
      if (succeeded > 0) {
        await Promise.all([get().refreshTracks(), get().refreshFolders()]);
      } else {
        await api.cleanupEmptyDownloadSubdir(subDir).catch(() => {});
      }
    }

    const detail = tr(
      `成功 ${succeeded} 首${skipped > 0 ? `，跳过 ${skipped} 首` : ""}${failed > 0 ? `，失败 ${failed} 首` : ""}`,
      `${succeeded} downloaded${skipped > 0 ? `, ${skipped} skipped` : ""}${failed > 0 ? `, ${failed} failed` : ""}`
    );
    if (abortedReason === "risk") {
      get().toast(
        tr(
          `检测到音源频繁限流/风控，已自动暂停剩余下载以保护账号（${detail}）`,
          `Rate limit detected — paused remaining downloads to protect your account (${detail})`
        ),
        "error"
      );
    } else if (abortedReason === "errors") {
      get().toast(
        tr(
          `连续多首下载失败，已自动停止剩余任务（${detail}）`,
          `Stopped after consecutive failures (${detail})`
        ),
        "error"
      );
    } else if (abortedReason === "user") {
      get().toast(
        tr(
          `已取消歌单「${playlistName}」下载（${detail}）`,
          `Cancelled "${playlistName}" download (${detail})`
        ),
        "info"
      );
    } else {
      get().toast(
        tr(
          `歌单「${playlistName}」下载完成：${detail}（目录：${subDir}）`,
          `Finished "${playlistName}": ${detail} (folder: ${subDir})`
        ),
        failed > 0 && succeeded === 0 ? "error" : "success"
      );
    }
  },

  cancelBatchDownload() {
    if (!batchAbortCtrl) return;
    batchAbortCtrl.abort();
    for (let i = downloadQueue.length - 1; i >= 0; i--) {
      if (downloadQueue[i].batch === batchAbortCtrl) downloadQueue.splice(i, 1)[0].abort();
    }
  },

  cancelDownloadQueue() {
    const batch = !!batchAbortCtrl;
    if (batch) get().cancelBatchDownload();
    const pending = downloadQueue.splice(0, downloadQueue.length);
    for (const p of pending) p.abort();
    if (pending.length > 0) {
      get().toast(
        tr(
          `已取消排队中的 ${pending.length} 个下载`,
          `Cancelled ${pending.length} queued downloads`
        ),
        "info"
      );
    }
    return pending.length + Number(batch);
  },
  };
}
