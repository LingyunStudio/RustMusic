import { useEffect, useMemo, useState } from "react";
import {
  Folder,
  FolderOpen,
  FolderPlus,
  Headphones,
  Loader2,
  RefreshCw,
  Settings as SettingsIcon,
  Trash2,
} from "lucide-react";
import { useStore } from "../store";
import { api } from "../api";
import { Select } from "../components/Select";
import { PLATFORM } from "../platform";
import { getMenubarLyricsColor, setMenubarLyricsColor } from "../store/menubar";
import {
  getTaskbarLyricsColor,
  getTaskbarLyricsDisplay,
  setTaskbarLyricsColor,
  setTaskbarLyricsDisplay,
} from "../store/taskbar";
import {
  ACCENTS,
  UI_THEMES,
  accentLabel,
  loadCustomAccentHex,
  saveCustomAccentHex,
  uiThemeLabel,
} from "../theme";
import { useI18n } from "../i18n";
import { clearRemoteCoverCache } from "../utils";
import { showUpdateDialog } from "../components/UpdateDialog";
import ShortcutsSection from "../components/ShortcutsSection";

const EQ_FREQS = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];

const PRESETS: { key: string; zh: string; en: string; gains: number[] }[] = [
  { key: "flat", zh: "平直", en: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { key: "pop", zh: "流行", en: "Pop", gains: [-1, 1, 3, 4, 3, 0, -1, -1, -1, -2] },
  { key: "rock", zh: "摇滚", en: "Rock", gains: [4, 3, 2, 0, -1, 0, 2, 4, 4, 3] },
  { key: "classical", zh: "古典", en: "Classical", gains: [3, 2, 0, 0, 0, 0, -2, -2, 0, 3] },
  { key: "jazz", zh: "爵士", en: "Jazz", gains: [2, 1, 0, 2, -1, -1, 0, 1, 2, 3] },
  { key: "electronic", zh: "电子", en: "Electronic", gains: [4, 3, 1, 0, -2, 1, 1, 2, 3, 4] },
  { key: "vocal", zh: "人声", en: "Vocal", gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1] },
];

const CACHE_LIMITS: { bytes: number; label?: string }[] = [
  { bytes: 512 * 1024 * 1024, label: "512 MB" },
  { bytes: 1024 * 1024 * 1024, label: "1 GB" },
  { bytes: 2 * 1024 * 1024 * 1024, label: "2 GB" },
  { bytes: 5 * 1024 * 1024 * 1024, label: "5 GB" },
  { bytes: 0 },
];

