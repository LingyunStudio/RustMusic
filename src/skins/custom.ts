import { convertFileSrc } from "@tauri-apps/api/core";
import type { SkinTextTone } from "./presets";

export const DEFAULT_SKIN_OPACITY = 70;

/**
 * 透明度映射（0~100，默认 70，严格保持深色/浅色主题分明）：
 * - --skin-img-opacity：壁纸本体可见度（0%→0.18，70%→0.78，100%→1.00）；
 * - --skin-scrim-opacity：0%~70% 保持 1.00，70%~100% 柔和放松至 0.68。
 */
export function applySkinOpacityVars(v: number) {
  const clamped = Math.max(0, Math.min(100, v));
  const root = document.documentElement.style;
  const imgOpacity = 0.18 + (clamped / 100) * 0.82;
  const scrimOpacity =
    clamped <= DEFAULT_SKIN_OPACITY
      ? 1
      : 1 - ((clamped - DEFAULT_SKIN_OPACITY) / (100 - DEFAULT_SKIN_OPACITY)) * 0.32;
  root.setProperty("--skin-img-opacity", imgOpacity.toFixed(3));
  root.setProperty("--skin-scrim-opacity", scrimOpacity.toFixed(3));
}

// ---------- 自定义图片皮肤 ----------

export const CUSTOM_SKIN = "custom";
const CUSTOM_IMG_KEY = "rustmusic_custom_skin_img";
const CUSTOM_FILL_KEY = "rustmusic_custom_skin_fill";
const CUSTOM_SCRIM_KEY = "rustmusic_custom_skin_scrim";
const CUSTOM_TEXT_KEY = "rustmusic_custom_skin_text";
const CUSTOM_ALPHA_KEY = "rustmusic_custom_skin_alpha";
const CUSTOM_LIST_KEY = "rustmusic_custom_skins";

export type CustomFill = "cover" | "contain" | "stretch" | "tile";

export interface CustomSkinSettings {
  fill: CustomFill;
  /** 透明度 0-100：100 = 原图最清晰（纱最轻） */
  scrim: number;
  /** 文字色系：auto 采样图片亮度自动选择 */
  text: "auto" | "light" | "dark";
}

export function loadCustomSkinSettings(): CustomSkinSettings {
  return {
    fill: (localStorage.getItem(CUSTOM_FILL_KEY) as CustomFill) || "cover",
    scrim: Number(localStorage.getItem(CUSTOM_ALPHA_KEY) ?? String(DEFAULT_SKIN_OPACITY)),
    text: (localStorage.getItem(CUSTOM_TEXT_KEY) as SkinTextTone) || "auto",
  };
}

/** 保存设置（不含激活图片——激活图片走 setActiveCustomImage，避免互相覆盖） */
export function saveCustomSkinSettings(s: CustomSkinSettings) {
  localStorage.setItem(CUSTOM_FILL_KEY, s.fill);
  localStorage.setItem(CUSTOM_ALPHA_KEY, String(s.scrim));
  localStorage.setItem(CUSTOM_TEXT_KEY, s.text);
}

const FILL_CSS: Record<CustomFill, [string, string]> = {
  cover: ["cover", "no-repeat"],
  contain: ["contain", "no-repeat"],
  stretch: ["100% 100%", "no-repeat"],
  tile: ["auto", "repeat"],
};

/** 应用自定义皮肤的填充/透明度/文字色系（严格保留深色/浅色主题明暗） */
export function applyCustomSkinVars() {
  const s = loadCustomSkinSettings();
  if (!activeCustomImage()) return;
  const root = document.documentElement.style;
  const [size, repeat] = FILL_CSS[s.fill] ?? FILL_CSS.cover;
  root.setProperty("--skin-fill", size);
  root.setProperty("--skin-repeat", repeat);
  applySkinOpacityVars(s.scrim);
  root.setProperty(
    "--skin-scrim-dark",
    "linear-gradient(180deg, rgba(12,10,18,0.34) 0%, rgba(12,10,18,0.52) 100%)"
  );
  root.setProperty(
    "--skin-scrim-light",
    "linear-gradient(180deg, rgba(248,250,254,0.44) 0%, rgba(248,250,254,0.58) 100%)"
  );
  document.documentElement.dataset.skinTone = "mid";
  if (s.text !== "auto") {
    document.documentElement.dataset.customText = s.text;
  } else {
    delete document.documentElement.dataset.customText;
    void applyCustomAutoText();
  }
}

/** 自动文字色系：采样自定义图片平均亮度，写入 data-skin-tone 并按亮度自动匹配文字 */
export async function applyCustomAutoText() {
  const imgPath = activeCustomImage();
  if (!imgPath) return;
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = convertFileSrc(imgPath);
    await img.decode();
    const c = document.createElement("canvas");
    c.width = 32;
    c.height = 32;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, 32, 32);
    const d = ctx.getImageData(0, 0, 32, 32).data;
    let acc = 0;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      acc += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      n++;
    }
    const avg = acc / n / 255;
    if (document.documentElement.dataset.skinKey !== CUSTOM_SKIN || imgPath !== activeCustomImage()) return;
    document.documentElement.dataset.skinTone =
      avg > 0.62 ? "light" : avg < 0.38 ? "dark" : "mid";
  } catch {
    if (document.documentElement.dataset.skinKey === CUSTOM_SKIN && imgPath === activeCustomImage()) {
      document.documentElement.dataset.skinTone = "mid";
    }
  }
}

/** 用户添加的自定义图片列表（可多张，删除不受限） */
export function loadCustomImages(): string[] {
  const raw = localStorage.getItem(CUSTOM_LIST_KEY);
  if (raw) {
    try {
      const v = JSON.parse(raw);
      if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
    } catch {
      /* 损坏则回落迁移 */
    }
  }
  // 旧版单图迁移
  const legacy = localStorage.getItem(CUSTOM_IMG_KEY);
  return legacy ? [legacy] : [];
}

export function saveCustomImages(list: string[]) {
  localStorage.setItem(CUSTOM_LIST_KEY, JSON.stringify(list));
}

/** 当前激活的自定义图片路径（空 = 未选） */
export function activeCustomImage(): string {
  return localStorage.getItem(CUSTOM_IMG_KEY) ?? "";
}

export function setActiveCustomImage(path: string) {
  if (path) localStorage.setItem(CUSTOM_IMG_KEY, path);
  else localStorage.removeItem(CUSTOM_IMG_KEY);
}
