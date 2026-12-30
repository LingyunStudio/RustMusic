import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api, listenEvent } from "../../api";
import { ChoiceGroup, SettingRow, SettingsSection, SettingSwitch } from "../../components/SettingsSection";
import { Select } from "../../components/Select";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import { EQ_FREQS, PRESETS, VSlider } from "./SettingsControls";

export function AudioHardwareSections({ platform }: { platform: string }) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isSkeuo = uiTheme === "skeuo";
  const eqGains = useStore((s) => s.eqGains);
  const eqEnabled = useStore((s) => s.eqEnabled);
  const eqPreamp = useStore((s) => s.eqPreamp);
  const eqAntiClip = useStore((s) => s.eqAntiClip);
  const setEq = useStore((s) => s.setEq);
  const wasapiExclusive = useStore((s) => s.wasapiExclusive);
  const setWasapiExclusive = useStore((s) => s.setWasapiExclusive);

  const [preset, setPreset] = useState(() => {
    const hit = PRESETS.find(
      (p) => p.gains.length === eqGains.length && p.gains.every((v, i) => Math.abs(v - eqGains[i]) < 0.01)
    );
    return hit ? hit.key : "custom";
  });
  const [devices, setDevices] = useState<{ name: string; isDefault: boolean }[]>([]);
  const [deviceCurrent, setDeviceCurrent] = useState("");
  const [devicePref, setDevicePref] = useState<string | null>(null);
  const [deviceSwitching, setDeviceSwitching] = useState(false);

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
      useStore
        .getState()
        .toast(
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
    refreshDevices();
    let unbind: (() => void) | undefined;
    let disposed = false;
    listenEvent<{ current: string }>("device://changed", () => {
      if (!disposed) refreshDevices();
    }).then((u) => {
      if (disposed) u();
      else unbind = u;
    });
    return () => {
      disposed = true;
      unbind?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setBand = (i: number, v: number) => {
    const g = [...eqGains];
    g[i] = v;
    setEq(g, eqEnabled);
    setPreset("custom");
  };

  return (
    <>
      <SettingsSection
        id="audio"
        title={
          <>
            {tr("均衡器", "Equalizer")}
            <span className="ml-2 text-[12px] font-normal text-[var(--ink-2)]">
              {tr("10 段", "10 bands")}
            </span>
          </>
        }
        actions={
          <SettingSwitch
            label={tr("均衡器", "Equalizer")}
            checked={eqEnabled}
            onChange={(on) => setEq(eqGains, on)}
          />
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <ChoiceGroup
            value={preset}
            options={PRESETS.map((p) => ({ value: p.key, label: tr(p.zh, p.en) }))}
            onChange={(key) => {
              const choice = PRESETS.find((p) => p.key === key);
              if (choice) {
                setEq(choice.gains, eqEnabled);
                setPreset(key);
              }
            }}
          />
          {preset === "custom" && <span className="setting-hint">{tr("自定义", "Custom")}</span>}
        </div>
        <div className={`flex justify-between gap-1.5 overflow-x-auto py-1 ${eqEnabled ? "" : "opacity-65"}`}>
          {/* 前置增益 Preamp 滑杆（带垂直分隔线） */}
          <div className="flex flex-col items-center gap-1.5 min-w-[38px] pr-2 mr-1 border-r border-[var(--line)]">
            <span className="text-[11.5px] text-[var(--accent-strong)] font-medium tabular-nums whitespace-nowrap">
              {eqPreamp > 0 ? "+" : ""}
              {eqPreamp.toFixed(0)}
            </span>
            <VSlider
              label={tr("前置增益", "Preamp")}
              value={eqPreamp}
              min={-12}
              max={12}
              isSkeuo={isSkeuo}
              onChange={(v) => setEq(eqGains, eqEnabled, Math.round(v), eqAntiClip)}
            />
            <span className="text-[11.5px] text-[var(--ink-2)] whitespace-nowrap">{tr("前置", "Pre")}</span>
          </div>
          {EQ_FREQS.map((label, i) => (
            <div key={label} className="flex flex-col items-center gap-1.5 flex-1 min-w-[30px]">
              <span className="text-[11.5px] text-[var(--ink-2)] tabular-nums whitespace-nowrap">
                {eqGains[i] > 0 ? "+" : ""}
                {eqGains[i].toFixed(0)}
              </span>
              <VSlider
                label={`${label} Hz`}
                value={eqGains[i]}
                min={-12}
                max={12}
                isSkeuo={isSkeuo}
                onChange={(v) => setBand(i, Math.round(v))}
              />
              <span className="text-[11.5px] text-[var(--ink-2)] whitespace-nowrap">{label}</span>
            </div>
          ))}
        </div>
        <SettingRow label={tr("防削波软限幅", "Soft anti-clip")}>
          <SettingSwitch
            label={tr("防削波软限幅", "Soft anti-clip")}
            checked={eqAntiClip}
            onChange={(on) => setEq(eqGains, eqEnabled, eqPreamp, on)}
          />
          <span className="setting-hint">
            {tr(
              "增益过高时自动限制峰值，减少爆音和失真。",
              "Limit peaks to reduce distortion when boosting frequencies."
            )}
          </span>
          {eqPreamp !== 0 && (
            <button className="btn-secondary" onClick={() => setEq(eqGains, eqEnabled, 0, eqAntiClip)}>
              {tr("前置归零", "Reset preamp")}
            </button>
          )}
        </SettingRow>
      </SettingsSection>

      <SettingsSection title={tr("音频输出", "Audio output")}>
        <SettingRow label={tr("输出设备", "Output device")}>
          <div className="flex flex-1 min-w-0 items-center gap-2">
            <Select
              className="flex-1 min-w-0 max-w-[480px]"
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
            {deviceSwitching && <Loader2 size={14} className="animate-spin text-[var(--accent)] shrink-0" />}
            <button
              className="btn-ghost w-8 h-8 shrink-0"
              onClick={refreshDevices}
              title={tr("刷新设备列表", "Refresh device list")}
            >
              <RefreshCw size={14} />
            </button>
          </div>
        </SettingRow>
        {platform === "windows" && (
          <SettingRow
            label={tr("独占模式", "Exclusive mode")}
            hint={tr(
              "从下一首开始独占声卡，期间其他应用将暂时静音。若设备不支持，将自动切回共享模式。",
              "Takes effect on the next track and mutes other apps while active. Unsupported devices revert to shared mode."
            )}
          >
            <SettingSwitch
              label={tr("独占模式", "Exclusive mode")}
              checked={wasapiExclusive}
              onChange={setWasapiExclusive}
            />
            <span className="setting-hint">
              {tr(
                "绕过系统混音器直连声卡（WASAPI Exclusive）",
                "Bypass the Windows mixer with WASAPI Exclusive"
              )}
            </span>
          </SettingRow>
        )}
      </SettingsSection>
    </>
  );
}