/** 缓存占用展示（GB 感知） */
function fmtCache(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const gb = bytes / 1024 / 1024 / 1024;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

export default function SettingsView() {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isSkeuo = uiTheme === "skeuo";
  const isLiquid = uiTheme === "liquid";

  const folders = useStore((s) => s.folders);
  const scan = useStore((s) => s.scan);
  const addFolderByDialog = useStore((s) => s.addFolderByDialog);
  const removeFolder = useStore((s) => s.removeFolder);
  const rescan = useStore((s) => s.rescan);
  const eqGains = useStore((s) => s.eqGains);
  const eqEnabled = useStore((s) => s.eqEnabled);
  const eqPreamp = useStore((s) => s.eqPreamp);
  const eqAntiClip = useStore((s) => s.eqAntiClip);
  const replayGain = useStore((s) => s.replayGain);
  const pitchPreserve = useStore((s) => s.pitchPreserve);
  const setEq = useStore((s) => s.setEq);
  const setReplayGain = useStore((s) => s.setReplayGain);
  const setPitchPreserve = useStore((s) => s.setPitchPreserve);
  const speed = useStore((s) => s.speed);
  const setSpeed = useStore((s) => s.setSpeed);
  const qualities = useStore((s) => s.qualities);
  const setSourceQuality = useStore((s) => s.setSourceQuality);
  const language = useStore((s) => s.language);
  const setLanguage = useStore((s) => s.setLanguage);
  const closeAction = useStore((s) => s.closeAction);
  const setCloseAction = useStore((s) => s.setCloseAction);
  const autoUpdate = useStore((s) => s.autoUpdate);
  const wasapiExclusive = useStore((s) => s.wasapiExclusive);
  const setWasapiExclusive = useStore((s) => s.setWasapiExclusive);
  const setAutoUpdate = useStore((s) => s.setAutoUpdate);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const setUiTheme = useStore((s) => s.setUiTheme);
  const accent = useStore((s) => s.accent);
  const setAccent = useStore((s) => s.setAccent);
  const desktopLyricsOn = useStore((s) => s.desktopLyricsOn);
  const desktopLyricsLock = useStore((s) => s.desktopLyricsLock);
  const openDesktopLyrics = useStore((s) => s.openDesktopLyrics);
  const closeDesktopLyrics = useStore((s) => s.closeDesktopLyrics);
  const unlockDesktopLyrics = useStore((s) => s.unlockDesktopLyrics);
  const dlyricsColors = useStore((s) => s.dlyricsColors);
  const setDlyricsColors = useStore((s) => s.setDlyricsColors);
  const lyricOffsetMs = useStore((s) => s.lyricOffsetMs);
  const setLyricOffsetMs = useStore((s) => s.setLyricOffsetMs);
  const menubarLyricsOn = useStore((s) => s.menubarLyricsOn);
  const setMenubarLyrics = useStore((s) => s.setMenubarLyrics);
  const taskbarLyricsOn = useStore((s) => s.taskbarLyricsOn);
  const setTaskbarLyrics = useStore((s) => s.setTaskbarLyrics);
  const [menubarColor, setMenubarColorState] = useState(() => getMenubarLyricsColor());
  const [installingExt, setInstallingExt] = useState(false);
  const [taskbarColor, setTaskbarColorState] = useState(() => getTaskbarLyricsColor());
  const [taskbarDisplay, setTaskbarDisplayState] = useState(() => getTaskbarLyricsDisplay());
  const [taskbarDisplays, setTaskbarDisplays] = useState<
    { id: string; name: string; primary: boolean; has_taskbar: boolean }[]
  >([]);
  const clearCache = useStore((s) => s.clearCache);
  const cacheLimit = useStore((s) => s.cacheLimit);
  const setCacheLimit = useStore((s) => s.setCacheLimit);
  const cacheBytes = useStore((s) => s.cacheBytes);
  const [saveDir, setSaveDir] = useState("");
  const [saveDirDefault, setSaveDirDefault] = useState("");
  // 挂载时按持久化的增益识别已选预设
  const [preset, setPreset] = useState(() => {
    const hit = PRESETS.find(
      (p) =>
        p.gains.length === eqGains.length &&
        p.gains.every((v, i) => Math.abs(v - eqGains[i]) < 0.01)
    );
    return hit ? hit.key : "custom";
  });
  const [devices, setDevices] = useState<
    { name: string; isDefault: boolean }[]
  >([]);
  const [deviceCurrent, setDeviceCurrent] = useState("");
  const [devicePref, setDevicePref] = useState<string | null>(null);
  const [deviceSwitching, setDeviceSwitching] = useState(false);
  // 自定义强调色（取色器当前值 / 回显上次选择）
  const [customHex, setCustomHex] = useState(loadCustomAccentHex);
  // 关于与更新
  const [appVersion, setAppVersion] = useState("");
  const [platform, setPlatform] = useState<string>(() => PLATFORM);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [cacheDir, setCacheDir] = useState("");
  const [cacheDirIsCustom, setCacheDirIsCustom] = useState(false);
  const [cacheMigrating, setCacheMigrating] = useState(false);

  const refreshDevices = async () => {
    try {
      const d = await api.listOutputDevices();
      setDevices(d.devices);
      setDeviceCurrent(d.current);
      setDevicePref(d.preference);
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    }
  };

  const pickDevice = async (value: string) => {
    setDeviceSwitching(true);
    try {
      await api.setOutputDevice(value === "" ? null : value);
      await refreshDevices();
      useStore.getState().toast(
        value === ""
          ? tr("已跟随系统默认输出设备", "Following system default output device")
          : tr(`输出已切换到「${value}」`, `Output switched to "${value}"`),
        "success"
      );
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      setDeviceSwitching(false);
    }
  };

  useEffect(() => {
    api
      .saveDirGet()
      .then((d) => {
        setSaveDir(d.dir);
        setSaveDirDefault(d.default);
      })
      .catch(() => {});
    api
      .getCacheDir()
      .then((c) => {
        setCacheDir(c.dir);
        setCacheDirIsCustom(c.isCustom);
      })
      .catch(() => {});
    refreshDevices();
    api
      .taskbarLyricsListDisplays()
      .then(setTaskbarDisplays)
      .catch(() => {});
    api
      .getAppInfo()
      .then((i) => {
        setAppVersion(i.version);
        if (i.platform) setPlatform(i.platform);
      })
      .catch(() => {});
    useStore.getState().refreshCacheBytes();
    let unbind: (() => void) | undefined;
    let disposed = false;
    import("../api").then(({ listenEvent }) =>
      listenEvent<{ current: string }>("device://changed", () => {
        if (!disposed) refreshDevices();
      }).then((u) => {
        if (disposed) u();
        else unbind = u;
      })
    );
    return () => {
      disposed = true;
      unbind?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickSaveDir = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: true,
        multiple: false,
        title: tr("选择下载保存目录", "Select Download Folder"),
      });
      if (!selected || typeof selected !== "string") return;
      await api.saveDirSet(selected);
      setSaveDir(selected);
      useStore.getState().toast(tr("下载目录已更新", "Download folder updated"), "success");
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    }
  };

  const applyCacheDir = async (nextDir: string | null) => {
    if (cacheMigrating) return;
    setCacheMigrating(true);
    try {
      const res = await api.setCacheDir(nextDir);
      setCacheDir(res.dir);
      setCacheDirIsCustom(res.isCustom);
      clearRemoteCoverCache();
      useStore.getState().refreshCacheBytes();
      const baseMsg =
        res.moved > 0
          ? tr(
              `缓存目录已更新，已迁移 ${res.moved} 个缓存文件`,
              `Cache folder updated; migrated ${res.moved} ${res.moved === 1 ? "file" : "files"}`
            )
          : tr("缓存目录已更新", "Cache folder updated");
      const fullMsg =
        res.skipped > 0
          ? `${baseMsg}${tr(
              `（${res.skipped} 个正在使用的文件保留在原处）`,
              ` (${res.skipped} in-use ${res.skipped === 1 ? "file" : "files"} kept at old path)`
            )}`
          : baseMsg;
      useStore.getState().toast(fullMsg, "success");
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      setCacheMigrating(false);
    }
  };

  const pickCacheDir = async () => {
    if (cacheMigrating) return;
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: true,
        multiple: false,
        title: tr("选择缓存目录（旧缓存将自动迁移）", "Select Cache Folder (Existing cache will be migrated)"),
      });
      if (!selected || typeof selected !== "string") return;
      await applyCacheDir(selected);
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    }
  };

  const setBand = (i: number, v: number) => {
    const g = [...eqGains];
    g[i] = v;
    setEq(g, eqEnabled);
    setPreset("custom");
  };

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

  const sectionClass = `anim-row ${isLiquid ? "liquid-panel !rounded-2xl" : "glass rounded-2xl"} p-5 min-w-0`;
  const labelClass = "text-[12.5px] text-[var(--ink-2)] min-w-[96px] shrink-0 whitespace-nowrap";

  return (
    <div
      className={`flex-1 min-h-0 overflow-y-auto ${
        isLiquid
          ? "pl-4 pr-4 pt-3 pb-[102px]"
          : isSkeuo
            ? "px-6 pt-5 pb-[108px]"
            : "px-6 pt-5 pb-[96px]"
      }`}
    >
      <div className="w-full max-w-[820px] min-[1300px]:max-w-[1440px] min-[1300px]:mx-auto">
      <h1
        className={
          isLiquid
            ? "text-[24px] font-bold flex items-center gap-3 mb-5 text-[var(--ink)] tracking-tight"
            : "text-[22px] font-bold flex items-center gap-2.5 mb-5"
        }
      >
        <SettingsIcon size={isLiquid ? 22 : 20} className="text-[var(--accent)] shrink-0" />
        {tr("设置", "Settings")}
      </h1>

      {/* 宽屏/全屏（>=1300px）行对齐对称双列 Bento 排版：每行左右等高无缺口；默认 1280 及更窄保持单列 */}
      <div className="grid grid-cols-1 min-[1300px]:grid-cols-2 gap-4 items-stretch">
        {/* 顶部通栏：通用（宽屏横向并排，紧凑不占纵向空间） */}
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

        {/* 第一行左：外观 */}
        <section style={{ ["--row-idx" as string]: 1 }} className={`${sectionClass} h-full flex flex-col`}>
          <h2 className="text-[14.5px] font-semibold mb-4">{tr("外观", "Appearance")}</h2>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4">
            <span className={labelClass}>
              {tr("界面风格", "UI Style")}
            </span>
            <div className={isSkeuo ? "skeuo-segmented" : "flex items-center gap-1.5 flex-wrap"}>
              {UI_THEMES.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setUiTheme(t.key)}
                  className={
                    isSkeuo
                      ? `skeuo-segmented-btn ${uiTheme === t.key ? "active" : ""}`
                      : `px-3.5 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          uiTheme === t.key
                            ? "text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                  style={!isSkeuo && uiTheme === t.key ? { background: "var(--accent-weak)" } : undefined}
                >
                  {uiThemeLabel(t)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4">
            <span className={labelClass}>
              {tr("界面模式", "Color Mode")}
            </span>
            <div className={isSkeuo ? "skeuo-segmented" : "flex items-center gap-1.5 flex-wrap"}>
              {(
                [
                  { key: "light", label: tr("浅色", "Light") },
                  { key: "dark", label: tr("深色", "Dark") },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  onClick={() => setTheme(t.key)}
                  className={
                    isSkeuo
                      ? `skeuo-segmented-btn ${theme === t.key ? "active" : ""}`
                      : `px-3.5 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          theme === t.key
                            ? "text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                  style={
                    !isSkeuo && theme === t.key
                      ? { background: "var(--accent-weak)" }
                      : undefined
                  }
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className={labelClass}>
              {tr("强调色", "Accent Color")}
            </span>
            <div className="flex items-center gap-2 flex-wrap">
              {ACCENTS.map((a) => (
                <button
                  key={a.key}
                  onClick={() => setAccent(a.key)}
                  title={accentLabel(a)}
                  className={
                    isSkeuo
                      ? `w-7 h-7 rounded-full transition-all hover:scale-110 active:scale-95 ${
                          accent === a.key ? "ring-2 ring-offset-2 scale-105" : ""
                        }`
                      : `w-7 h-7 rounded-full transition-transform hover:scale-110 ${
                          accent === a.key ? "ring-2 ring-offset-2" : ""
                        }`
                  }
                  style={{
                    background: `linear-gradient(135deg, ${a.base}, ${a.strong})`,
                    ...(isSkeuo
                      ? {
                          border: "1px solid rgba(0, 0, 0, 0.35)",
                          boxShadow:
                            "0 2px 5px rgba(0,0,0,0.35), inset 0 1px 1px rgba(255,255,255,0.6), inset 0 -1px 2px rgba(0,0,0,0.35)",
                        }
                      : {}),
                    ["--tw-ring-color" as string]: a.base,
                    ["--tw-ring-offset-color" as string]: "var(--bg)",
                  }}
                />
              ))}

              {/* 自定义取色盘 */}
              <label
                title={tr("自定义颜色", "Custom color")}
                className={`relative w-7 h-7 rounded-full cursor-pointer transition-transform hover:scale-110 ${
                  accent.startsWith("custom:") ? "ring-2 ring-offset-2" : ""
                }`}
                style={{
                  background: `conic-gradient(#f71, #ee4, #4d5, #4cd, #55f, #a4e, #f71)`,
                  boxShadow: "inset 0 0 0 3.5px var(--bg)",
                  ["--tw-ring-color" as string]: "var(--accent)",
                  ["--tw-ring-offset-color" as string]: "var(--bg)",
                }}
              >
                <input
                  type="color"
                  value={customHex}
                  onChange={(e) => {
                    const hex = e.target.value;
                    setCustomHex(hex);
                    saveCustomAccentHex(hex);
                    setAccent(`custom:${hex}`);
                  }}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
              </label>
            </div>
          </div>

          {/* 桌面歌词开关 */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-4 pt-4 border-t border-[var(--line)]">
            <span className={labelClass}>
              {tr("桌面歌词", "Desktop Lyrics")}
            </span>
            <button
              className={
                isSkeuo
                  ? `skeuo-pill ${desktopLyricsOn ? "active" : ""}`
                  : `px-3.5 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                      desktopLyricsOn
                        ? "text-[var(--accent-strong)] font-medium"
                        : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                    }`
              }
              style={!isSkeuo && desktopLyricsOn ? { background: "var(--accent-weak)" } : undefined}
              onClick={() =>
                desktopLyricsOn
                  ? desktopLyricsLock
                    ? unlockDesktopLyrics()
                    : closeDesktopLyrics()
                  : openDesktopLyrics()
              }
            >
              {desktopLyricsOn
                ? desktopLyricsLock
                  ? tr("已锁定（点按解锁）", "Locked (Click to Unlock)")
                  : tr("已开启", "On")
                : tr("已关闭", "Off")}
            </button>
            <span className="text-[11.5px] text-[var(--ink-3)] min-w-[170px] flex-1 leading-snug">
              {tr("快捷键 L：开启 / 关闭 / 解锁", "Shortcut L: Toggle / Unlock")}
            </span>
          </div>

          {/* 桌面歌词配色 */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-3 pl-0">
            <span className={labelClass}>
              {tr("桌面歌词配色", "Lyrics Colors")}
            </span>
            <LyricColorPickers
              values={dlyricsColors}
              onChange={(k, v) => setDlyricsColors({ ...dlyricsColors, [k]: v })}
            />
          </div>

          {/* 歌词时间偏移微调（蓝牙延迟等场景可手动延后/提前） */}
          <div className="mt-4 pt-4 border-t border-[var(--line)]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className={labelClass}>
                {tr("歌词偏移", "Lyrics Offset")}
              </span>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  className="btn-secondary !py-1 !px-2.5 !text-[11.5px] whitespace-nowrap shrink-0"
                  onClick={() => setLyricOffsetMs(lyricOffsetMs - 50)}
                  title={tr("延后 50ms（歌词偏快时点此）", "Delay 50ms (if lyrics are early)")}
                >
                  -50ms
                </button>
                <span className="text-[12px] text-[var(--ink)] tabular-nums min-w-[84px] text-center whitespace-nowrap shrink-0">
                  {lyricOffsetMs === 0
                    ? "0 ms"
                    : lyricOffsetMs < 0
                      ? tr(`延后 ${-lyricOffsetMs}ms`, `Delay ${-lyricOffsetMs}ms`)
                      : tr(`提前 ${lyricOffsetMs}ms`, `Ahead ${lyricOffsetMs}ms`)}
                </span>
                <button
                  className="btn-secondary !py-1 !px-2.5 !text-[11.5px] whitespace-nowrap shrink-0"
                  onClick={() => setLyricOffsetMs(lyricOffsetMs + 50)}
                  title={tr("提前 50ms（歌词偏慢时点此）", "Advance 50ms (if lyrics are late)")}
                >
                  +50ms
                </button>
                {lyricOffsetMs !== 0 && (
                  <button
                    className="btn-secondary !py-1 !px-2.5 !text-[11px] ml-1 whitespace-nowrap shrink-0"
                    onClick={() => setLyricOffsetMs(0)}
                  >
                    {tr("归零", "Reset")}
                  </button>
                )}
              </div>
            </div>
            <p className="text-[11.5px] text-[var(--ink-3)] mt-2 leading-relaxed">
              {tr(
                "已自动补偿声卡缓冲；使用蓝牙耳机等高延迟设备时可继续调负延后。",
                "Audio buffer delay is auto-compensated; lower further for high-latency Bluetooth headphones."
              )}
            </p>
          </div>

          {/* 菜单栏歌词（Linux/GNOME 顶栏） */}
          {platform === "linux" && (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mt-4 pt-4 border-t border-[var(--line)]">
                <span className={labelClass}>
                  {tr("菜单栏歌词", "Top Bar Lyrics")}
                </span>
                <button
                  className={
                    isSkeuo
                      ? `skeuo-pill ${menubarLyricsOn ? "active" : ""}`
                      : `px-3.5 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          menubarLyricsOn
                            ? "text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                  style={!isSkeuo && menubarLyricsOn ? { background: "var(--accent-weak)" } : undefined}
                  onClick={() => setMenubarLyrics(!menubarLyricsOn)}
                >
                  {menubarLyricsOn ? tr("已开启", "On") : tr("已关闭", "Off")}
                </button>
                <button
                  className="btn-secondary !py-1 !px-2.5 !text-[11px] whitespace-nowrap shrink-0"
                  disabled={installingExt}
                  onClick={async () => {
                    setInstallingExt(true);
                    try {
                      useStore.getState().toast(await api.menubarExtensionInstall(), "info");
                    } catch (e) {
                      useStore.getState().toast(String(e), "error");
                    } finally {
                      setInstallingExt(false);
                    }
                  }}
                >
                  {installingExt
                    ? tr("安装中…", "Installing…")
                    : tr("安装 GNOME 扩展", "Install GNOME Extension")}
                </button>
                <label
                  className="relative w-7 h-7 shrink-0 overflow-hidden rounded-full cursor-pointer transition-transform hover:scale-110"
                  style={{
                    background: menubarColor || "var(--shade-strong)",
                    boxShadow: "0 0 0 1px var(--line), inset 0 0 0 1px rgba(0,0,0,0.06)",
                  }}
                  title={tr("顶栏歌词颜色", "Top bar lyrics color")}
                >
                  {!menubarColor && (
                    <span className="absolute inset-0 flex items-center justify-center text-[9px] text-[var(--ink-3)]">
                      {tr("默认", "Auto")}
                    </span>
                  )}
                  <input
                    type="color"
                    value={menubarColor || "#ffffff"}
                    onChange={(e) => {
                      setMenubarColorState(e.target.value);
                      setMenubarLyricsColor(e.target.value);
                    }}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                </label>
                {menubarColor && (
                  <button
                    className="btn-secondary !py-1 !px-2.5 !text-[11px] whitespace-nowrap shrink-0"
                    onClick={() => {
                      setMenubarColorState("");
                      setMenubarLyricsColor("");
                    }}
                  >
                    {tr("默认", "Default")}
                  </button>
                )}
              </div>
              <p className="text-[11.5px] text-[var(--ink-3)] mt-2 leading-relaxed">
                {tr(
                  "在系统顶栏显示当前歌词行，与悬浮歌词相互独立；色块可自定义文字颜色（默认跟随顶栏主题）。首次使用先点「安装 GNOME 扩展」；Wayland 下安装后需注销并重新登录一次扩展才会出现。",
                  'Shows the current lyric line in the system top bar independently from desktop lyrics. Color follows your top bar theme by default. Click "Install GNOME Extension" first (on Wayland, log out and back in for it to appear).'
                )}
              </p>
            </>
          )}

          {/* 任务栏歌词（Windows） */}
          {platform === "windows" && (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mt-4 pt-4 border-t border-[var(--line)]">
                <span className={labelClass}>
                  {tr("任务栏歌词", "Taskbar Lyrics")}
                </span>
                <button
                  className={
                    isSkeuo
                      ? `skeuo-pill ${taskbarLyricsOn ? "active" : ""}`
                      : `px-3.5 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          taskbarLyricsOn
                            ? "text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                  style={!isSkeuo && taskbarLyricsOn ? { background: "var(--accent-weak)" } : undefined}
                  onClick={() => setTaskbarLyrics(!taskbarLyricsOn)}
                >
                  {taskbarLyricsOn ? tr("已开启", "On") : tr("已关闭", "Off")}
                </button>
                <Select
                  value={taskbarDisplay}
                  className="!h-7 !text-[11.5px] min-w-[160px] flex-1 max-w-[260px]"
                  options={[
                    { value: "all", label: tr("全部显示器", "All Displays") },
                    ...taskbarDisplays.map((d) => ({
                      value: d.id,
                      label: `${d.primary ? tr("主显示器", "Primary") : tr("副屏", "Secondary")} · ${d.name}${d.has_taskbar ? "" : tr("（无任务栏）", " (No taskbar)")}`,
                    })),
                  ]}
                  onChange={(v) => {
                    setTaskbarDisplayState(v);
                    setTaskbarLyricsDisplay(v);
                  }}
                />
                <label
                  className="relative w-7 h-7 shrink-0 overflow-hidden rounded-full cursor-pointer transition-transform hover:scale-110"
                  style={{
                    background: taskbarColor || "var(--shade-strong)",
                    boxShadow: "0 0 0 1px var(--line), inset 0 0 0 1px rgba(0,0,0,0.06)",
                  }}
                  title={tr("任务栏歌词颜色", "Taskbar lyrics color")}
                >
                  {!taskbarColor && (
                    <span className="absolute inset-0 flex items-center justify-center text-[9px] text-[var(--ink-3)]">
                      {tr("默认", "Auto")}
                    </span>
                  )}
                  <input
                    type="color"
                    value={taskbarColor || "#ffffff"}
                    onChange={(e) => {
                      setTaskbarColorState(e.target.value);
                      setTaskbarLyricsColor(e.target.value);
                    }}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                </label>
                {taskbarColor && (
                  <button
                    className="btn-secondary !py-1 !px-2.5 !text-[11px] whitespace-nowrap shrink-0"
                    onClick={() => {
                      setTaskbarColorState("");
                      setTaskbarLyricsColor("");
                    }}
                  >
                    {tr("默认", "Default")}
                  </button>
                )}
              </div>
            </>
          )}
        </section>

        {/* 第一行右：播放（与外观自然高度相近，行底齐平） */}
        <section style={{ ["--row-idx" as string]: 2 }} className={`${sectionClass} h-full flex flex-col`}>
          <h2 className="text-[14.5px] font-semibold mb-4">{tr("播放", "Playback")}</h2>
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2 mb-4">
            <span className={`${labelClass} pt-1.5`}>
              {tr("网易云音质", "NetEase Quality")}
            </span>
            <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-[220px]">
              {(
                [
                  { value: "standard", label: tr("标准", "Standard"), desc: "128k" },
                  { value: "higher", label: tr("较高", "Higher"), desc: "192k" },
                  { value: "high", label: tr("极高", "Very High"), desc: "320k · VIP" },
                  { value: "lossless", label: tr("无损", "Lossless"), desc: "FLAC · VIP" },
                  { value: "hires", label: "Hi-Res", desc: "24bit · VIP" },
                  { value: "jyeffect", label: tr("高清环绕声", "Surround"), desc: "VIP" },
                  { value: "sky", label: tr("沉浸环绕声", "Spatial"), desc: "SVIP" },
                  { value: "jymaster", label: tr("超清母带", "Master"), desc: "SVIP" },
                ] as const
              ).map((o) => (
                <button
                  key={o.value}
                  onClick={() => setSourceQuality("netease", o.value)}
                  className={
                    isSkeuo
                      ? `skeuo-pill ${qualities.netease === o.value ? "active" : ""}`
                      : `px-3 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          qualities.netease === o.value
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {o.label}
                  <span className="ml-1 text-[10px] opacity-70">{o.desc}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2 mb-4">
            <span className={`${labelClass} pt-1.5`}>
              {tr("QQ 音质", "QQ Quality")}
            </span>
            <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-[220px]">
              {(
                [
                  { value: "standard", label: tr("标准", "Standard"), desc: "128k" },
                  { value: "high", label: tr("HQ 高品质", "HQ High"), desc: "320k · VIP" },
                  { value: "lossless", label: tr("SQ 无损", "SQ Lossless"), desc: "FLAC · VIP" },
                  { value: "hires", label: "Hi-Res", desc: "24bit · VIP" },
                  { value: "atmos_2", label: tr("臻品音质 2.0", "Supreme 2.0"), desc: "SVIP" },
                  { value: "atmos", label: tr("臻品全景声", "Atmos"), desc: "SVIP" },
                  { value: "master", label: tr("臻品母带", "Master"), desc: "192kHz · SVIP" },
                ] as const
              ).map((o) => (
                <button
                  key={o.value}
                  onClick={() => setSourceQuality("qq", o.value)}
                  className={
                    isSkeuo
                      ? `skeuo-pill ${qualities.qq === o.value ? "active" : ""}`
                      : `px-3 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          qualities.qq === o.value
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {o.label}
                  <span className="ml-1 text-[10px] opacity-70">{o.desc}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2 mb-4">
            <span className={`${labelClass} pt-1.5`}>
              {tr("酷狗音质", "Kugou Quality")}
            </span>
            <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-[220px]">
              {(
                [
                  { value: "standard", label: tr("标准", "Standard"), desc: "128k" },
                  { value: "high", label: tr("HQ 高品", "HQ High"), desc: "320k · VIP" },
                  { value: "lossless", label: tr("SQ 无损", "SQ Lossless"), desc: "FLAC · VIP" },
                  { value: "hires", label: "Hi-Res", desc: "24bit · VIP" },
                  { value: "viper_clear", label: tr("蝰蛇超清", "Viper Clear"), desc: "SVIP" },
                  { value: "viper_atmos", label: tr("蝰蛇全景声", "Viper Atmos"), desc: "SVIP" },
                  { value: "viper_tape", label: tr("蝰蛇母带", "Viper Master"), desc: "SVIP" },
                ] as const
              ).map((o) => (
                <button
                  key={o.value}
                  onClick={() => setSourceQuality("kugou", o.value)}
                  className={
                    isSkeuo
                      ? `skeuo-pill ${qualities.kugou === o.value ? "active" : ""}`
                      : `px-3 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          qualities.kugou === o.value
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {o.label}
                  <span className="ml-1 text-[10px] opacity-70">{o.desc}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-auto pt-4 border-t border-[var(--line)]">
            <span className={labelClass}>
              {tr("播放速度", "Playback Speed")}
            </span>
            <input
              type="range"
              min={0.5}
              max={2}
              step={0.05}
              value={speed}
              onChange={(e) => setSpeed(parseFloat(e.target.value))}
              className="flex-1 min-w-[120px]"
              style={{ ["--fill" as string]: `${((speed - 0.5) / 1.5) * 100}%` }}
            />
            <span className="text-[12px] text-[var(--ink)] tabular-nums w-10 text-right shrink-0 whitespace-nowrap">
              {speed.toFixed(2)}x
            </span>
            {speed !== 1 && (
              <button
                className="btn-secondary !py-1 !px-2 !text-[11px] shrink-0"
                onClick={() => setSpeed(1)}
              >
                1.0x
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mt-3 pt-3 border-t border-[var(--line)]">
            <span className={labelClass}>{tr("音频增强", "Audio DSP")}</span>
            <button
              onClick={() => setPitchPreserve(!pitchPreserve)}
              title={tr("倍速播放时通过实时 WSOLA 算法保持人声与乐器原始音高不变调", "Keep original vocal & instrument pitch via real-time WSOLA time-stretching")}
              className={
                isSkeuo
                  ? `skeuo-pill ${pitchPreserve ? "active" : ""}`
                  : `px-3 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                      pitchPreserve
                        ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                        : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                    }`
              }
            >
              {tr("倍速保持原调", "Keep Pitch")}
            </button>
            <button
              onClick={() => setReplayGain(!replayGain)}
              title={tr("自动读取本地/缓存曲目 ReplayGain / R128 标签平衡不同专辑响度", "Normalize volume across tracks using ReplayGain / R128 loudness tags")}
              className={
                isSkeuo
                  ? `skeuo-pill ${replayGain ? "active" : ""}`
                  : `px-3 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                      replayGain
                        ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                        : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                    }`
              }
            >
              {tr("响度均衡 (ReplayGain)", "ReplayGain")}
            </button>
          </div>
        </section>

        {/* 第二行左：均衡器 */}
        <section style={{ ["--row-idx" as string]: 3 }} className={`${sectionClass} h-full flex flex-col`}>
          <div className="flex flex-wrap items-center justify-between gap-2.5 mb-4">
            <h2 className="text-[14.5px] font-semibold whitespace-nowrap shrink-0">
              {tr("均衡器", "Equalizer")}
              <span className="ml-2 text-[11.5px] font-normal text-[var(--ink-2)]">
                {tr("10 段", "10-Band")}
              </span>
            </h2>
            <div className="flex items-center gap-1.5 flex-wrap">
              {PRESETS.map((p) => (
                <button
                  key={p.key}
                  onClick={() => {
                    setEq(p.gains, eqEnabled);
                    setPreset(p.key);
                  }}
                  className={
                    isSkeuo
                      ? `skeuo-pill !py-1 !px-2.5 !text-[11.5px] ${preset === p.key ? "active" : ""}`
                      : `px-2.5 py-1 rounded-full text-[11.5px] whitespace-nowrap shrink-0 transition-colors ${
                          preset === p.key
                            ? "bg-[var(--shade-strong)] text-[var(--ink)]"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {tr(p.zh, p.en)}
                </button>
              ))}
              <button
                onClick={() => {}}
                className={
                  isSkeuo
                    ? `skeuo-pill !py-1 !px-2.5 !text-[11.5px] ${preset === "custom" ? "active" : ""}`
                    : `px-2.5 py-1 rounded-full text-[11.5px] whitespace-nowrap shrink-0 transition-colors ${
                        preset === "custom"
                          ? "bg-[var(--shade-strong)] text-[var(--ink)]"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                      }`
                }
              >
                {tr("自定义", "Custom")}
              </button>
              {isSkeuo ? (
                <button
                  className={`skeuo-switch ml-1 shrink-0 ${eqEnabled ? "active" : ""}`}
                  onClick={() => setEq(eqGains, !eqEnabled)}
                  title={eqEnabled ? tr("关闭均衡器", "Disable EQ") : tr("启用均衡器", "Enable EQ")}
                >
                  <span className="skeuo-switch-thumb" />
                </button>
              ) : (
                <button
                  className={`ml-1 relative w-10 h-[22px] rounded-full shrink-0 transition-colors ${
                    eqEnabled ? "bg-[var(--accent)]" : "bg-[var(--shade-strong)]"
                  }`}
                  onClick={() => setEq(eqGains, !eqEnabled)}
                  title={eqEnabled ? tr("关闭均衡器", "Disable EQ") : tr("启用均衡器", "Enable EQ")}
                >
                  <span
                    className={`absolute top-[3px] w-4 h-4 rounded-full bg-white shadow transition-all ${
                      eqEnabled ? "left-[21px]" : "left-[3px]"
                    }`}
                  />
                </button>
              )}
            </div>
          </div>
          <div className={`flex justify-between gap-1.5 overflow-x-auto pb-1 my-auto ${eqEnabled ? "" : "opacity-40"}`}>
            {/* 前置增益 Preamp 滑杆（带垂直分隔线） */}
            <div className="flex flex-col items-center gap-1.5 min-w-[38px] pr-2 mr-1 border-r border-[var(--line)]">
              <span className="text-[10.5px] text-[var(--accent-strong)] font-medium tabular-nums whitespace-nowrap">
                {eqPreamp > 0 ? "+" : ""}
                {eqPreamp.toFixed(0)}
              </span>
              <VSlider
                value={eqPreamp}
                min={-12}
                max={12}
                isSkeuo={isSkeuo}
                onChange={(v) => setEq(eqGains, eqEnabled, Math.round(v), eqAntiClip)}
              />
              <span className="text-[10px] text-[var(--ink-2)] whitespace-nowrap">
                {tr("前置", "Pre")}
              </span>
            </div>
            {EQ_FREQS.map((label, i) => (
              <div key={label} className="flex flex-col items-center gap-1.5 flex-1 min-w-[30px]">
                <span className="text-[10.5px] text-[var(--ink-2)] tabular-nums whitespace-nowrap">
                  {eqGains[i] > 0 ? "+" : ""}
                  {eqGains[i].toFixed(0)}
                </span>
                <VSlider
                  value={eqGains[i]}
                  min={-12}
                  max={12}
                  isSkeuo={isSkeuo}
                  onChange={(v) => setBand(i, Math.round(v))}
                />
                <span className="text-[10.5px] text-[var(--ink-3)] whitespace-nowrap">{label}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 mt-3 pt-3 border-t border-[var(--line)]">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setEq(eqGains, eqEnabled, eqPreamp, !eqAntiClip)}
                className={
                  isSkeuo
                    ? `skeuo-pill !py-1 !px-2.5 !text-[11.5px] ${eqAntiClip ? "active" : ""}`
                    : `px-2.5 py-1 rounded-full text-[11.5px] whitespace-nowrap transition-colors ${
                        eqAntiClip
                          ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                      }`
                }
              >
                {tr("防削波软限幅", "Soft Anti-Clip")}
              </button>
              {eqPreamp !== 0 && (
                <button
                  onClick={() => setEq(eqGains, eqEnabled, 0, eqAntiClip)}
                  className="btn-secondary !py-0.5 !px-2 !text-[11px]"
                >
                  {tr("前置归零", "Reset Preamp")}
                </button>
              )}
            </div>
            <span className="text-[11px] text-[var(--ink-3)]">
              {tr("正增益超峰自动软饱和，消除爆音破音", "Prevents digital clipping on EQ boost")}
            </span>
          </div>
        </section>

        {/* 第二行右：输出设备（与均衡器同属音频输出，高度齐平） */}
        <section style={{ ["--row-idx" as string]: 4 }} className={`${sectionClass} h-full flex flex-col`}>
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[14.5px] font-semibold">{tr("输出设备", "Output Device")}</h2>
            <button
              className="btn-ghost w-7 h-7 shrink-0"
              onClick={refreshDevices}
              title={tr("刷新设备列表", "Refresh device list")}
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <div className="flex items-center gap-3 min-w-0">
            <Headphones size={14} className="text-[var(--ink-2)] shrink-0" />
            <Select
              className="flex-1 min-w-0"
              disabled={deviceSwitching}
              value={devicePref ?? ""}
              onChange={(v) => pickDevice(v)}
              options={[
                {
                  value: "",
                  label: tr(
                    `跟随系统默认${deviceCurrent && devicePref == null ? `（${deviceCurrent}）` : ""}`,
                    `Follow System Default${deviceCurrent && devicePref == null ? ` (${deviceCurrent})` : ""}`
                  ),
                },
                ...devices.map((d) => ({
                  value: d.name,
                  label: `${d.name}${d.isDefault ? tr("（系统默认）", " (System Default)") : ""}`,
                })),
              ]}
            />
            {deviceSwitching && (
              <Loader2 size={14} className="animate-spin text-[var(--accent)] shrink-0" />
            )}
          </div>
          {platform === "windows" && (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mt-4 pt-4 border-t border-[var(--line)]">
                <span className={labelClass}>
                  {tr("独占模式", "Exclusive Mode")}
                </span>
                {isSkeuo ? (
                  <button
                    className={`skeuo-switch shrink-0 ${wasapiExclusive ? "active" : ""}`}
                    onClick={() => setWasapiExclusive(!wasapiExclusive)}
                    title={
                      wasapiExclusive
                        ? tr("关闭 WASAPI 独占模式", "Disable WASAPI Exclusive")
                        : tr("开启 WASAPI 独占模式", "Enable WASAPI Exclusive")
                    }
                  >
                    <span className="skeuo-switch-thumb" />
                  </button>
                ) : (
                  <button
                    className={`relative w-10 h-[22px] rounded-full shrink-0 transition-colors ${
                      wasapiExclusive ? "bg-[var(--accent)]" : "bg-[var(--shade-strong)]"
                    }`}
                    onClick={() => setWasapiExclusive(!wasapiExclusive)}
                    title={
                      wasapiExclusive
                        ? tr("关闭 WASAPI 独占模式", "Disable WASAPI Exclusive")
                        : tr("开启 WASAPI 独占模式", "Enable WASAPI Exclusive")
                    }
                  >
                    <span
                      className={`absolute top-[3px] w-4 h-4 rounded-full bg-white shadow transition-all ${
                        wasapiExclusive ? "left-[21px]" : "left-[3px]"
                      }`}
                    />
                  </button>
                )}
                <span className="text-[11.5px] text-[var(--ink-3)] min-w-[200px] flex-1 leading-snug">
                  {tr(
                    "绕过系统混音器直连声卡（WASAPI Exclusive）",
                    "Bypass Windows mixer directly to audio device (WASAPI Exclusive)"
                  )}
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--ink-3)] mt-2 leading-relaxed">
                {tr(
                  "独占声卡直通输出以保留原始音质；开启后下一首生效，期间其它应用将暂时静音，不支持的设备会自动回退普通模式。",
                  "Bit-perfect direct audio output. Takes effect on the next track, mutes other apps while active, and falls back to shared mode if unsupported."
                )}
              </p>
            </>
          )}
        </section>

        {/* 第三行左：音乐文件夹 + 下载保存目录（纵向组合撑满行高，与右侧缓存精确齐底，绝无 L 型缺口） */}
        <div className="flex flex-col gap-4 h-full min-w-0">
        {/* 音乐文件夹 */}
        <section style={{ ["--row-idx" as string]: 5 }} className={`${sectionClass} flex-1 flex flex-col`}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-[14.5px] font-semibold whitespace-nowrap">{tr("音乐文件夹", "Music Folders")}</h2>
            <div className="flex items-center gap-2 flex-wrap">
              {scan.active && (
                <span className="text-[12px] text-[var(--accent)] flex items-center gap-1.5 whitespace-nowrap">
                  <Loader2 size={12} className="animate-spin shrink-0" />
                  {scan.total ? `${scan.done}/${scan.total}` : tr("扫描中…", "Scanning…")}
                </span>
              )}
              <button className="btn-secondary !py-1.5 !px-3 whitespace-nowrap shrink-0" onClick={rescan}>
                <RefreshCw size={12.5} />
                {tr("重新扫描", "Rescan")}
              </button>
              <button className="btn-primary !py-1.5 !px-3 whitespace-nowrap shrink-0" onClick={addFolderByDialog}>
                <FolderPlus size={13} />
                {tr("添加文件夹", "Add Folder")}
              </button>
            </div>
          </div>
          {folders.length ? (
            <div className="flex flex-col gap-1.5">
              {folders.map((f) => (
                <div
                  key={f.id}
                  className={`flex flex-wrap items-center gap-2 py-2 px-3 rounded-lg transition-colors ${
                    isLiquid
                      ? "bg-[var(--shade)] hover:bg-[var(--shade-hover)]"
                      : "bg-white/[0.03] hover:bg-[var(--shade)]"
                  }`}
                >
                  <div className="flex items-center gap-2 flex-1 min-w-[180px]">
                    <Folder size={14} className="text-[var(--ink-2)] shrink-0" />
                    <span
                      className="text-[12.5px] text-[var(--ink)] truncate flex-1 min-w-0"
                      title={f.path}
                    >
                      {f.path}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      className="btn-secondary !py-1 !px-2.5 text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      onClick={() =>
                        api.openFolder(f.path).catch((e) => useStore.getState().toast(String(e), "error"))
                      }
                      title={tr("在文件管理器中打开", "Open in File Manager")}
                    >
                      <FolderOpen size={13} />
                      {tr("打开目录", "Open")}
                    </button>
                    <button
                      className="btn-secondary !py-1 !px-2.5 text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:!text-[#d9463e]"
                      onClick={() => removeFolder(f.id)}
                      title={tr("移除（不会删除文件）", "Remove folder (files stay on disk)")}
                    >
                      <Trash2 size={13} />
                      {tr("移除", "Remove")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[12.5px] text-[var(--ink-2)] py-2 leading-relaxed">
              {tr(
                "还没有添加文件夹。也可以直接把文件 / 文件夹拖进窗口。",
                "No folders added yet. You can also drag and drop files or folders here."
              )}
            </div>
          )}
        </section>

        {/* 下载目录 */}
        <section style={{ ["--row-idx" as string]: 6 }} className={sectionClass}>
          <h2 className="text-[14.5px] font-semibold mb-3">{tr("下载保存目录", "Download Folder")}</h2>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 flex-1 min-w-[180px]">
              <Folder size={14} className="text-[var(--ink-2)] shrink-0" />
              <span
                className="text-[12.5px] text-[var(--ink)] truncate flex-1 min-w-0"
                title={saveDir || saveDirDefault}
              >
                {saveDir || saveDirDefault}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                className="btn-secondary !py-1.5 !px-3 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                onClick={() => {
                  const target = saveDir || saveDirDefault;
                  if (target) {
                    api.openFolder(target).catch((e) => useStore.getState().toast(String(e), "error"));
                  }
                }}
                title={tr("在资源管理器中显示", "Open in File Manager")}
              >
                <FolderOpen size={13} />
                {tr("打开目录", "Open Folder")}
              </button>
              <button className="btn-secondary !py-1.5 !px-3 whitespace-nowrap shrink-0" onClick={pickSaveDir}>
                {tr("更改目录", "Change Folder")}
              </button>
            </div>
          </div>
          <p className="text-[11.5px] text-[var(--ink-3)] mt-2 leading-relaxed">
            {tr(
              "在线歌曲“下载到本地”及歌单批量下载将保存到此目录（歌单自动建同名子目录），并自动加入资料库。",
              'Online tracks and batch playlist downloads are saved here (playlists auto-create subfolders) and added to your library.'
            )}
          </p>
        </section>
        </div>

        {/* 第三行右：缓存 */}
        <section style={{ ["--row-idx" as string]: 7 }} className={`${sectionClass} h-full flex flex-col`}>
          <h2 className="text-[14.5px] font-semibold mb-3">{tr("缓存", "Cache")}</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3.5">
            <span className={labelClass}>
              {tr("缓存目录", "Cache Folder")}
            </span>
            <div className="flex items-center gap-2 flex-1 min-w-[160px]">
              <Folder size={14} className="text-[var(--ink-2)] shrink-0" />
              <span
                className="text-[12.5px] text-[var(--ink)] truncate flex-1 min-w-0"
                title={cacheDir}
              >
                {cacheDir || "…"}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                className="btn-secondary !py-1.5 !px-3 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                disabled={!cacheDir || cacheMigrating}
                onClick={() => {
                  if (cacheDir) {
                    api.openFolder(cacheDir).catch((e) => useStore.getState().toast(String(e), "error"));
                  }
                }}
                title={tr("在文件管理器中打开缓存目录", "Open cache folder in file manager")}
              >
                <FolderOpen size={13} />
                {tr("打开目录", "Open Folder")}
              </button>
              <button
                className="btn-secondary !py-1.5 !px-3 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                disabled={cacheMigrating}
                onClick={pickCacheDir}
              >
                {cacheMigrating && <Loader2 size={12.5} className="animate-spin" />}
                {cacheMigrating ? tr("迁移中…", "Migrating…") : tr("更改目录", "Change Folder")}
              </button>
              {cacheDirIsCustom && (
                <button
                  className="btn-ghost !py-1.5 !px-2.5 text-[12px] whitespace-nowrap shrink-0"
                  disabled={cacheMigrating}
                  onClick={() => applyCacheDir(null)}
                  title={tr("恢复默认应用数据目录并迁回缓存", "Restore default folder and migrate cache back")}
                >
                  {tr("恢复默认", "Reset Default")}
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
            <span className={labelClass}>
              {tr("当前占用", "Cache Size")}
            </span>
            <span className="text-[12.5px] text-[var(--ink)] tabular-nums whitespace-nowrap">
              {cacheBytes == null ? tr("查询中…", "Calculating…") : fmtCache(cacheBytes)}
            </span>
            <button
              className="btn-ghost !py-1 !px-2 shrink-0"
              onClick={() => useStore.getState().refreshCacheBytes()}
              title={tr("刷新占用", "Refresh size")}
            >
              <RefreshCw size={12} />
            </button>
          </div>
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <span className={`${labelClass} pt-1.5`}>
              {tr("自动清理", "Size Limit")}
            </span>
            <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-[200px]">
              {CACHE_LIMITS.map((o) => (
                <button
                  key={o.bytes}
                  onClick={() => setCacheLimit(o.bytes)}
                  className={
                    isSkeuo
                      ? `skeuo-pill ${cacheLimit === o.bytes ? "active" : ""}`
                      : `px-3 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          cacheLimit === o.bytes
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {o.label ?? tr("不限制", "Unlimited")}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-auto pt-4">
            <button
              className="btn-secondary !text-[#d9463e] hover:!bg-[#d9463e]/12 whitespace-nowrap"
              disabled={cacheMigrating}
              onClick={clearCache}
            >
              <Trash2 size={13} />
              {tr("立即清理全部缓存", "Clear All Cache")}
            </button>
          </div>
        </section>

        {/* 第四行通栏：快捷键（自适应多列平铺，杜绝超宽单行空洞） */}
        <div className="min-[1300px]:col-span-2 min-w-0">
          <ShortcutsSection
            sectionClass={sectionClass}
            isSkeuo={isSkeuo}
            isLiquid={isLiquid}
            rowIdx={8}
          />
        </div>

        {/* 最底部通栏：关于与更新 */}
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
      </div>

      <div className="text-[11.5px] text-[var(--ink-3)] px-1 pt-4 pb-2">
        RustMusic {appVersion ? `v${appVersion}` : ""} · Rust + Tauri 2 + React ·{" "}
        {tr("跨平台高解析度音频播放器", "Cross-platform Hi-Res Audio Player")}
      </div>
      </div>
    </div>
  );
}

/** 垂直滑块（均衡器用：普通圆滑轨 / 拟物调音台金属推子） */
function VSlider({
  value,
  min,
  max,
  isSkeuo,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  isSkeuo?: boolean;
  onChange: (v: number) => void;
}) {
  const H = 120;
  const zero = (1 - (0 - min) / (max - min)) * H;
  const y = (1 - (value - min) / (max - min)) * H;

  const updateFromClientY = (el: HTMLDivElement, clientY: number) => {
    const rect = el.getBoundingClientRect();
    const ratio =
      rect.height > 0 ? Math.min(1, Math.max(0, 1 - (clientY - rect.top) / rect.height)) : 0;
    const next = Math.round(min + ratio * (max - min));
    if (next !== value) onChange(next);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientY(e.currentTarget, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    updateFromClientY(e.currentTarget, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  if (isSkeuo) {
    return (
      <div
        className="relative w-6 rounded-full cursor-pointer touch-none flex justify-center"
        style={{
          height: H,
          background: "var(--sk-groove-bg)",
          border: "1px solid var(--sk-groove-border)",
          boxShadow: "var(--sk-groove-shadow)",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        {/* 零点刻度参考线 */}
        <div
          className="absolute w-4 h-px bg-white/20 pointer-events-none"
          style={{ top: zero }}
        />
        {/* 增益/衰减发光柱 */}
        <div
          className="absolute w-2 rounded-full"
          style={{
            top: Math.min(zero, y),
            height: Math.max(2, Math.abs(zero - y)),
            background:
              value >= 0
                ? "linear-gradient(180deg, var(--accent-strong), var(--accent))"
                : "linear-gradient(180deg, #d97706, #b45309)",
            boxShadow: "0 0 6px var(--accent-soft)",
          }}
        />
        {/* 拟物车削金属调音台推子钮 */}
        <div
          className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-3 rounded-[3px] flex items-center justify-center transition-transform"
          style={{
            top: y,
            background: "var(--sk-knob-metal)",
            border: "1px solid var(--sk-edge)",
            boxShadow: "var(--sk-knob-shadow)",
          }}
        >
          <span className="w-3.5 h-[1.5px] bg-red-600 shadow-[0_0_2px_red]" />
        </div>
      </div>
    );
  }

  return (
    <div
      className="relative w-7 rounded-full bg-[var(--shade)] cursor-pointer touch-none"
      style={{ height: H }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div
        className="absolute left-0 right-0 rounded-full"
        style={{
          top: Math.min(zero, y),
          height: Math.max(2, Math.abs(zero - y)),
          background:
            value >= 0
              ? "linear-gradient(180deg, var(--accent-strong), var(--accent))"
              : "linear-gradient(180deg, #d97706, #b45309)",
        }}
      />
      <div
        className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-2.5 rounded-full bg-white shadow"
        style={{ top: y }}
      />
    </div>
  );
}

/** 三色取色器组 */
function LyricColorPickers({
  values,
  defaults,
  onChange,
}: {
  values: { sung: string; unsung: string; next: string };
  defaults?: { sung: string; unsung: string; next: string };
  onChange: (key: "sung" | "unsung" | "next", v: string) => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {(
        [
          { key: "sung", label: tr("已唱", "Sung") },
          { key: "unsung", label: tr("未唱", "Unsung") },
          { key: "next", label: tr("下一句", "Next") },
        ] as const
      ).map((c) => {
        const raw = values[c.key] || defaults?.[c.key] || "#ffffff";
        const m = raw.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        const hex = m
          ? `#${[m[1], m[2], m[3]]
              .map((v) => (+v).toString(16).padStart(2, "0"))
              .join("")}`
          : /^#[0-9a-fA-F]{6}$/.test(raw)
            ? raw
            : "#ffffff";
        return (
          <label
            key={c.key}
            className="flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            title={tr(`${c.label}颜色（点击选择）`, `${c.label} color (click to pick)`)}
          >
            <span
              className="w-5 h-5 rounded-full inline-block shrink-0"
              style={{
                background: hex,
                boxShadow: "0 0 0 1px var(--line), inset 0 0 0 1px rgba(0,0,0,0.06)",
              }}
            />
            <span className="text-[11.5px] text-[var(--ink-2)] whitespace-nowrap">{c.label}</span>
            <input
              type="color"
              value={hex}
              onChange={(e) => onChange(c.key, e.target.value)}
              className="w-0 h-0 opacity-0"
            />
          </label>
        );
      })}
    </div>
  );
}
