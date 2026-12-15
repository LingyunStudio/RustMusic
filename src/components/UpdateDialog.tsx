import { useEffect, useState } from "react";
import { create } from "zustand";
import { Download, Loader2 } from "lucide-react";
import Modal from "./Modal";
import { api, listenEvent } from "../api";
import { useI18n } from "../i18n";
import type { UpdateInfo } from "../types";
import { useStore } from "../store";

type Phase = "available" | "downloading" | "installing";

interface UpdateStore {
  open: boolean;
  phase: Phase;
  info: UpdateInfo | null;
  currentVersion: string;
  received: number;
  total: number;
  error: string;
  show(info: UpdateInfo): void;
  close(): void;
  confirm(): Promise<void>;
  cancel(): Promise<void>;
  setProgress(received: number, total: number): void;
}

const RELEASES_URL = "https://github.com/LingyunStudio/RustMusic/releases/latest";

const useUpdateStore = create<UpdateStore>()((set, get) => ({
  open: false,
  phase: "available",
  info: null,
  currentVersion: "",
  received: 0,
  total: 0,
  error: "",

  show(info) {
    set({
      open: true,
      phase: "available",
      info,
      received: 0,
      total: info.assetSize,
      error: "",
    });
  },

  close() {
    const { phase } = get();
    // 安装已交接给系统安装程序，不可中断
    if (phase === "installing") return;
    if (phase === "downloading") {
      api.cancelUpdateDownload().catch(() => {});
    }
    set({ open: false });
  },

  async confirm() {
    const { info } = get();
    if (!info || get().phase === "downloading" || get().phase === "installing") return;
    // 无法应用内更新（Linux deb 安装、或 release 没有本平台附件）：带用户去发布页
    if (!info.canInstall || !info.assetUrl || !info.assetName) {
      set({ open: false });
      api.openUrl(RELEASES_URL).catch((e) =>
        useStore.getState().toast(String(e), "error"),
      );
      return;
    }
    set({ phase: "downloading", received: 0, total: info.assetSize, error: "" });
    try {
      const path = await api.downloadUpdate({
        url: info.assetUrl,
        name: info.assetName,
        size: info.assetSize,
        digest: info.assetDigest ?? null,
        sigUrl: info.assetSigUrl ?? null,
      });
      // 确认后才退出应用：进入安装阶段，进程即将被安装程序接管
      set({ phase: "installing" });
      await api.installUpdate(path);
    } catch (e) {
      // 用户取消（弹窗已关）或临时目录被清理等：回到可重试状态
      if (!get().open) return;
      set({ phase: "available", error: String(e) });
    }
  },

  async cancel() {
    await api.cancelUpdateDownload().catch(() => {});
    set({ open: false });
  },

  setProgress(received, total) {
    set({ received, total });
  },
}));

/** 供设置页"检查更新"打开弹窗 */
export function showUpdateDialog(info: UpdateInfo) {
  useUpdateStore.getState().show(info);
}

