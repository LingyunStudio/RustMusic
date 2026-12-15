import { useEffect, useState } from "react";
import { Headphones, Loader2, RefreshCw } from "lucide-react";
import { api, listenEvent } from "../../api";
import { Select } from "../../components/Select";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import { EQ_FREQS, PRESETS, VSlider } from "./SettingsControls";

export function AudioHardwareSections({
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
  const eqGains = useStore((s) => s.eqGains);
  const eqEnabled = useStore((s) => s.eqEnabled);
  const eqPreamp = useStore((s) => s.eqPreamp);
  const eqAntiClip = useStore((s) => s.eqAntiClip);
  const setEq = useStore((s) => s.setEq);
  const wasapiExclusive = useStore((s) => s.wasapiExclusive);
  const setWasapiExclusive = useStore((s) => s.setWasapiExclusive);

  const [preset, setPreset] = useState(() => {
    const hit = PRESETS.find(
      (p) =>
        p.gains.length === eqGains.length &&
        p.gains.every((v, i) => Math.abs(v - eqGains[i]) < 0.01)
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
    </>
  );
}
