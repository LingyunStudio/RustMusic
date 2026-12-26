/** 壁纸共用的局部配色。未指定的区域继续跟随主题和文字色系。 */
export interface SkinColors {
  surface?: string;
  opacity?: number;
  content?: string;
  playerSurface?: string;
  playerOpacity?: number;
  playerText?: string;
  brand?: string;
  menu?: string;
}

const STORAGE_KEY = "rustmusic.skin.colors";
const colorKeys = ["surface", "content", "playerSurface", "playerText", "brand", "menu"] as const;
const variables = {
  surface: "--skin-surface",
  content: "--skin-content",
  playerSurface: "--skin-player-surface",
  playerText: "--skin-player-text",
  brand: "--skin-brand",
  menu: "--skin-menu",
} as const;

export function loadSkinColors(): SkinColors {
  const colors: SkinColors = {};
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    for (const key of colorKeys) {
      const value = raw?.[key];
      if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) colors[key] = value;
    }
    for (const [surface, opacity] of [["surface", "opacity"], ["playerSurface", "playerOpacity"]] as const) {
      if (colors[surface] && Number.isFinite(raw[opacity])) {
        colors[opacity] = Math.min(100, Math.max(0, Math.round(raw[opacity])));
      }
    }
    // 旧版两处共用一组配色。首次读取保留原外观，写入新版后允许单独清空播放条。
    if (raw?.version == null) {
      if (colors.surface) colors.playerSurface = colors.surface;
      if (colors.opacity != null) colors.playerOpacity = colors.opacity;
      if (colors.content) colors.playerText = colors.content;
    }
  } catch {
    // 损坏的旧配置不影响启动。
  }
  return colors;
}

export function applySkinColors(colors: SkinColors) {
  const root = document.documentElement;
  const enabled = colorKeys.filter((key) => colors[key]);
  if (enabled.length) root.dataset.skinColors = enabled.join(" ");
  else delete root.dataset.skinColors;
  for (const key of colorKeys) {
    const value = colors[key];
    const variable = variables[key];
    if (!value) root.style.removeProperty(variable);
    else if (key === "surface" || key === "playerSurface") {
      const opacity = key === "surface" ? colors.opacity : colors.playerOpacity;
      const alpha = Math.round(((opacity ?? 100) * 255) / 100);
      root.style.setProperty(variable, value + alpha.toString(16).padStart(2, "0"));
    } else root.style.setProperty(variable, value);
  }
}

export function saveSkinColors(colors: SkinColors) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, ...colors }));
  applySkinColors(colors);
}
