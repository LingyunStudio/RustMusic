import { useEffect, useState } from "react";
import { ArrowUpRight, Settings as SettingsIcon } from "lucide-react";
import { api } from "../api";
import ShortcutsSection from "../components/ShortcutsSection";
import { SheepHeaderScenic, SheepSealBadge } from "../components/sheep/SheepArt";
import { useI18n } from "../i18n";
import { PLATFORM } from "../platform";
import { useStore } from "../store";
import { AboutUpdateSection } from "./settings/AboutUpdateSection";
import { AppearanceLyricsSection } from "./settings/AppearanceLyricsSection";
import { AudioHardwareSections } from "./settings/AudioHardwareSections";
import { GeneralSection } from "./settings/GeneralSection";
import { PlaybackSection } from "./settings/PlaybackSection";
import { StorageSections } from "./settings/StorageSections";

const AUTHOR_URL = "https://github.com/LingyunStudio";
const PROJECT_LINKS = [
  { zh: "作者", en: "Author", name: "LingyunStudio", url: AUTHOR_URL },
  { zh: "仓库", en: "Repository", name: "RustMusic", url: `${AUTHOR_URL}/RustMusic` },
];

export default function SettingsView() {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isSkeuo = uiTheme === "skeuo";
  const isLiquid = uiTheme === "liquid";
  const isSheep = uiTheme === "sheep";

  const [appVersion, setAppVersion] = useState("");
  const [platform, setPlatform] = useState<string>(() => PLATFORM);

  useEffect(() => {
    api
      .getAppInfo()
      .then((i) => {
        setAppVersion(i.version);
        if (i.platform) setPlatform(i.platform);
      })
      .catch(() => {});
  }, []);

  const sectionClass = `content-surface anim-row ${
    isLiquid
      ? "liquid-panel !rounded-2xl"
      : isSheep
        ? "sheep-card rounded-2xl"
        : "glass rounded-2xl"
  } p-5 min-w-0`;
  const labelClass = "text-[12.5px] text-[var(--ink-2)] min-w-[96px] shrink-0 whitespace-nowrap";

  return (
    <div className={`relative flex-1 min-h-0 ${isLiquid ? "px-4" : isSheep ? "px-7" : "px-6"}`}>
      {isSheep && (
        <SheepHeaderScenic className="sheep-view-ram" />
      )}
      <div
        className={`relative z-10 w-full h-full max-w-[820px] min-[1300px]:max-w-[1440px] min-[1300px]:mx-auto overflow-y-auto rounded-2xl ${
        isLiquid
          ? "pt-3 pb-[102px]"
          : isSkeuo
            ? "pt-5 pb-[108px]"
            : isSheep
              ? "pt-9 pb-[106px]"
              : "pt-5 pb-[96px]"
        }`}
      >
        {isSheep && (
          <div className="flex items-center gap-2 text-[11px] font-semibold text-[var(--ink-3)] tracking-[0.18em] mb-1">
            <span>RustMusic</span>
            <SheepSealBadge zh="祥羊主题" en="RAM THEME" />
          </div>
        )}
        <h1
          className={
            isLiquid
              ? "text-[24px] font-bold mb-5 flex items-center gap-3 text-[var(--ink)] tracking-tight"
              : isSheep
                ? "sheep-display-title text-[26px] font-bold mb-5 flex items-center gap-2.5"
                : "text-[22px] font-bold mb-5 flex items-center gap-2.5"
          }
        >
          <SettingsIcon size={isLiquid ? 22 : 20} className="text-[var(--accent)] shrink-0" />
          {tr("设置", "Settings")}
        </h1>

        <div className="grid grid-cols-1 min-[1300px]:grid-cols-2 gap-4 items-stretch">
          <GeneralSection sectionClass={sectionClass} labelClass={labelClass} />
          <AppearanceLyricsSection
            sectionClass={sectionClass}
            labelClass={labelClass}
            platform={platform}
          />
          <PlaybackSection sectionClass={sectionClass} labelClass={labelClass} />
          <AudioHardwareSections sectionClass={sectionClass} labelClass={labelClass} platform={platform} />
          <StorageSections sectionClass={sectionClass} labelClass={labelClass} />
          <ShortcutsSection
            sectionClass={`${sectionClass} min-[1300px]:col-span-2`}
            isSkeuo={isSkeuo}
            isLiquid={isLiquid}
            rowIdx={8}
          />
          <AboutUpdateSection
            sectionClass={sectionClass}
            labelClass={labelClass}
            appVersion={appVersion}
          />
        </div>

        <footer className="px-1 pt-4 pb-2">
          <div className="text-[11.5px] text-[var(--ink-3)]">
            RustMusic {appVersion ? `v${appVersion}` : ""} · Rust + Tauri 2 + React ·{" "}
            {tr("跨平台高解析度音频播放器", "Cross-platform Hi-Res Audio Player")}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
            {PROJECT_LINKS.map(({ zh, en, name, url }) => (
              <button
                key={url}
                type="button"
                title={url}
                onClick={() => api.openUrl(url).catch((err) => useStore.getState().toast(String(err), "error"))}
                className="group inline-flex items-center gap-1 rounded-md py-1.5 text-[var(--ink-2)] transition-colors hover:text-[var(--accent-strong)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              >
                {tr(zh, en)}
                <span className="font-medium text-[var(--accent-strong)] underline-offset-2 group-hover:underline">
                  {name}
                </span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </button>
            ))}
          </div>
        </footer>
      </div>
    </div>
  );
}
