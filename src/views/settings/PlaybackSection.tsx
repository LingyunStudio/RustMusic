import { useI18n } from "../../i18n";
import { useStore } from "../../store";

export function PlaybackSection({
  sectionClass,
  labelClass,
}: {
  sectionClass: string;
  labelClass: string;
}) {
  const { tr } = useI18n();
  const isSkeuo = useStore((s) => s.uiTheme === "skeuo");
  const speed = useStore((s) => s.speed);
  const setSpeed = useStore((s) => s.setSpeed);
  const qualities = useStore((s) => s.qualities);
  const setSourceQuality = useStore((s) => s.setSourceQuality);
  const replayGain = useStore((s) => s.replayGain);
  const pitchPreserve = useStore((s) => s.pitchPreserve);
  const setReplayGain = useStore((s) => s.setReplayGain);
  const setPitchPreserve = useStore((s) => s.setPitchPreserve);

  return (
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
              aria-pressed={replayGain}
              aria-describedby="loudness-help"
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
              {tr("响度均衡", "Loudness leveling")}
            </button>
          </div>
          <p id="loudness-help" className="mt-2 text-[12px] leading-relaxed text-[var(--ink-2)]">
            {tr(
              "B 站视频播放时自动调节音量，无需等待缓存。其他音源按曲目的 ReplayGain 或 R128 标签调节。",
              "Bilibili audio is leveled as it plays, even on the first listen. Other sources use ReplayGain or R128 tags when available."
            )}
          </p>
        </section>
  );
}
