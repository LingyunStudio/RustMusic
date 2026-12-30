import { useEffect, useState, useSyncExternalStore } from "react";
import { AudioLines, Check, LockKeyhole, Moon, Music2, Sun } from "lucide-react";
import { api } from "../../api";
import { Select } from "../../components/Select";
import { ChoiceGroup, SettingRow, SettingsSection, SettingSwitch } from "../../components/SettingsSection";
import Slider from "../../components/Slider";
import { SheepLogo } from "../../components/sheep/SheepArt";
import { useI18n } from "../../i18n";
import { formatComboParts, getShortcuts, subscribeShortcuts } from "../../shortcuts";
import {
  getMenubarLyricsColor,
  getTaskbarLyricsAlign,
  getTaskbarLyricsDisplay,
  setMenubarLyricsColor,
  setTaskbarLyricsAlign,
  setTaskbarLyricsDisplay,
  type TaskbarLyricsAlign,
  useStore,
} from "../../store";
import {
  ACCENTS,
  DLYRICS_DEFAULT_SUB_SCALE,
  UI_FONT_SCALE_MAX,
  UI_FONT_SCALE_MIN,
  UI_THEMES,
  accentLabel,
  loadCustomAccentHex,
  saveCustomAccentHex,
  uiThemeLabel,
} from "../../theme";
import { LyricColorPickers } from "./SettingsControls";

