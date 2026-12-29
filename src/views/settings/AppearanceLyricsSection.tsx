import { useEffect, useState } from "react";
import { api, listenEvent } from "../../api";
import { Select } from "../../components/Select";
import { SheepLogo } from "../../components/sheep/SheepArt";
import { useI18n } from "../../i18n";
import {
  getMenubarLyricsColor,
  getTaskbarLyricsColor,
  getTaskbarLyricsDisplay,
  setMenubarLyricsColor,
  setTaskbarLyricsColor,
  setTaskbarLyricsDisplay,
  useStore,
} from "../../store";
import {
  ACCENTS,
  UI_THEMES,
  accentLabel,
  loadCustomAccentHex,
  saveCustomAccentHex,
  uiThemeLabel,
} from "../../theme";
import { LyricColorPickers } from "./SettingsControls";

function revealThumbnail(node: HTMLDivElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

export function AppearanceLyricsSection({
  sectionClass,
  labelClass,
  platform,
}: {
  sectionClass: string;
  labelClass: string;
  platform: string;
}) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isSkeuo = uiTheme === "skeuo";
  const isSheep = uiTheme === "sheep";
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const setUiTheme = useStore((s) => s.setUiTheme);
  const accent = useStore((s) => s.accent);
  const accents = isSheep
    ? ACCENTS.map((color) =>
        color.key === "amber"
          ? { ...color, label: "主题色", labelEn: "Theme color", base: "var(--sheep-jade)", strong: "var(--sheep-jade-bright)" }
          : color
      )
    : ACCENTS;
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

  const [thumbnail, setThumbnail] = useState<Awaited<ReturnType<typeof api.taskbarThumbnailPreview>>>();
  useEffect(() => {
    if (platform !== "windows") return;
    const unbind = listenEvent("taskbar://thumbnail-accepted", () => {
      setThumbnail((snapshot) => snapshot && { ...snapshot, requested: true, delivered: true });
    });
    return () => { void unbind.then((off) => off()); };
  }, [platform]);

  const [menubarColor, setMenubarColorState] = useState(() => getMenubarLyricsColor());
  const [installingExt, setInstallingExt] = useState(false);
  const [taskbarColor, setTaskbarColorState] = useState(() => getTaskbarLyricsColor());
  const [taskbarDisplay, setTaskbarDisplayState] = useState(() => getTaskbarLyricsDisplay());
  const [taskbarDisplays, setTaskbarDisplays] = useState<
    { id: string; name: string; primary: boolean; has_taskbar: boolean }[]
  >([]);
  const [customHex, setCustomHex] = useState(loadCustomAccentHex);

  useEffect(() => {
    api
      .taskbarLyricsListDisplays()
      .then(setTaskbarDisplays)
      .catch(() => {});
  }, []);

  return (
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
          {isSheep && (
            <div className="sheep-theme-showcase rounded-xl px-3.5 py-2.5 mb-4 flex items-center gap-3">
              <SheepLogo size={38} playing={false} theme={theme} />
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-semibold text-[var(--ink)] flex items-center gap-2">
                  <span className="sheep-serif">
                    {theme === "light"
                      ? tr("朱梅迎春", "Vermilion Blossom")
                      : tr("青玉踏月", "Moonlit Jade")}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--ink-2)] mt-0.5 leading-snug">
                  {theme === "light"
                    ? tr(
                        "剪纸瑞羊，牡丹缠枝，山间红梅初绽。",
                        "A paper-cut ram among peonies and plum blossoms."
                      )
                    : tr(
                        "青玉瑞羊，金丝勾莲，踏浪逐月。",
                        "A jade ram with gilt lotus motifs above moonlit waves."
                      )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTheme(theme === "light" ? "dark" : "light")}
                className="btn-secondary !py-1 !px-2.5 !text-[11px] shrink-0 whitespace-nowrap"
              >
                {theme === "light" ? tr("切换深色", "Dark mode") : tr("切换浅色", "Light mode")}
              </button>
            </div>
          )}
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
              {accents.map((a) => (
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
              <p className="text-xs text-[var(--ink-3)] leading-relaxed mt-2">
                {tr("悬停歌词可调音量、打开播放列表或切换到桌面。拖动左侧手柄调整位置，双击复位。空间不足时自动隐藏。",
                  "Hover for volume, queue and desktop lyrics. Drag the grip to move, double-click to reset. Hidden when space is limited.")}
              </p>
              <div className="flex items-center gap-3 mt-4 pt-4 border-t border-[var(--line)]">
                <span className={labelClass}>{tr("任务栏缩略图", "Taskbar thumbnail")}</span>
                <button type="button" className="btn-secondary !py-1 !px-3 !text-xs"
                  aria-expanded={!!thumbnail}
                  onClick={async () => {
                    if (thumbnail) return setThumbnail(undefined);
                    try {
                      setThumbnail(await api.taskbarThumbnailPreview());
                    } catch (error) {
                      useStore.getState().toast(String(error), "error");
                    }
                  }}>
                  {thumbnail ? tr("收起预览", "Hide preview") : tr("查看缩略图", "View thumbnail")}
                </button>
              </div>
              <p className="text-xs text-[var(--ink-3)] leading-relaxed mt-2">
                {tr("将鼠标停在 Windows 任务栏上的 RustMusic 应用图标上，可查看歌曲和五个控制按钮。若只剩右下角托盘图标，请先打开主窗口。",
                  "Hover over the RustMusic app icon on the Windows taskbar to see the track and five controls. If only the system tray icon remains, open the main window first.")}
              </p>
              {thumbnail && (
                <div className="mt-3 flex flex-wrap items-center gap-4 scroll-mb-28"
                  ref={revealThumbnail}>
                  <img width={240} height={120} className="w-[240px] max-w-full h-auto rounded-xl" src={thumbnail.image}
                    alt={tr("当前歌曲的缩略图快照", "Snapshot of the current thumbnail")} />
                  <div className="text-xs text-[var(--ink-2)] leading-relaxed">
                    <p>{thumbnail.buttons ? tr("五个按钮已注册", "Five controls registered") : tr("尚未注册控制按钮", "Controls not registered yet")}</p>
                    <p>{thumbnail.delivered ? tr("Windows 已接收过缩略图", "Windows has received a thumbnail") :
                      thumbnail.requested ? tr("Windows 未接受缩略图", "Windows did not accept the thumbnail") :
                      tr("等待 Windows 请求预览，请悬停在任务栏应用图标上。", "Waiting for Windows. Hover over the taskbar app icon.")}</p>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
  );
}
