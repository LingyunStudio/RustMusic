import { useEffect, useState, type ReactNode } from "react";
import Modal from "./Modal";
import { useI18n } from "../i18n";
import { useStore } from "../store";

interface InputModalProps {
  open: boolean;
  title: string;
  placeholder?: string;
  confirmText?: string;
  /** 打开时的预填值（重命名用）；不传为空 */
  initialValue?: string;
  onClose: () => void;
  onConfirm: (value: string) => void;
}

export function InputModal({
  open,
  title,
  placeholder,
  confirmText,
  initialValue,
  onClose,
  onConfirm,
}: InputModalProps) {
  const { tr } = useI18n();
  const [value, setValue] = useState("");
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const confirmLabel = confirmText ?? tr("确定", "OK");

  useEffect(() => {
    if (open) setValue(initialValue ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialValue]);

  const submit = () => {
    const v = value.trim();
    if (!v) return;
    onConfirm(v);
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title={title} width={380}>
      <input
        type="text"
        autoFocus
        value={value}
        placeholder={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && submit()}
        className={
          isLiquid
            ? "w-full h-10 rounded-xl liquid-input px-3.5 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none"
            : "w-full h-10 rounded-lg bg-[var(--shade)] border border-[var(--line)] px-3.5 text-[13px] focus:border-[var(--line)] outline-none"
        }
      />
      <div className="flex justify-end gap-2 mt-4">
        <button className="btn-secondary" onClick={onClose}>
          {tr("取消", "Cancel")}
        </button>
        <button className="btn-primary" disabled={!value.trim()} onClick={submit} style={{ opacity: value.trim() ? 1 : 0.5 }}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

interface ConfirmModalProps {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmText?: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function ConfirmModal({
  open,
  title,
  children,
  confirmText,
  danger,
  onClose,
  onConfirm,
}: ConfirmModalProps) {
  const { tr } = useI18n();
  const confirmLabel = confirmText ?? tr("确定", "OK");
  return (
    <Modal open={open} onClose={onClose} title={title} width={380}>
      <div className="text-[13px] text-[var(--ink-2)] leading-relaxed">{children}</div>
      <div className="flex justify-end gap-2 mt-5">
        <button className="btn-secondary" onClick={onClose}>
          {tr("取消", "Cancel")}
        </button>
        <button
          className="btn-primary"
          style={
            danger
              ? {
                  background: "linear-gradient(135deg,#e11d48,#be123c)",
                  color: "#fff",
                }
              : undefined
          }
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

interface PlaylistDownloadConfirmModalProps {
  open: boolean;
  playlistName: string;
  onlineCount: number;
  localCount?: number;
  onClose: () => void;
  onConfirm: () => void;
}

/** 歌单整单批量下载确认弹窗：明示自动建子目录（重名自动顺延）与防风控节流策略 */
export function PlaylistDownloadConfirmModal({
  open,
  playlistName,
  onlineCount,
  localCount = 0,
  onClose,
  onConfirm,
}: PlaylistDownloadConfirmModalProps) {
  const { tr } = useI18n();
  return (
    <ConfirmModal
      open={open}
      title={tr("下载歌单到本地", "Download Playlist")}
      confirmText={tr(`开始下载（${onlineCount} 首）`, `Start Download (${onlineCount})`)}
      onClose={onClose}
      onConfirm={onConfirm}
    >
      <div className="space-y-2.5">
        <p className="text-[13px] text-[var(--ink)] font-medium">
          {tr(
            `将下载歌单「${playlistName}」中的 ${onlineCount} 首在线歌曲${localCount > 0 ? `（自动跳过 ${localCount} 首本地歌曲）` : ""}。`,
            `Download ${onlineCount} online track(s) from "${playlistName}"${localCount > 0 ? ` (${localCount} local track(s) skipped)` : ""}.`
          )}
        </p>
        <div className="rounded-xl bg-[var(--shade)] border border-[var(--line)] px-3 py-2.5 text-[12px] text-[var(--ink-2)] space-y-1.5">
          <div>
            •{" "}
            {tr(
              "自动在下载目录下建立同名子目录保存；若已存在同名目录，会自动顺延编号（如 (2)）避免覆盖。",
              'A subfolder named after the playlist is created automatically; duplicates get numbered (e.g. "(2)").'
            )}
          </div>
          <div>
            •{" "}
            {tr(
              "防风控保护：逐首串行下载，曲目间随机间隔 1.5–3 秒（每 15 首短暂冷却），触发限流会自动退避或在连续受限时暂停以保护账号安全。",
              "Rate-limit protection: downloads run serially with 1.5–3s random pacing (plus cooldown every 15 tracks) and auto-pause on repeated limits."
            )}
          </div>
        </div>
      </div>
    </ConfirmModal>
  );
}
