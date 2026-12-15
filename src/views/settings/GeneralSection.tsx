import { useI18n } from "../../i18n";
import { useStore } from "../../store";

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
        </section>
  );
}
