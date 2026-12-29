import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "../../api";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import type { ProxyMode } from "../../types";

export function GeneralSection({
  sectionClass,
  labelClass,
}: {
  sectionClass: string;
  labelClass: string;
}) {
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
    uiProxyMode === "custom" &&
    (proxyMode !== "custom" || draftUrl.trim() !== proxyUrl.trim());

  return (
        <section
          style={{ ["--row-idx" as string]: 0 }}
          className={`${sectionClass} min-[1300px]:col-span-2`}
        >
          <h2 className="text-[14.5px] font-semibold mb-3.5">{tr("通用", "General")}</h2>
          <div className="flex flex-col min-[1180px]:flex-row min-[1180px]:items-center gap-y-3 min-[1180px]:gap-x-6">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className={labelClass}>
                {tr("界面语言", "Language")}
              </span>
              <div className={isSkeuo ? "skeuo-segmented" : "flex items-center gap-1.5 flex-wrap"}>
                {(
                  [
                    { key: "auto", label: tr("自动（跟随系统）", "Auto (System)") },
                    { key: "zh", label: "简体中文" },
                    { key: "en", label: "English" },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.key}
                    onClick={() => setLanguage(o.key)}
                    className={
                      isSkeuo
                        ? `skeuo-segmented-btn ${language === o.key ? "active" : ""}`
                        : `px-3.5 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                            language === o.key
                              ? "text-[var(--accent-strong)] font-medium"
                              : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                          }`
                    }
                    style={
                      !isSkeuo && language === o.key
                        ? { background: "var(--accent-weak)" }
                        : undefined
                    }
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
            <div
              aria-hidden
              className="h-px w-full min-[1180px]:h-6 min-[1180px]:w-px shrink-0 rounded-full"
              style={{ background: "color-mix(in srgb, var(--ink-3) 26%, transparent)" }}
            />
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className={labelClass}>
                {tr("关闭窗口时", "On Close")}
              </span>
              <div className={isSkeuo ? "skeuo-segmented" : "flex items-center gap-1.5 flex-wrap"}>
                {(
                  [
                    { key: "tray", label: tr("最小化到托盘", "Minimize to Tray") },
                    { key: "exit", label: tr("直接退出应用", "Quit App") },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.key}
                    onClick={() => setCloseAction(o.key)}
                    className={
                      isSkeuo
                        ? `skeuo-segmented-btn ${closeAction === o.key ? "active" : ""}`
                        : `px-3.5 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                            closeAction === o.key
                              ? "text-[var(--accent-strong)] font-medium"
                              : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                          }`
                    }
                    style={
                      !isSkeuo && closeAction === o.key
                        ? { background: "var(--accent-weak)" }
                        : undefined
                    }
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 mt-3.5 pt-3.5 border-t border-[var(--line)]">
            <span className={labelClass}>
              {tr("网络代理", "Network Proxy")}
            </span>
            <div className={isSkeuo ? "skeuo-segmented" : "flex items-center gap-1.5 flex-wrap"}>
              {(
                [
                  { key: "auto", label: tr("自动（跟随系统）", "Auto (System)") },
                  { key: "custom", label: tr("自定义代理", "Custom Proxy") },
                  { key: "direct", label: tr("不使用代理", "No Proxy") },
                ] as const
              ).map((o) => (
                <button
                  key={o.key}
                  type="button"
                  onClick={() => handleSelectProxyMode(o.key)}
                  className={
                    isSkeuo
                      ? `skeuo-segmented-btn ${uiProxyMode === o.key ? "active" : ""}`
                      : `px-3.5 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          uiProxyMode === o.key
                            ? "text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                  style={
                    !isSkeuo && uiProxyMode === o.key
                      ? { background: "var(--accent-weak)" }
                      : undefined
                  }
                >
                  {o.label}
                </button>
              ))}
            </div>

            {uiProxyMode === "custom" && (
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px] max-w-[460px]">
                <input
                  ref={proxyInputRef}
                  type="text"
                  spellCheck={false}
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
                  className={
                    isSkeuo
                      ? "skeuo-input h-7 px-3 rounded-lg text-[12px] flex-1 min-w-[180px]"
                      : "h-7 px-3 rounded-lg text-[12px] flex-1 min-w-[180px] bg-[var(--shade)] text-[var(--ink)] placeholder:text-[var(--ink-3)] border border-[var(--line)] focus:bg-[var(--shade-strong)] transition-colors"
                  }
                />
                <button
                  type="button"
                  disabled={savingProxy}
                  onClick={() => void applyCustomProxy()}
                  className={
                    customDirty
                      ? "btn-primary !py-1 !px-3 !text-[11.5px] !rounded-lg whitespace-nowrap shrink-0"
                      : "btn-secondary !py-1 !px-3 !text-[11.5px] !rounded-lg whitespace-nowrap shrink-0"
                  }
                >
                  {savingProxy ? <Loader2 size={12} className="animate-spin" /> : null}
                  {tr("应用", "Apply")}
                </button>
                <button
                  type="button"
                  disabled={testingProxy}
                  onClick={() => void runProxyTest("custom")}
                  className="btn-secondary !py-1 !px-3 !text-[11.5px] !rounded-lg whitespace-nowrap shrink-0"
                >
                  {testingProxy ? <Loader2 size={12} className="animate-spin" /> : null}
                  {tr("测试", "Test")}
                </button>
              </div>
            )}

            {uiProxyMode === "auto" && (
              <button
                type="button"
                disabled={testingProxy}
                onClick={() => void runProxyTest("auto")}
                className="btn-secondary !py-1 !px-2.5 !text-[11.5px] !rounded-lg whitespace-nowrap shrink-0"
              >
                {testingProxy ? <Loader2 size={12} className="animate-spin" /> : null}
                {tr("检测系统代理", "Detect Proxy")}
              </button>
            )}
          </div>
        </section>
  );
}
