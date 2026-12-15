import { useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api } from "../../api";
import { showUpdateDialog } from "../../components/UpdateDialog";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";

export function AboutUpdateSection({
  sectionClass,
  labelClass,
  appVersion,
}: {
  sectionClass: string;
  labelClass: string;
  appVersion: string;
}) {
  const { tr } = useI18n();
  const isSkeuo = useStore((s) => s.uiTheme === "skeuo");
  const autoUpdate = useStore((s) => s.autoUpdate);
  const setAutoUpdate = useStore((s) => s.setAutoUpdate);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const checkForUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const info = await api.checkUpdate();
      if (info) {
        showUpdateDialog(info);
      } else {
        useStore.getState().toast(
          tr(`当前已是最新版本（v${appVersion}）`, `Already up to date (v${appVersion})`),
          "success"
        );
      }
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
        <section
          style={{ ["--row-idx" as string]: 9 }}
          className={`${sectionClass} min-[1300px]:col-span-2`}
        >
          <h2 className="text-[14.5px] font-semibold mb-3">{tr("关于与更新", "About & Updates")}</h2>
          <div className="flex flex-col min-[1180px]:flex-row min-[1180px]:items-center gap-y-3 min-[1180px]:gap-x-6">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className={labelClass}>
                {tr("当前版本", "Version")}
              </span>
              <span className="text-[12.5px] text-[var(--ink)] tabular-nums whitespace-nowrap">
                {appVersion ? `v${appVersion}` : "…"}
              </span>
              <button
                className="btn-secondary !py-1.5 !px-3 whitespace-nowrap shrink-0"
                onClick={checkForUpdate}
                disabled={checkingUpdate}
              >
                {checkingUpdate ? (
                  <Loader2 size={12.5} className="animate-spin" />
                ) : (
                  <RefreshCw size={12.5} />
                )}
                {tr("检查更新", "Check for Updates")}
              </button>
            </div>
            <div
              aria-hidden
              className="h-px w-full min-[1180px]:h-6 min-[1180px]:w-px shrink-0 rounded-full"
              style={{ background: "color-mix(in srgb, var(--ink-3) 26%, transparent)" }}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className={labelClass}>
                {tr("自动检查", "Auto Check")}
              </span>
              {isSkeuo ? (
                <button
                  className={`skeuo-switch shrink-0 ${autoUpdate ? "active" : ""}`}
                  onClick={() => setAutoUpdate(!autoUpdate)}
                  title={
                    autoUpdate
                      ? tr("关闭自动检查更新", "Disable auto update check")
                      : tr("开启自动检查更新", "Enable auto update check")
                  }
                >
                  <span className="skeuo-switch-thumb" />
                </button>
              ) : (
                <button
                  className={`relative w-10 h-[22px] rounded-full shrink-0 transition-colors ${
                    autoUpdate ? "bg-[var(--accent)]" : "bg-[var(--shade-strong)]"
                  }`}
                  onClick={() => setAutoUpdate(!autoUpdate)}
                  title={
                    autoUpdate
                      ? tr("关闭自动检查更新", "Disable auto update check")
                      : tr("开启自动检查更新", "Enable auto update check")
                  }
                >
                  <span
                    className={`absolute top-[3px] w-4 h-4 rounded-full bg-white shadow transition-all ${
                      autoUpdate ? "left-[21px]" : "left-[3px]"
                    }`}
                  />
                </button>
              )}
              <span className="text-[11.5px] text-[var(--ink-3)] min-w-[200px] flex-1 leading-snug">
                {tr(
                  "启动时自动检测 GitHub 上的新版本",
                  "Automatically check GitHub releases on startup"
                )}
              </span>
            </div>
          </div>
        </section>
  );
}
