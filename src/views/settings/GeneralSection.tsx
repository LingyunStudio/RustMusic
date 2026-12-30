import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "../../api";
import { ChoiceGroup, SettingRow, SettingsSection } from "../../components/SettingsSection";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import type { ProxyMode } from "../../types";

export function GeneralSection() {
  const { tr } = useI18n();
  const isSkeuo = useStore((s) => s.uiTheme === "skeuo");
  const language = useStore((s) => s.language);
  const setLanguage = useStore((s) => s.setLanguage);
  const closeAction = useStore((s) => s.closeAction);
  const setCloseAction = useStore((s) => s.setCloseAction);
  const proxyMode = useStore((s) => s.proxyMode);
  const proxyUrl = useStore((s) => s.proxyUrl);
  const setProxyConfig = useStore((s) => s.setProxyConfig);
  const toast = useStore((s) => s.toast);

  const [uiProxyMode, setUiProxyMode] = useState<ProxyMode>(proxyMode);
  const [draftUrl, setDraftUrl] = useState(proxyUrl);
  const [savingProxy, setSavingProxy] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const proxyInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setUiProxyMode(proxyMode);
  }, [proxyMode]);

  useEffect(() => {
    setDraftUrl(proxyUrl);
  }, [proxyUrl]);

  const handleSelectProxyMode = (next: ProxyMode) => {
    setUiProxyMode(next);
    if (next !== "custom") {
      if (proxyMode !== next) {
        void setProxyConfig(next, draftUrl);
      }
      return;
    }
    if (draftUrl.trim()) {
      if (proxyMode !== "custom") {
        void setProxyConfig("custom", draftUrl);
      }
    } else {
      requestAnimationFrame(() => proxyInputRef.current?.focus());
    }
  };

  const applyCustomProxy = async () => {
    if (savingProxy) return;
    setSavingProxy(true);
    try {
      const ok = await setProxyConfig("custom", draftUrl);
      if (ok) {
        toast(tr("代理配置已生效", "Proxy configuration applied"), "success");
      }
    } finally {
      setSavingProxy(false);
    }
  };

  const runProxyTest = async (modeToTest: ProxyMode) => {
    if (testingProxy) return;
    setTestingProxy(true);
    try {
      const msg = await api.testProxyConfig(modeToTest, draftUrl);
      toast(msg, "info");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setTestingProxy(false);
    }
  };

  const customDirty =
    uiProxyMode === "custom" && (proxyMode !== "custom" || draftUrl.trim() !== proxyUrl.trim());

  return (
    <SettingsSection id="general" title={tr("通用", "General")}>
      <SettingRow label={tr("界面语言", "Language")}>
        <ChoiceGroup
          value={language}
          onChange={setLanguage}
          options={[
            { value: "auto", label: tr("跟随系统", "System") },
            { value: "zh", label: "简体中文" },
            { value: "en", label: "English" },
          ]}
        />
      </SettingRow>
      <SettingRow label={tr("关闭窗口时", "On close")}>
        <ChoiceGroup
          value={closeAction}
          onChange={setCloseAction}
          options={[
            { value: "tray", label: tr("最小化到托盘", "Minimize to tray") },
            { value: "exit", label: tr("退出应用", "Quit app") },
          ]}
        />
      </SettingRow>
      <SettingRow label={tr("网络代理", "Network proxy")}>
        <ChoiceGroup
          value={uiProxyMode}
          onChange={handleSelectProxyMode}
          options={[
            { value: "auto", label: tr("跟随系统", "System") },
            { value: "custom", label: tr("自定义代理", "Custom proxy") },
            { value: "direct", label: tr("不使用代理", "No proxy") },
          ]}
        />
        {uiProxyMode === "auto" && (
          <button
            type="button"
            disabled={testingProxy}
            onClick={() => void runProxyTest("auto")}
            className="btn-secondary"
          >
            {testingProxy && <Loader2 size={13} className="animate-spin" />}
            {tr("检测系统代理", "Detect proxy")}
          </button>
        )}
        {uiProxyMode === "custom" && (
          <div className="flex flex-wrap items-center gap-2 w-full max-w-[560px]">
            <input
              ref={proxyInputRef}
              type="text"
              spellCheck={false}
              aria-label={tr("代理地址", "Proxy URL")}
              value={draftUrl}
              onChange={(e) => setDraftUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void applyCustomProxy();
                }
              }}
              placeholder={tr(
                "http://127.0.0.1:7890 或 socks5://127.0.0.1:1080",
                "http://127.0.0.1:7890 or socks5://127.0.0.1:1080"
              )}
              className={`h-8 px-3 rounded-lg text-[12.5px] flex-1 min-w-[180px] ${
                isSkeuo
                  ? "skeuo-input"
                  : "bg-[var(--shade)] text-[var(--ink)] placeholder:text-[var(--ink-3)] border border-[var(--line)]"
              }`}
            />
            <button
              type="button"
              disabled={savingProxy}
              onClick={() => void applyCustomProxy()}
              className={customDirty ? "btn-primary" : "btn-secondary"}
            >
              {savingProxy && <Loader2 size={13} className="animate-spin" />}
              {tr("应用", "Apply")}
            </button>
            <button
              type="button"
              disabled={testingProxy}
              onClick={() => void runProxyTest("custom")}
              className="btn-secondary"
            >
              {testingProxy && <Loader2 size={13} className="animate-spin" />}
              {tr("测试", "Test")}
            </button>
          </div>
        )}
      </SettingRow>
    </SettingsSection>
  );
}
