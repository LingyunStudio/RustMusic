import { create } from "zustand";
import { api } from "../api";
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

let updateGeneration = 0;
export const useUpdateStore = create<UpdateStore>()((set, get) => ({
  open: false,
  phase: "available",
  info: null,
  currentVersion: "",
  received: 0,
  total: 0,
  error: "",

  show(info) {
    if (get().open && get().phase !== "available") return;
    updateGeneration++;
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
    updateGeneration++;
    if (phase === "downloading") {
      api.cancelUpdateDownload().catch(() => {});
    }
    set({ open: false, phase: "available" });
  },

  async confirm() {
    const { info } = get();
    if (!get().open || !info || get().phase === "downloading" || get().phase === "installing") return;
    // 无法应用内更新（Linux deb 安装、或 release 没有本平台附件）：带用户去发布页
    if (!info.canInstall || !info.assetUrl || !info.assetName) {
      set({ open: false });
      api.openUrl(RELEASES_URL).catch((e) =>
        useStore.getState().toast(String(e), "error"),
      );
      return;
    }
    const generation = ++updateGeneration;
    set({ phase: "downloading", received: 0, total: info.assetSize, error: "" });
    try {
      const path = await api.downloadUpdate({
        url: info.assetUrl,
        name: info.assetName,
        size: info.assetSize,
        digest: info.assetDigest ?? null,
        sigUrl: info.assetSigUrl ?? null,
      });
      if (!get().open || generation !== updateGeneration) return;
      // 确认后才退出应用：进入安装阶段，进程即将被安装程序接管
      set({ phase: "installing" });
      await api.installUpdate(path);
    } catch (e) {
      // 用户取消（弹窗已关）或临时目录被清理等：回到可重试状态
      if (!get().open || generation !== updateGeneration) return;
      set({ phase: "available", error: String(e) });
    }
  },

  async cancel() {
    get().close();
  },

  setProgress(received, total) {
    set({ received, total });
  },
}));
