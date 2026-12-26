import { useState } from "react";
import { useI18n } from "../i18n";
import { loadSkinColors, saveSkinColors, type SkinColors } from "../skins/colors";
import { useStore } from "../store";
import { saveCustomAccentHex } from "../theme";

/** 原生取色器只接受六位十六进制。渐变材质以首个色标作为自定义起点。 */
function themeColor(name: string, fallback: string) {
  const value = getComputedStyle(document.body).getPropertyValue(name).trim();
  if (/^#[0-9a-f]{6}$/i.test(value)) return { hex: value, opacity: 100 };
  const rgba = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
  if (!rgba) return { hex: fallback, opacity: 100 };
  return {
    hex: "#" + rgba.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join(""),
    opacity: Math.round(Number(rgba[4] ?? 1) * 100),
  };
}

function Swatch({ label, value, onChange, caption = label }: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  caption?: string;
}) {
  return (
    <label className="relative inline-flex items-center gap-2 cursor-pointer text-[12px] whitespace-nowrap rounded-md focus-within:outline-2 focus-within:outline-[var(--accent)]">
      <span className="size-5 rounded-full border border-black/15 ring-1 ring-white/40" style={{ background: value }} />
      {caption}
      <input
        type="color"
        aria-label={label}
        title={`${label} · ${value}`}
        className="absolute inset-0 size-full opacity-0 cursor-pointer"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export default function SkinColorControls() {
  const { tr } = useI18n();
  const accent = useStore((s) => s.accent);
  const setAccent = useStore((s) => s.setAccent);
  const [colors, setColors] = useState(loadSkinColors);
  const update = (change: Partial<SkinColors>) => {
    const next = { ...colors, ...change };
    setColors(next);
    saveSkinColors(next);
  };
  const ink = themeColor("--ink", "#ffffff").hex;
  const fields = [
    ["brand", tr("图标与标题", "Icon & title")],
    ["menu", tr("菜单文字", "Menu")],
  ] as const;
  const resetClass = "btn-secondary !py-1 !px-2.5 !text-[11px] shrink-0 whitespace-nowrap disabled:opacity-50";

  return (
    <>
      {([
        [tr("内容", "Content"), "surface", "opacity", "content", "--glass-bg"],
        [tr("播放控制条", "Player bar"), "playerSurface", "playerOpacity", "playerText", "--bar-glass"],
      ] as const).map(([name, fillKey, opacityKey, textKey, themeKey]) => {
        const fallback = themeColor(themeKey, "#ffffff");
        const surface = colors[fillKey] ?? fallback.hex;
        const opacity = colors[opacityKey] ?? fallback.opacity;
        const setSurface = (hex: string, percent: number) =>
          update({ [fillKey]: hex, [opacityKey]: percent });
        const resetTitle = tr(`重置${name}配色`, `Reset ${name} colors`);
        return (
          <div key={fillKey} role="group" aria-label={name}
            className={`flex items-center gap-3 text-[var(--ink-2)] ${fillKey === "surface" ? "border-t border-[var(--line)] pt-2" : ""}`}>
            <span className="text-[12.5px] min-w-[72px]">{name}</span>
            <Swatch label={tr(`${name}背景`, `${name} background`)} caption={tr("背景", "Fill")}
              value={surface} onChange={(hex) => setSurface(hex, opacity)} />
            <span className="text-[11px] text-[var(--ink-3)]">{tr("不透明度", "Opacity")}</span>
            <input type="range" min={0} max={100} value={opacity}
              aria-label={tr(`${name}背景不透明度`, `${name} opacity`)}
              onChange={(e) => setSurface(surface, Number(e.target.value))}
              className="min-w-0 flex-1 accent-[var(--accent)]" />
            <span className="text-[12px] tabular-nums w-9 text-right">{opacity}%</span>
            <Swatch label={tr(`${name}文字`, `${name} text`)} caption={tr("文字与图标", "Text & icons")}
              value={colors[textKey] ?? ink} onChange={(hex) => update({ [textKey]: hex })} />
            <button type="button" className={resetClass} disabled={!colors[fillKey] && !colors[textKey]}
              title={resetTitle} aria-label={resetTitle}
              onClick={() => update({ [fillKey]: undefined, [opacityKey]: undefined, [textKey]: undefined })}>
              {tr("重置", "Reset")}
            </button>
          </div>
        );
      })}
      <div className="flex items-center gap-3 text-[var(--ink-2)]">
        <span className="text-[12.5px] min-w-[72px]">{tr("界面配色", "Colors")}</span>
        <div className="flex flex-1 flex-wrap items-center gap-2 justify-between pr-3">
          {fields.map(([key, label]) => (
            <Swatch key={key} label={label} value={colors[key] ?? ink}
              onChange={(hex) => update({ [key]: hex })} />
          ))}
          <Swatch label={tr("激活色", "Accent")} value={themeColor("--accent", "#f0a24a").hex}
            onChange={(hex) => {
              saveCustomAccentHex(hex);
              setAccent(`custom:${hex}`);
            }} />
        </div>
        <button type="button" className={resetClass}
          disabled={!fields.some(([key]) => colors[key]) && accent === "amber"}
          title={tr("恢复图标标题、菜单和默认强调色", "Restore brand, menu and default accent")}
          onClick={() => {
            update({ brand: undefined, menu: undefined });
            setAccent("amber");
          }}>
          {tr("重置", "Reset")}
        </button>
      </div>
    </>
  );
}
