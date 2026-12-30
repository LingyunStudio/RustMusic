import { useState } from "react";
import { ArrowUpRight, Loader2, RefreshCw } from "lucide-react";
import { api } from "../../api";
import { SettingRow, SettingsSection, SettingSwitch } from "../../components/SettingsSection";
import { showUpdateDialog } from "../../components/UpdateDialog";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";

const AUTHOR_URL = "https://github.com/LingyunStudio";

export function AboutUpdateSection({ appVersion }: { appVersion: string }) {
  const { tr } = useI18n();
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
        useStore
          .getState()
          .toast(tr(`当前已是最新版本（v${appVersion}）`, `Already up to date (v${appVersion})`), "success");
      }
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <SettingsSection id="about" title={tr("关于与更新", "About & updates")}>
      <SettingRow label={tr("当前版本", "Version")}>
        <span className="tabular-nums">RustMusic {appVersion ? `v${appVersion}` : "…"}</span>
        <button className="btn-secondary" onClick={checkForUpdate} disabled={checkingUpdate}>
          {checkingUpdate ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          {tr("检查更新", "Check for updates")}
        </button>
      </SettingRow>
      <SettingRow label={tr("自动检查", "Auto check")}>
        <SettingSwitch
          label={tr("自动检查更新", "Check for updates automatically")}
          checked={autoUpdate}
          onChange={setAutoUpdate}
        />
        <span className="setting-hint">
          {tr("启动时自动检查 GitHub 上的新版本", "Check GitHub for new releases on startup")}
        </span>
      </SettingRow>
      <SettingRow
        label={tr("项目链接", "Project links")}
        hint={
          tr("跨平台高解析度音频播放器", "Cross-platform Hi-Res Audio Player") + " · Rust + Tauri 2 + React"
        }
      >
        {[
          { label: tr("作者", "Author"), name: "LingyunStudio", url: AUTHOR_URL },
          { label: tr("仓库", "Repository"), name: "RustMusic", url: `${AUTHOR_URL}/RustMusic` },
        ].map(({ label, name, url }) => (
          <button
            key={url}
            type="button"
            title={url}
            onClick={() => api.openUrl(url).catch((err) => useStore.getState().toast(String(err), "error"))}
            className="group inline-flex items-center gap-1 rounded-md text-[var(--ink-2)] hover:text-[var(--accent-strong)]"
          >
            {label}
            <span className="font-medium text-[var(--accent-strong)] underline-offset-2 group-hover:underline">
              {name}
            </span>
            <ArrowUpRight size={13} aria-hidden />
          </button>
        ))}
      </SettingRow>
    </SettingsSection>
  );
}
