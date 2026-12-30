import { Select } from "../../components/Select";
import { SettingRow, SettingsSection, SettingSwitch } from "../../components/SettingsSection";
import Slider from "../../components/Slider";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";

export function PlaybackSection() {
  const { tr } = useI18n();
  const speed = useStore((s) => s.speed);
  const setSpeed = useStore((s) => s.setSpeed);
  const qualities = useStore((s) => s.qualities);
  const setSourceQuality = useStore((s) => s.setSourceQuality);
  const replayGain = useStore((s) => s.replayGain);
  const pitchPreserve = useStore((s) => s.pitchPreserve);
  const setReplayGain = useStore((s) => s.setReplayGain);
  const setPitchPreserve = useStore((s) => s.setPitchPreserve);

  const sources = [
    {
      id: "netease",
      label: tr("网易云音质", "NetEase quality"),
      options: [
        { value: "standard", label: tr("标准", "Standard"), desc: "128k" },
        { value: "higher", label: tr("较高", "Higher"), desc: "192k" },
        { value: "high", label: tr("极高", "Very High"), desc: "320k · VIP" },
        { value: "lossless", label: tr("无损", "Lossless"), desc: "FLAC · VIP" },
        { value: "hires", label: "Hi-Res", desc: "24bit · VIP" },
        { value: "jyeffect", label: tr("高清环绕声", "Surround"), desc: "VIP" },
        { value: "sky", label: tr("沉浸环绕声", "Spatial"), desc: "SVIP" },
        { value: "jymaster", label: tr("超清母带", "Master"), desc: "SVIP" },
      ],
    },
    {
      id: "qq",
      label: tr("QQ 音质", "QQ quality"),
      options: [
        { value: "standard", label: tr("标准", "Standard"), desc: "128k" },
        { value: "high", label: tr("HQ 高品质", "HQ High"), desc: "320k · VIP" },
        { value: "lossless", label: tr("SQ 无损", "SQ Lossless"), desc: "FLAC · VIP" },
        { value: "hires", label: "Hi-Res", desc: "24bit · VIP" },
        { value: "atmos_2", label: tr("臻品音质 2.0", "Supreme 2.0"), desc: "SVIP" },
        { value: "atmos", label: tr("臻品全景声", "Atmos"), desc: "SVIP" },
        { value: "master", label: tr("臻品母带", "Master"), desc: "192kHz · SVIP" },
      ],
    },
    {
      id: "kugou",
      label: tr("酷狗音质", "Kugou quality"),
      options: [
        { value: "standard", label: tr("标准", "Standard"), desc: "128k" },
        { value: "high", label: tr("HQ 高品", "HQ High"), desc: "320k · VIP" },
        { value: "lossless", label: tr("SQ 无损", "SQ Lossless"), desc: "FLAC · VIP" },
        { value: "hires", label: "Hi-Res", desc: "24bit · VIP" },
        { value: "viper_clear", label: tr("蝰蛇超清", "Viper Clear"), desc: "SVIP" },
        { value: "viper_atmos", label: tr("蝰蛇全景声", "Viper Atmos"), desc: "SVIP" },
        { value: "viper_tape", label: tr("蝰蛇母带", "Viper Master"), desc: "SVIP" },
      ],
    },
  ] as const;

  return (
    <SettingsSection id="playback" title={tr("播放", "Playback")}>
      {sources.map(({ id, label, options }) => (
        <SettingRow key={id} label={label}>
          <Select
            className="w-full max-w-[340px] min-w-0"
            value={qualities[id]}
            options={options.map((o) => ({ value: o.value, label: `${o.label} · ${o.desc}` }))}
            onChange={(v) => setSourceQuality(id, v)}
          />
        </SettingRow>
      ))}
      <SettingRow label={tr("播放速度", "Playback speed")}>
        <Slider
          className="setting-slider"
          ariaLabel={tr("播放速度", "Playback speed")}
          min={0.5}
          max={2}
          value={speed}
          showThumb="always"
          onChange={(v) => {
            const next = Math.round(v * 20) / 20;
            if (next !== speed) setSpeed(next);
          }}
        />
        <span className="tabular-nums">{speed.toFixed(2)}×</span>
        {speed !== 1 && (
          <button className="btn-secondary" onClick={() => setSpeed(1)}>
            1.0×
          </button>
        )}
      </SettingRow>
      <SettingRow label={tr("倍速保持原调", "Keep pitch")}>
        <SettingSwitch
          label={tr("倍速保持原调", "Keep pitch")}
          checked={pitchPreserve}
          onChange={setPitchPreserve}
          title={tr("变速时保持人声与乐器原有音高", "Preserve pitch when changing playback speed")}
        />
      </SettingRow>
      <SettingRow label={tr("响度均衡", "Level volume")}>
        <SettingSwitch label={tr("响度均衡", "Level volume")} checked={replayGain} onChange={setReplayGain} />
        <p className="setting-hint flex-1">
          {tr(
            "B 站视频播放时实时调节音量。其他音源按曲目的 ReplayGain 或 R128 标签调节。",
            "Bilibili audio is leveled during playback. Other sources use ReplayGain or R128 tags when available."
          )}
        </p>
      </SettingRow>
    </SettingsSection>
  );
}
