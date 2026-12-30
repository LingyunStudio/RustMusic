import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Captions,
  FolderOpen,
  Info,
  Keyboard,
  Palette,
  PlayCircle,
  Settings as SettingsIcon,
  SlidersHorizontal,
  SlidersVertical,
} from "lucide-react";
import { api } from "../api";
import ShortcutsSection from "../components/ShortcutsSection";
import ViewShell from "../components/ViewShell";
import { SheepSealBadge } from "../components/sheep/SheepArt";
import { useI18n } from "../i18n";
import { PLATFORM } from "../platform";
import { useStore } from "../store";
import { AboutUpdateSection } from "./settings/AboutUpdateSection";
import { AppearanceLyricsSection } from "./settings/AppearanceLyricsSection";
import { AudioHardwareSections } from "./settings/AudioHardwareSections";
import { GeneralSection } from "./settings/GeneralSection";
import { PlaybackSection } from "./settings/PlaybackSection";
import { StorageSections } from "./settings/StorageSections";
import "./settings/settings.css";

const groups = [
  { id: "general", icon: SlidersHorizontal, zh: "通用", en: "General" },
  { id: "appearance", icon: Palette, zh: "外观", en: "Appearance" },
  { id: "lyrics", icon: Captions, zh: "歌词", en: "Lyrics" },
  { id: "playback", icon: PlayCircle, zh: "播放", en: "Playback" },
  { id: "audio", icon: SlidersVertical, zh: "音效与输出", en: "Audio" },
  { id: "storage", icon: FolderOpen, zh: "存储", en: "Storage" },
  { id: "shortcuts", icon: Keyboard, zh: "快捷键", en: "Shortcuts" },
  { id: "about", icon: Info, zh: "关于", en: "About" },
];

export default function SettingsView() {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isSheep = uiTheme === "sheep";
  const scrollRef = useRef<HTMLDivElement>(null);
  const jumpTarget = useRef<HTMLElement | null>(null);
  const [active, setActive] = useState(groups[0].id);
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

  useLayoutEffect(() => {
    const scroll = scrollRef.current!;
    const sections = Array.from(scroll.querySelectorAll<HTMLElement>("section[id]"));
    const update = () => {
      const atEnd = scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1;
      // 末尾几组可能共用同一个滚动终点，此时保留用户点选的可见分区。
      if (atEnd && jumpTarget.current && jumpTarget.current.offsetTop >= scroll.scrollTop - 1) return;
      jumpTarget.current = null;
      const current = sections.filter((s) => s.offsetTop <= scroll.scrollTop + 32).pop();
      setActive(atEnd ? groups[groups.length - 1].id : (current?.id ?? groups[0].id));
    };
    // 语言、字体大小、文件夹数量变化都会改变各分区的位置。
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    observer.observe(scroll.firstElementChild!);
    scroll.addEventListener("scroll", update);
    return () => {
      observer.disconnect();
      scroll.removeEventListener("scroll", update);
    };
  }, []);

  const jumpTo = (id: string) => {
    const scroll = scrollRef.current;
    const section = scroll?.querySelector<HTMLElement>(`#${id}`);
    if (!scroll || !section) return;
    jumpTarget.current = section;
    scroll.scrollTop = section.offsetTop;
    section.focus({ preventScroll: true });
    setActive(id);
  };

  return (
    <ViewShell
      uiTheme={uiTheme}
      header={
        <h1
          className={`flex items-center gap-2.5 text-[28px] font-extrabold leading-none tracking-tight text-[var(--ink)] ${isSheep ? "sheep-display-title" : ""}`}
        >
          <SettingsIcon size={23} className="text-[var(--accent)]" aria-hidden />
          {tr("设置", "Settings")}
          {isSheep && <SheepSealBadge zh="祥羊主题" en="RAM THEME" />}
        </h1>
      }
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={tr("设置分类", "Settings categories")}>
          {groups.map(({ id, icon: Icon, zh, en }) => (
            <button
              key={id}
              type="button"
              aria-current={active === id ? "location" : undefined}
              aria-controls={id}
              onClick={() => jumpTo(id)}
            >
              <Icon size={16} aria-hidden />
              {tr(zh, en)}
            </button>
          ))}
        </nav>
        <div className="settings-scroll" ref={scrollRef}>
          <div className="settings-body">
            <GeneralSection />
            <AppearanceLyricsSection platform={platform} />
            <PlaybackSection />
            <AudioHardwareSections platform={platform} />
            <StorageSections />
            <ShortcutsSection />
            <AboutUpdateSection appVersion={appVersion} />
          </div>
        </div>
      </div>
    </ViewShell>
  );
}
