/**
 * 皮肤系统入口：预设艺术数据（presets.ts）与自定义图片皮肤（custom.ts）分离，
 * 此处提供统一的加载、应用、URI 缓存管理与公共导出。
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { tr } from "../i18n";
import { applySkinColors, loadSkinColors } from "./colors";
import { SKINS, type Skin, type SkinTextTone, type SkinTone } from "./presets";
import {
  CUSTOM_SKIN,
  DEFAULT_SKIN_OPACITY,
  activeCustomImage,
  applyCustomSkinVars,
  applySkinOpacityVars,
} from "./custom";

export { SKINS, VINYL_BAR_DATA, type Skin, type SkinTextTone, type SkinTone } from "./presets";
export {
  CUSTOM_SKIN,
  DEFAULT_SKIN_OPACITY,
  activeCustomImage,
  applyCustomAutoText,
  applyCustomSkinVars,
  applySkinOpacityVars,
  loadCustomImages,
  loadCustomSkinSettings,
  saveCustomImages,
  saveCustomSkinSettings,
  setActiveCustomImage,
  type CustomFill,
  type CustomSkinSettings,
} from "./custom";

export function skinName(s: Skin): string {
  return tr(s.name, s.nameEn);
}

export function skinDesc(s: Skin): string {
  return tr(s.desc, s.descEn);
}

const SKIN_KEY = "rustmusic.skin";
const BUILTIN_ALPHA_KEY = "rustmusic.skin.opacity.v4";
const BUILTIN_TEXT_KEY = "rustmusic.skin.text";
export const DEFAULT_SKIN = "default";

const URI_CACHE = new Map<string, string>();

/** 读取自带皮肤透明度（0~100，默认 70，向上更通透清晰、向下更柔和淡雅） */
export function loadSkinOpacity(): number {
  const raw = localStorage.getItem(BUILTIN_ALPHA_KEY);
  if (raw == null) return DEFAULT_SKIN_OPACITY;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : DEFAULT_SKIN_OPACITY;
}

/** 保存并立即应用自带皮肤透明度 */
export function saveSkinOpacity(v: number) {
  const clamped = Math.max(0, Math.min(100, Math.round(v)));
  localStorage.setItem(BUILTIN_ALPHA_KEY, String(clamped));
  applySkinOpacityVars(clamped);
}

/** 读取自带皮肤文字色系（auto = 跟随当前深/浅主题默认适配，light/dark 仅覆盖文字色，不改变主题明暗） */
export function loadSkinTextTone(): SkinTextTone {
  const raw = localStorage.getItem(BUILTIN_TEXT_KEY);
  return raw === "light" || raw === "dark" ? raw : "auto";
}

export function saveSkinTextTone(t: SkinTextTone) {
  localStorage.setItem(BUILTIN_TEXT_KEY, t);
  applyBuiltinTextTone(t);
}

function applyBuiltinTextTone(t = loadSkinTextTone()) {
  if (t === "light" || t === "dark") {
    document.documentElement.dataset.customText = t;
  } else {
    delete document.documentElement.dataset.customText;
  }
}

/** 皮肤背景的 data/asset URI；默认皮肤返回 null（走内置渐变氛围）。
 *  calm=true 时若皮肤提供音频律动基座版则改用之（动态元素交由律动层） */
export function skinUri(key: string, calm = false): string | null {
  if (key === CUSTOM_SKIN) {
    const img = activeCustomImage();
    if (!img) return null;
    return `url("${convertFileSrc(img).replace(/["\\]/g, "\\$&")}")`;
  }
  if (!key || key === DEFAULT_SKIN) return null;
  const cacheKey = calm ? `${key}|calm` : key;
  const cached = URI_CACHE.get(cacheKey);
  if (cached) return cached;
  const skin = SKINS.find((s) => s.key === key);
  if (!skin) return null;
  if (skin.img) {
    const uri = `url("${skin.img}")`;
    URI_CACHE.set(cacheKey, uri);
    return uri;
  }
  const svg = calm && skin.svgCalm ? skin.svgCalm : skin.svg;
  if (!svg) return null;
  const uri = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  URI_CACHE.set(cacheKey, uri);
  return uri;
}

/** 皮肤选择器缩略图 URI（位图皮肤优先返回轻量缩略图，SVG 皮肤复用 data URI） */
export function skinThumbUri(key: string): string | null {
  const skin = SKINS.find((s) => s.key === key);
  if (skin?.thumb) return `url("${skin.thumb}")`;
  return skinUri(key);
}

export function applySkin(key: string, calm = skinSupportsFx(key)) {
  const root = document.documentElement.style;
  const ds = document.documentElement.dataset;
  const uri = skinUri(key, calm);
  applySkinColors(uri ? loadSkinColors() : {});
  if (uri) {
    root.setProperty("--skin-url", uri);
    root.removeProperty("--skin-scrim");
    root.removeProperty("--skin-glass-a");
    root.removeProperty("--skin-bar-a");
    root.removeProperty("--skin-blur");
    root.removeProperty("--skin-shadow-a");
    root.removeProperty("--skin-veil");
    ds.skin = "on";
    ds.skinKey = key;
    if (key === CUSTOM_SKIN) {
      applyCustomSkinVars();
    } else {
      root.removeProperty("--skin-fill");
      root.removeProperty("--skin-repeat");
      applySkinOpacityVars(loadSkinOpacity());
      applyBuiltinTextTone();
      const skin = SKINS.find((s) => s.key === key);
      if (skin) {
        ds.skinTone = skin.tone;
        root.setProperty("--skin-scrim-dark", skin.scrimDark);
        root.setProperty("--skin-scrim-light", skin.scrimLight);
      } else {
        ds.skinTone = "mid";
      }
    }
  } else {
    root.removeProperty("--skin-url");
    root.removeProperty("--skin-scrim");
    root.removeProperty("--skin-scrim-dark");
    root.removeProperty("--skin-scrim-light");
    root.removeProperty("--skin-scrim-opacity");
    root.removeProperty("--skin-fill");
    root.removeProperty("--skin-repeat");
    root.removeProperty("--skin-img-opacity");
    root.removeProperty("--skin-glass-a");
    root.removeProperty("--skin-bar-a");
    root.removeProperty("--skin-blur");
    root.removeProperty("--skin-shadow-a");
    root.removeProperty("--skin-veil");
    ds.skin = "off";
    delete ds.skinKey;
    delete ds.skinTone;
    delete ds.customText;
  }
}

export function loadSkin(): string {
  return localStorage.getItem(SKIN_KEY) ?? DEFAULT_SKIN;
}

/** 该皮肤是否支持音频律动（提供基座版） */
export function skinSupportsFx(key: string): boolean {
  return SKINS.some((s) => s.key === key && !!s.svgCalm);
}

export function saveSkin(key: string) {
  localStorage.setItem(SKIN_KEY, key);
}

/** 清理未激活皮肤的 SVG data URI 缓存（防止打开皮肤选择器/频繁切皮肤后常驻十余份大图字符串） */
export function pruneSkinUriCache(activeKey?: string) {
  if (!activeKey || activeKey === DEFAULT_SKIN || activeKey === CUSTOM_SKIN) {
    URI_CACHE.clear();
    return;
  }
  for (const k of Array.from(URI_CACHE.keys())) {
    if (k !== activeKey && k !== `${activeKey}|calm`) {
      URI_CACHE.delete(k);
    }
  }
}

