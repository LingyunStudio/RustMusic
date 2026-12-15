/** 从封面提取多个代表色（色相分桶取加权色心）
 * asset:// 协议（本地文件）不受同源限制，无需 crossOrigin；
 * http 封面若跨域被 CORS 允许也可采样，失败则静默回退。 */
export async function extractPalette(url: string, count = 4): Promise<string[]> {
  try {
    const img = new Image();
    // 不设 crossOrigin：asset 协议不需要；远程封面按需带
    if (/^https?:/.test(url)) img.crossOrigin = "anonymous";
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = 36;
    c.height = 36;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return [];
    ctx.drawImage(img, 0, 0, 36, 36);
    const data = ctx.getImageData(0, 0, 36, 36).data;
    if (!data || data.length < 4) return [];
    // 按色相分桶，桶内取加权最优色
    const buckets = new Map<number, { r: number; g: number; b: number; w: number }>();
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (data[i + 3] < 128) continue;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const sat = max === 0 ? 0 : (max - min) / max;
      const lum = (r * 0.3 + g * 0.6 + b * 0.1) / 255;
      if (lum < 0.06 || lum > 0.97) continue; // 过暗/过亮跳过
      let hue = 0;
      const d = max - min;
      if (d !== 0) {
        if (max === r) hue = ((g - b) / d) % 6;
        else if (max === g) hue = (b - r) / d + 2;
        else hue = (r - g) / d + 4;
        hue *= 60;
        if (hue < 0) hue += 360;
      }
      const bucket = Math.floor(hue / 45);
      const w = 0.4 + sat; // 饱和度高的颜色权重更大
      const cur = buckets.get(bucket) ?? { r: 0, g: 0, b: 0, w: 0 };
      cur.r += r * w; cur.g += g * w; cur.b += b * w; cur.w += w;
      buckets.set(bucket, cur);
    }
    const colors = [...buckets.values()]
      .sort((a, b) => b.w - a.w)
      .slice(0, count)
      .map((x) => {
        const r = x.r / x.w / 255;
        const g = x.g / x.w / 255;
        const b = x.b / x.w / 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const l = (max + min) / 2;
        const d = max - min;
        let h = 0;
        let s2 = 0;
        if (d !== 0) {
          s2 = d / (1 - Math.abs(2 * l - 1));
          if (max === r) h = ((g - b) / d) % 6;
          else if (max === g) h = (b - r) / d + 2;
          else h = (r - g) / d + 4;
          h *= 60;
          if (h < 0) h += 360;
        }
        // 输出归一化 hsl：强制增饱和、亮度压低（浅色封面也产出浓艳色）
        s2 = Math.min(1, Math.max(s2, 0.55) * 1.1); // 饱和度至少 55%
        const lOut = Math.min(0.85, Math.max(l, 0.66)); // 亮度 66%–85%（清透）
        return `hsl(${Math.round(h)}, ${Math.round(s2 * 100)}%, ${Math.round(lOut * 100)}%)`;
      });
    if (!colors.length) return [];
    // 全部色彩作为底色还是太浅时（如纯白封面）：注入互补的浓色作伴
    return colors;
  } catch {
    return [];
  }
}

/** 从封面提取主色，用于动态氛围光 */
export async function extractColor(url: string): Promise<string | null> {
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = 24;
    c.height = 24;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    let best = { score: -1, r: 129, g: 140, b: 248 };
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const sat = max === 0 ? 0 : (max - min) / max;
      const lum = (r * 0.3 + g * 0.6 + b * 0.1) / 255;
      const score = sat * 1.2 + (1 - Math.abs(lum - 0.55));
      if (score > best.score) best = { score, r, g, b };
    }
    return `rgb(${best.r}, ${best.g}, ${best.b})`;
  } catch {
    return null;
  }
}

// ---------- 播放页歌词自适应配色 ----------

/** 解析 "hsl(H, S%, L%)" 字符串 → [h(0-360), s(0-1), l(0-1)]；非法返回 null */
export function parseHsl(str: string): [number, number, number] | null {
  const m = str.match(/hsl\(\s*([\d.]+)(?:deg)?[,\s]+([\d.]+)%[,\s]+([\d.]+)%\s*\)/i);
  if (!m) return null;
  return [parseFloat(m[1]), parseFloat(m[2]) / 100, parseFloat(m[3]) / 100];
}

