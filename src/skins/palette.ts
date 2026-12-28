/** Empty values inherit the active theme. Never store resolved theme colours. */
export type Surface = { fill?: string; opacity?: number; ink?: string };
export type Palette = {
  content: Surface;
  player: Surface;
  brand?: string;
  navigation?: string;
};
const STORAGE = "rustmusic.palette.v1";
const areas = ["content", "player"] as const;
const hex = (value: unknown) =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;

export function parsePalette(raw: unknown): Palette {
  const clean: Palette = { content: {}, player: {} };
  if (!raw || typeof raw !== "object") return clean;
  const data = raw as Partial<Palette>;
  for (const area of areas) {
    const source = data[area];
    if (!source) continue;
    const { opacity, fill, ink } = source;
    if (hex(fill)) clean[area].fill = fill;
    if (hex(ink)) clean[area].ink = ink;
    if (typeof opacity === "number" && Number.isFinite(opacity)) {
      clean[area].opacity = Math.min(100, Math.max(0, Math.round(opacity)));
    }
  }
  if (hex(data.brand)) clean.brand = data.brand;
  if (hex(data.navigation)) clean.navigation = data.navigation;
  return clean;
}

export function loadPalette() {
  try {
    return parsePalette(JSON.parse(localStorage.getItem(STORAGE) ?? "null"));
  } catch {
    return parsePalette(null);
  }
}

export function applyPalette(value: Palette) {
  const root = document.documentElement;
  const assign = (token: string, color?: string) => {
    root.toggleAttribute("data-" + token, !!color);
    if (color) root.style.setProperty("--" + token, color);
    else root.style.removeProperty("--" + token);
  };
  for (const area of areas) {
    const { fill, opacity, ink } = value[area];
    assign(area + "-surface", fill || opacity != null
      ? `color-mix(in srgb, ${fill ?? "var(--bg)"} ${opacity ?? 100}%, transparent)`
      : undefined);
    root.toggleAttribute("data-" + area + "-clear", opacity === 0);
    assign(area + "-text", ink);
  }
  assign("brand-wave", value.brand);
  assign("nav-text", value.navigation);
}

export function savePalette(value: Palette) {
  const clean = parsePalette(value);
  applyPalette(clean);
  try {
    localStorage.setItem(STORAGE, JSON.stringify(clean));
  } catch {
    // Keep the preview usable even in a read-only profile.
  }
  return clean;
}