export function AppearanceLyricsSection({ platform }: { platform: string }) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const shortcuts = useSyncExternalStore(subscribeShortcuts, getShortcuts);
  const lyricKeys = formatComboParts(shortcuts.toggleDesktopLyrics);
  const isSheep = uiTheme === "sheep";
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const setUiTheme = useStore((s) => s.setUiTheme);
  const accent = useStore((s) => s.accent);
  const accents = isSheep
    ? ACCENTS.map((color) =>
        color.key === "amber"
          ? {
              ...color,
              label: "主题色",
              labelEn: "Theme color",
              base: "var(--sheep-jade)",
              strong: "var(--sheep-jade-bright)",
            }
          : color
      )
    : ACCENTS;
  const setAccent = useStore((s) => s.setAccent);
  const uiFontScale = useStore((s) => s.uiFontScale);
  const setUiFontScale = useStore((s) => s.setUiFontScale);
  const desktopLyricsOn = useStore((s) => s.desktopLyricsOn);
  const desktopLyricsLock = useStore((s) => s.desktopLyricsLock);
  const openDesktopLyrics = useStore((s) => s.openDesktopLyrics);
  const closeDesktopLyrics = useStore((s) => s.closeDesktopLyrics);
  const unlockDesktopLyrics = useStore((s) => s.unlockDesktopLyrics);
  const dlyricsColors = useStore((s) => s.dlyricsColors);
  const setDlyricsColors = useStore((s) => s.setDlyricsColors);
  const dlyricsSubScale = useStore((s) => s.dlyricsSubScale);
  const setDlyricsSubScale = useStore((s) => s.setDlyricsSubScale);
  const lyricOffsetMs = useStore((s) => s.lyricOffsetMs);
  const setLyricOffsetMs = useStore((s) => s.setLyricOffsetMs);
  const menubarLyricsOn = useStore((s) => s.menubarLyricsOn);
  const setMenubarLyrics = useStore((s) => s.setMenubarLyrics);
  const taskbarLyricsOn = useStore((s) => s.taskbarLyricsOn);
  const setTaskbarLyrics = useStore((s) => s.setTaskbarLyrics);

  const [menubarColor, setMenubarColorState] = useState(() => getMenubarLyricsColor());
  const [installingExt, setInstallingExt] = useState(false);
  const [taskbarDisplay, setTaskbarDisplayState] = useState(() => getTaskbarLyricsDisplay());
  const [taskbarAlign, setTaskbarAlignState] = useState<TaskbarLyricsAlign>(() => getTaskbarLyricsAlign());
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
    <>
      <SettingsSection id="appearance" title={tr("外观", "Appearance")}>
        <SettingRow label={tr("界面风格", "UI style")}>
          <div className="setting-themes">
            {UI_THEMES.map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={uiTheme === item.key}
                onClick={() => setUiTheme(item.key)}
              >
                <span className="theme-sample" data-sample={item.key} aria-hidden>
                  <span className="sample-cover">
                    {item.key === "standard" && <Music2 size="55%" />}
                    {item.key === "liquid" && <AudioLines size="55%" />}
                    {item.key === "sheep" && <SheepLogo size={32} theme={theme} />}
                  </span>
                  <span className="sample-track" />
                  {uiTheme === item.key && <Check size={15} strokeWidth={3} />}
                </span>
                {uiThemeLabel(item)}
              </button>
            ))}
          </div>
          {isSheep && (
            <div className="sheep-theme-showcase rounded-xl px-3.5 py-2.5 flex items-center gap-3">
              <SheepLogo size={38} playing={false} theme={theme} />
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-semibold text-[var(--ink)] flex items-center gap-2">
                  <span className="sheep-serif">
                    {theme === "light" ? tr("朱梅迎春", "Vermilion Blossom") : tr("青玉踏月", "Moonlit Jade")}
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
                className="btn-secondary"
              >
                {theme === "light" ? tr("切换深色", "Dark mode") : tr("切换浅色", "Light mode")}
              </button>
            </div>
          )}
        </SettingRow>
        <SettingRow label={tr("界面模式", "Color mode")}>
          <ChoiceGroup
            value={theme}
            onChange={setTheme}
            options={[
              {
                value: "light",
                label: (
                  <span className="flex items-center gap-1.5">
                    <Sun size={14} />
                    {tr("浅色", "Light")}
                  </span>
                ),
              },
              {
                value: "dark",
                label: (
                  <span className="flex items-center gap-1.5">
                    <Moon size={14} />
                    {tr("深色", "Dark")}
                  </span>
                ),
              },
            ]}
          />
        </SettingRow>
        <SettingRow label={tr("强调色", "Accent color")}>
          <div className="setting-accents">
            {accents.map((a) => (
              <button
                key={a.key}
                type="button"
                onClick={() => setAccent(a.key)}
                aria-label={accentLabel(a)}
                aria-pressed={accent === a.key}
                title={accentLabel(a)}
                style={{ background: `linear-gradient(135deg, ${a.base}, ${a.strong})` }}
              >
                {accent === a.key && <Check size={14} strokeWidth={3} aria-hidden />}
              </button>
            ))}
            <label
              title={tr("自定义颜色", "Custom color")}
              className={accent.startsWith("custom:") ? "selected" : ""}
            >
              <input
                type="color"
                aria-label={tr("自定义颜色", "Custom color")}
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
        </SettingRow>
        <SettingRow label={tr("字体大小", "Font size")}>
          <Slider
            value={uiFontScale}
            min={UI_FONT_SCALE_MIN}
            max={UI_FONT_SCALE_MAX}
            showThumb="always"
            onChange={setUiFontScale}
            ariaLabel={tr("字体大小", "Font size")}
            className="setting-slider"
          />
          <span className="tabular-nums">{Math.round(uiFontScale * 100)}%</span>
          {Math.abs(uiFontScale - 1) >= 0.01 && (
            <button className="btn-secondary" onClick={() => setUiFontScale(1)}>
              {tr("标准", "Default")}
            </button>
          )}
        </SettingRow>
      </SettingsSection>

      <SettingsSection id="lyrics" title={tr("歌词", "Lyrics")}>
        <SettingRow label={tr("桌面歌词", "Desktop lyrics")}>
          {desktopLyricsOn && desktopLyricsLock ? (
            <button className="btn-secondary" onClick={unlockDesktopLyrics}>
              <LockKeyhole size={13} />
              {tr("已锁定，点击解锁", "Locked, click to unlock")}
            </button>
          ) : (
            <SettingSwitch
              label={tr("桌面歌词", "Desktop lyrics")}
              checked={desktopLyricsOn}
              onChange={(on) => (on ? openDesktopLyrics() : closeDesktopLyrics())}
            />
          )}
          {lyricKeys.length > 0 && (
            <span className="setting-hint flex items-center gap-1.5">
              <kbd className="px-1.5 rounded border border-[var(--line)] bg-[var(--shade)]">
                {lyricKeys.join(" + ")}
              </kbd>
              {tr("开启、关闭或解锁", "Toggle or unlock")}
            </span>
          )}
        </SettingRow>
        <SettingRow label={tr("歌词配色", "Lyrics colors")}>
          <LyricColorPickers
            values={dlyricsColors}
            onChange={(k, v) => setDlyricsColors({ ...dlyricsColors, [k]: v })}
          />
        </SettingRow>
        <SettingRow label={tr("下一句字号", "Next line size")}>
          <Slider
            value={dlyricsSubScale}
            min={DLYRICS_DEFAULT_SUB_SCALE}
            max={1}
            showThumb="always"
            onChange={setDlyricsSubScale}
            ariaLabel={tr("下一句字号", "Next line size")}
            className="setting-slider"
          />
          <span className="tabular-nums">{Math.round(dlyricsSubScale * 100)}%</span>
          {dlyricsSubScale < 0.995 && (
            <button className="btn-secondary" onClick={() => setDlyricsSubScale(1)}>
              {tr("与主行等大", "Match current line")}
            </button>
          )}
          {Math.abs(dlyricsSubScale - DLYRICS_DEFAULT_SUB_SCALE) >= 0.01 && (
            <button className="btn-secondary" onClick={() => setDlyricsSubScale(DLYRICS_DEFAULT_SUB_SCALE)}>
              {tr("默认", "Default")}
            </button>
          )}
        </SettingRow>
        <SettingRow
          label={tr("歌词偏移", "Lyrics offset")}
          hint={tr(
            "已自动补偿声卡延迟。使用蓝牙耳机时，如果歌词偏快，可调低数值让歌词延后显示。",
            "Audio buffer delay is compensated automatically. If lyrics appear early on Bluetooth headphones, lower the offset."
          )}
        >
          <button
            className="btn-secondary"
            onClick={() => setLyricOffsetMs(lyricOffsetMs - 50)}
            title={tr("延后 50 ms", "Delay by 50 ms")}
          >
            −50 ms
          </button>
          <span className="tabular-nums min-w-[88px] text-center">
            {lyricOffsetMs === 0
              ? "0 ms"
              : lyricOffsetMs < 0
                ? tr(`延后 ${-lyricOffsetMs} ms`, `Delay ${-lyricOffsetMs} ms`)
                : tr(`提前 ${lyricOffsetMs} ms`, `Ahead ${lyricOffsetMs} ms`)}
          </span>
          <button
            className="btn-secondary"
            onClick={() => setLyricOffsetMs(lyricOffsetMs + 50)}
            title={tr("提前 50 ms", "Advance by 50 ms")}
          >
            +50 ms
          </button>
          {lyricOffsetMs !== 0 && (
            <button className="btn-secondary" onClick={() => setLyricOffsetMs(0)}>
              {tr("归零", "Reset")}
            </button>
          )}
        </SettingRow>

        {platform === "linux" && (
          <SettingRow
            label={tr("菜单栏歌词", "Top bar lyrics")}
            hint={tr(
              "在系统顶栏独立显示当前歌词。点击色块可更改文字颜色，默认跟随顶栏主题。首次使用请先安装 GNOME 扩展。Wayland 用户安装后需注销并重新登录。",
              "Show lyrics independently in the top bar. Pick a color or follow the top bar theme. Install the GNOME extension first. On Wayland, log out and back in after installation."
            )}
          >
            <SettingSwitch
              label={tr("菜单栏歌词", "Top bar lyrics")}
              checked={menubarLyricsOn}
              onChange={setMenubarLyrics}
            />
            <button
              className="btn-secondary"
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
                aria-label={tr("顶栏歌词颜色", "Top bar lyrics color")}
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
                className="btn-secondary"
                onClick={() => {
                  setMenubarColorState("");
                  setMenubarLyricsColor("");
                }}
              >
                {tr("默认", "Default")}
              </button>
            )}
          </SettingRow>
        )}

        {platform === "windows" && (
          <SettingRow label={tr("任务栏歌词", "Taskbar lyrics")}>
            <SettingSwitch
              label={tr("任务栏歌词", "Taskbar lyrics")}
              checked={taskbarLyricsOn}
              onChange={setTaskbarLyrics}
            />
            <ChoiceGroup
              value={taskbarAlign}
              onChange={(v) => {
                setTaskbarAlignState(v);
                setTaskbarLyricsAlign(v);
              }}
              options={[
                { value: "left", label: tr("左对齐", "Left") },
                { value: "center", label: tr("居中", "Center") },
                { value: "right", label: tr("右对齐", "Right") },
              ]}
            />
            <Select
              value={taskbarDisplay}
              className="w-full max-w-[300px] min-w-0"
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
          </SettingRow>
        )}
      </SettingsSection>
    </>
  );
}