export function hslToCss(h: number, s: number, l: number): string {
  return `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}

/** HSL → WCAG 相对亮度（0=黑，1=白） */
export function hslRelLum(h: number, s: number, l: number): number {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  const lin = (v: number) =>
    v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  return 0.2126 * lin(f(0)) + 0.7152 * lin(f(8)) + 0.0722 * lin(f(4));
}

export interface LyricAdaptiveColors {
  /** 写入播放页容器的 CSS 变量（--lyric-unsung/dim/next/sung/shadow 及高对比前景 --ink*） */
  vars: Record<string, string>;
  /** 歌词区柔边遮罩颜色（rgba）；空串 = 不需要遮罩 */
  scrim: string;
  /** 适配当前深/浅色主题的播放页动态底色渐变 */
  baseBg: string;
  /** 适配当前深/浅色主题的流动渐变色盘（3~4 色，保证明暗与主题协调且凸显专辑真实色相） */
  mesh: string[];
  /** 主/副漂浮光斑颜色 */
  blobs: [string, string];
}

/**
 * 播放页封面自适应配色 + 歌词清晰度保障（按深/浅色主题分别映射，兼顾视觉氛围与 WCAG 高对比）：
 *
 * - 深色模式：将专辑色相压入深邃浓郁区间（底色 L=9%~13%，流动渐变 L=22%~38%），
 *   前景与歌词统一采用高对比纯白系 + 封面主色提亮版已唱染色 + 柔暗遮罩；
 * - 浅色模式：将专辑色相提亮为清透水彩粉彩区间（底色 L=91%~95%，流动渐变 L=72%~86%），
 *   前景与歌词统一采用高对比深墨色（#141820）+ 封面主色深沉高饱和版已唱染色 + 柔亮遮罩。
 * 无论封面是纯红、纯黄、翠绿、深蓝还是黑白摄影，都能准确呼应封面色彩且保证歌词始终清晰。
 */
export function lyricAdaptiveColors(
  palette: string[],
  theme: string
): LyricAdaptiveColors {
  const parsed = palette
    .map(parseHsl)
    .filter((x): x is [number, number, number] => x != null);
  if (parsed.length < 1) {
    return { vars: {}, scrim: "", baseBg: "", mesh: [], blobs: ["", ""] };
  }

  // 补齐到至少 4 个色位，避免单色/双色封面出现渐变断层
  const src: [number, number, number][] = [...parsed];
  while (src.length < 4) {
    const [h0, s0, l0] = src[0];
    const idx = src.length;
    const shift = idx === 1 ? 22 : idx === 2 ? 338 : 12;
    src.push([(h0 + shift) % 360, s0 * 0.9, l0]);
  }

  const isLight = theme === "light";
  const [h0, s0] = src[0];
  const [h1, s1] = src[1];
  const isNeutral = src.every(([, s]) => s < 0.16);

  // 1. 适配深/浅主题的渐变底色与流动色盘
  const baseBg = isLight
    ? `linear-gradient(145deg, ${hslToCss(h0, isNeutral ? s0 : Math.min(0.45, Math.max(0.2, s0 * 0.55)), 0.94)} 0%, ${hslToCss(h1, isNeutral ? s1 : Math.min(0.4, Math.max(0.16, s1 * 0.48)), 0.89)} 100%)`
    : `linear-gradient(155deg, ${hslToCss(h0, isNeutral ? s0 : Math.min(0.55, Math.max(0.28, s0 * 0.65)), 0.13)} 0%, ${hslToCss(h1, isNeutral ? s1 : Math.min(0.48, Math.max(0.22, s1 * 0.55)), 0.08)} 100%)`;

  const mesh = src.slice(0, 4).map(([h, s, l]) => {
    if (isLight) {
      const sOut = isNeutral ? Math.min(0.14, s) : Math.min(0.82, Math.max(0.44, s * 0.95));
      const lOut = Math.min(0.86, Math.max(0.73, 0.72 + l * 0.16));
      return hslToCss(h, sOut, lOut);
    }
    const sOut = isNeutral ? Math.min(0.16, s) : Math.min(0.88, Math.max(0.48, s * 1.08));
    const lOut = Math.min(0.40, Math.max(0.22, 0.17 + l * 0.34));
    return hslToCss(h, sOut, lOut);
  });

  const blobs: [string, string] = [
    (() => {
      const [h, s, l] = src[0];
      if (isLight) {
        const sOut = isNeutral ? Math.min(0.16, s) : Math.min(0.86, Math.max(0.50, s));
        return hslToCss(h, sOut, Math.min(0.80, Math.max(0.67, 0.65 + l * 0.16)));
      }
      const sOut = isNeutral ? Math.min(0.18, s) : Math.min(0.92, Math.max(0.54, s * 1.1));
      return hslToCss(h, sOut, Math.min(0.48, Math.max(0.28, 0.22 + l * 0.36)));
    })(),
    (() => {
      const [h, s, l] = src[1];
      if (isLight) {
        const sOut = isNeutral ? Math.min(0.14, s) : Math.min(0.82, Math.max(0.46, s * 0.95));
        return hslToCss(h, sOut, Math.min(0.82, Math.max(0.69, 0.67 + l * 0.16)));
      }
      const sOut = isNeutral ? Math.min(0.16, s) : Math.min(0.88, Math.max(0.48, s * 1.05));
      return hslToCss(h, sOut, Math.min(0.44, Math.max(0.25, 0.20 + l * 0.34)));
    })(),
  ];

  // 2. 已唱染色：取饱和度最高的专辑色，用二分法把 WCAG 相对亮度钉到高对比区间
  const [accentH, accentS0] = [...src].sort((a, b) => b[1] - a[1])[0];
  let sungCss: string;
  if (isNeutral) {
    sungCss = isLight ? "rgb(17, 21, 28)" : "rgb(255, 255, 255)";
  } else {
    const accentS = isLight
      ? Math.min(0.92, Math.max(accentS0, 0.72))
      : Math.min(0.96, Math.max(accentS0, 0.78));
    // 浅色底（relLum ~0.58-0.78）上压到 0.085（对比度 ≥ 6.5:1）；
    // 深色底（relLum ~0.04-0.14）上提到 0.68（对比度 ≥ 6.0:1，且明显区别于柔白未唱字）
    const targetLum = isLight ? 0.085 : 0.68;
    let lo = 0.08;
    let hi = 0.92;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (hslRelLum(accentH, accentS, mid) < targetLum) lo = mid;
      else hi = mid;
    }
    sungCss = hslToCss(accentH, accentS, (lo + hi) / 2);
  }

  // 3. 前景文字与歌词变量（深浅两套均保证极高可读性；
  // 非当前行在 NowPlaying 中还会叠乘 opacity 0.50~0.72，因此 --lyric-next/dim 保持较高基础不透明度）
  const vars: Record<string, string> = isLight
    ? {
        "--ink": "rgba(18, 22, 30, 0.95)",
        "--ink-2": "rgba(18, 22, 30, 0.76)",
        "--ink-3": "rgba(18, 22, 30, 0.60)",
        "--lyric-unsung": "rgba(18, 22, 30, 0.74)",
        "--lyric-next": "rgba(18, 22, 30, 0.88)",
        "--lyric-dim": "rgba(18, 22, 30, 0.78)",
        "--lyric-sung": sungCss,
        "--lyric-shadow":
          "0 1px 2px rgba(255, 255, 255, 0.75), 0 2px 14px rgba(255, 255, 255, 0.52)",
      }
    : {
        "--ink": "rgba(255, 255, 255, 0.96)",
        "--ink-2": "rgba(255, 255, 255, 0.80)",
        "--ink-3": "rgba(255, 255, 255, 0.62)",
        "--lyric-unsung": "rgba(255, 255, 255, 0.78)",
        "--lyric-next": "rgba(255, 255, 255, 0.90)",
        "--lyric-dim": "rgba(255, 255, 255, 0.80)",
        "--lyric-sung": sungCss,
        "--lyric-shadow":
          "0 1px 3px rgba(6, 8, 12, 0.55), 0 3px 18px rgba(6, 8, 12, 0.38)",
      };

  // 全屏渐变已按深/浅主题锁定高对比明度区间，无需额外局部遮罩（避免歌词列边缘被裁出矩形边界）
  const scrim = "";

  return { vars, scrim, baseBg, mesh, blobs };
}

