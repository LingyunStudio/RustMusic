import { useState } from "react";
import { AudioLines, Heart, Library, Pause, RotateCcw, SkipBack, SkipForward } from "lucide-react";
import { useI18n } from "../i18n";
import { loadPalette, savePalette, type Palette, type Surface } from "../skins/palette";
import { useStore } from "../store";
import { ACCENTS, parseCustomAccent, saveCustomAccentHex } from "../theme";
import Logo from "./Logo";

function Swatch({ label, color, inherited, onChange }: {
  label: string;
  color: string;
  inherited?: string;
  onChange: (color: string) => void;
}) {
  return (
    <label className="palette-swatch">
      <span>{label}</span>
      <span className="palette-value">
        <i style={{ backgroundColor: color }} />
        {inherited ?? color.toUpperCase()}
        <input type="color" aria-label={label} value={color} onChange={(e) => onChange(e.target.value)} />
      </span>
    </label>
  );
}

export default function PaletteEditor() {
  const { tr } = useI18n();
  const [value, setValue] = useState(loadPalette);
  const accent = useStore((s) => s.accent);
  const setAccent = useStore((s) => s.setAccent);
  const current = useStore((s) => s.current);
  const light = useStore((s) => s.theme === "light");
  const accentHex = parseCustomAccent(accent) ?? ACCENTS.find((a) => a.key === accent)?.base ?? "#f0a24a";
  const foreground = light ? "#253043" : "#f4f1eb";
  const update = (patch: Partial<Palette>) => setValue(savePalette({ ...value, ...patch }));
  const inherit = tr("跟随主题", "Theme");
  const reset = tr("重置", "Reset");

  const section = (key: "content" | "player", title: string) => {
    const surface = value[key];
    const change = (patch: Surface) => update({ [key]: { ...surface, ...patch } });
    const alpha = surface.opacity ?? 100;
    return (
      <fieldset className="palette-section">
        <div className="palette-heading">
          <strong>{title}</strong>
          <button type="button" onClick={() => update({ [key]: {} })} disabled={!Object.keys(surface).length}>
            <RotateCcw size={12} />{reset}
          </button>
        </div>
        <Swatch label={tr("背景", "Background")} inherited={!surface.fill ? inherit : undefined} color={surface.fill ?? (light ? "#f5f6fa" : "#191b22")}
          onChange={(fill) => change({ fill })} />
        <Swatch label={tr("文字", "Text")} inherited={!surface.ink ? inherit : undefined} color={surface.ink ?? foreground} onChange={(ink) => change({ ink })} />
        <label className="palette-opacity">
          <span>{tr("背景不透明度", "Background opacity")}</span>
          <output>{surface.fill || surface.opacity != null ? alpha + "%" : tr("跟随主题", "Theme")}</output>
          <input type="range" aria-label={title + " " + tr("背景不透明度", "opacity")} min={0} max={100}
            value={alpha} onChange={(e) => change({ opacity: e.target.valueAsNumber })} />
        </label>
      </fieldset>
    );
  };

  return (
    <div className="palette-editor">
      <div className="palette-preview" aria-hidden="true">
        <div className="palette-rail" data-navigation>
          <strong data-brand><Logo size={24} />RustMusic</strong>
          <span><Library size={14} />{tr("音乐库", "Library")}</span>
          <span><Heart size={14} />{tr("我喜欢", "Favorites")}</span>
        </div>
        <div data-surface="content" className="palette-tracks">
          <AudioLines size={24} color="var(--accent)" />
          <div className="truncate">
            <strong>{current?.title || tr("正在播放", "Now playing")}</strong>
            <div className="text-[var(--ink-2)] truncate">{current?.artist || "RustMusic"}</div>
          </div>
          <Heart size={15} className="ml-auto shrink-0" />
        </div>
        <div data-surface="player" className="palette-controls">
          <SkipBack size={14} /><Pause size={16} fill="currentColor" /><SkipForward size={14} />
          <i /><span>01:28</span>
        </div>
      </div>
      <div className="palette-sections">
        {section("content", tr("内容区", "Content"))}
        {section("player", tr("播放栏", "Player"))}
        <fieldset className="palette-section">
          <div className="palette-heading">
            <strong>{tr("界面元素", "Interface")}</strong>
            <button type="button" onClick={() => update({ brand: undefined, navigation: undefined })}
              disabled={!value.brand && !value.navigation}><RotateCcw size={12} />{reset}</button>
          </div>
          <Swatch label={tr("品牌", "Brand")} inherited={!value.brand ? inherit : undefined} color={value.brand ?? accentHex} onChange={(brand) => update({ brand })} />
          <Swatch label={tr("侧边栏", "Sidebar")} inherited={!value.navigation ? inherit : undefined} color={value.navigation ?? foreground} onChange={(navigation) => update({ navigation })} />
          <Swatch label={tr("强调色", "Accent")} color={accentHex} onChange={(color) => {
            saveCustomAccentHex(color);
            setAccent("custom:" + color);
          }} />
          <button className="palette-accent-reset" type="button" disabled={accent === "amber"} onClick={() => setAccent("amber")}>
            {tr("恢复默认强调色", "Restore default accent")}
          </button>
        </fieldset>
      </div>
    </div>
  );
}