function fmtMB(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "…";
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

let autoCheckTriggered = false;

export default function UpdateDialog() {
  const { tr } = useI18n();
  const open = useUpdateStore((s) => s.open);
  const phase = useUpdateStore((s) => s.phase);
  const info = useUpdateStore((s) => s.info);
  const currentVersion = useUpdateStore((s) => s.currentVersion);
  const received = useUpdateStore((s) => s.received);
  const total = useUpdateStore((s) => s.total);
  const error = useUpdateStore((s) => s.error);

  useEffect(() => {
    if (!autoCheckTriggered) {
      autoCheckTriggered = true;
      // 启动自动检查仅触发一次（退出迷你模式重新挂载时不重复检查）
      api.autoCheckUpdate().catch(() => {});
    }
    api
      .getAppInfo()
      .then((i) => useUpdateStore.setState({ currentVersion: i.version }))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let disposed = false;
    const unbinds: (() => void)[] = [];
    (async () => {
      const u1 = await listenEvent<UpdateInfo>("update://available", (i) => {
        useUpdateStore.getState().show(i);
      });
      let lastProgressAt = 0;
      const u2 = await listenEvent<{ received: number; total: number }>(
        "update://progress",
        (p) => {
          const now = performance.now();
          if (p.total > 0 && p.received < p.total && now - lastProgressAt < 100) return;
          lastProgressAt = now;
          const s = useUpdateStore.getState();
          if (s.open && s.phase === "downloading") s.setProgress(p.received, p.total);
        }
      );
      if (disposed) {
        u1();
        u2();
      } else {
        unbinds.push(u1, u2);
      }
    })();
    return () => {
      disposed = true;
      unbinds.forEach((u) => u());
    };
  }, []);

  const [notesHtml, setNotesHtml] = useState("");
  useEffect(() => {
    if (!open || !info?.notes) {
      setNotesHtml("");
      return;
    }
    let alive = true;
    const notes = info.notes;
    Promise.all([import("marked"), import("dompurify")])
      .then(([{ marked }, { default: DOMPurify }]) => {
        if (!alive) return;
        const raw = marked.parse(notes, { async: false, gfm: true, breaks: true }) as string;
        const clean = DOMPurify.sanitize(raw, {
          ALLOWED_TAGS: [
            "h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "hr",
            "ul", "ol", "li", "blockquote", "pre", "code",
            "strong", "em", "del", "s", "a", "table", "thead", "tbody", "tr", "th", "td",
          ],
          ALLOWED_ATTR: ["href", "title"],
          ALLOWED_URI_REGEXP: /^https?:\/\//i,
        });
        setNotesHtml(clean);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open, info?.notes]);

  if (!open || !info) return null;

  const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;

  const onNotesClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a[href]");
    if (!a) return;
    const href = (a as HTMLAnchorElement).href;
    e.preventDefault();
    if (/^https?:\/\//i.test(href)) {
      api.openUrl(href).catch((err) => useStore.getState().toast(String(err), "error"));
    }
  };

  return (
    <Modal open={open} onClose={() => useUpdateStore.getState().close()} width={560} title={tr("发现新版本", "Update Available")}>
      {phase === "installing" ? (
        <div className="flex flex-col items-center gap-3 py-8">
          <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
          <div className="text-[13px] text-[var(--ink)]">{tr("正在退出并安装更新…", "Exiting to install update…")}</div>
          <div className="text-[11.5px] text-[var(--ink-3)]">
            {tr("安装位置保持不变，完成后将自动重启应用", "Install location will remain unchanged; app will restart automatically")}
          </div>
        </div>
      ) : (
        <>
          {/* 版本走向 */}
          <div className="flex items-center gap-2 mb-3">
            <span className="text-[12.5px] text-[var(--ink-3)] tabular-nums">
              v{currentVersion || "…"}
            </span>
            <span className="text-[var(--ink-3)]">→</span>
            <span className="text-[13.5px] font-semibold text-[var(--accent-strong)] tabular-nums">
              v{info.version}
            </span>
            {info.publishedAt && (
              <span className="ml-auto text-[11.5px] text-[var(--ink-3)]">
                {tr(`${info.publishedAt.slice(0, 10)} 发布`, `Released ${info.publishedAt.slice(0, 10)}`)}
              </span>
            )}
          </div>

          {/* 更新说明（markdown 渲染） */}
          <div
            className="release-notes max-h-[46vh] min-h-[72px] overflow-y-auto rounded-xl bg-[var(--shade)] border border-[var(--line)] px-4 py-3"
            onClick={onNotesClick}
            onAuxClick={onNotesClick}
            dangerouslySetInnerHTML={{
              __html:
                notesHtml ||
                tr(
                  '<p class="rn-empty">本次更新没有提供更新说明。</p>',
                  '<p class="rn-empty">No release notes provided for this update.</p>'
                ),
            }}
          />

          {/* 下载进度 */}
          {phase === "downloading" && (
            <div className="mt-4">
              <div className="h-2 rounded-full bg-[var(--shade-strong)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-150"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div className="text-[11.5px] text-[var(--ink-2)] mt-2 tabular-nums">
                {tr(
                  `正在下载安装包… ${fmtMB(received)} / ${fmtMB(total)}（${pct}%）`,
                  `Downloading installer… ${fmtMB(received)} / ${fmtMB(total)} (${pct}%)`
                )}
              </div>
            </div>
          )}

          {error && (
            <p className="text-[12px] text-rose-400 mt-3 leading-snug">{error}</p>
          )}

          <div className="flex items-center justify-end gap-2 mt-4">
            {phase === "available" && (
              <>
                <button className="btn-secondary" onClick={() => useUpdateStore.getState().close()}>
                  {tr("以后再说", "Later")}
                </button>
                <button className="btn-primary" onClick={() => useUpdateStore.getState().confirm()}>
                  <Download size={14} />
                  {info.canInstall ? tr("立即更新", "Update Now") : tr("前往发布页", "Open Releases")}
                </button>
              </>
            )}
            {phase === "downloading" && (
              <>
                <span className="mr-auto text-[11.5px] text-[var(--ink-3)]">
                  {tr("下载完成后将自动安装并重启", "Will install and restart automatically once downloaded")}
                </span>
                <button className="btn-secondary" onClick={() => useUpdateStore.getState().cancel()}>
                  {tr("取消下载", "Cancel")}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
