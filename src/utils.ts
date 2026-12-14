import type { LyricsPayload, LyricLine, TrackMeta } from "./types";
import { tr } from "./i18n";

/** 当前播放位置对应的歌词行（无同步歌词返回 null） */
export function fmtTime(ms: number): string {
  if (!isFinite(ms) || ms <= 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${s.toString().padStart(2, "0")}`;
}

export function fmtSize(bytes: number): string {
  if (bytes <= 0) return "-";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtDate(secs: number): string {
  if (!secs) return "-";
  const d = new Date(secs * 1000);
  return `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, "0")}-${d
    .getDate()
    .toString()
    .padStart(2, "0")}`;
}

/**
 * 右键菜单/弹出层的视口夹取：保证菜单完整出现在窗口内。
 * x/y 为期望位置（光标或锚点右下角），menuW/menuH 为菜单尺寸，
 * 返回夹取后的坐标（不出右/下边缘，且不为负）。
 */
export function clampMenuPos(
  x: number,
  y: number,
  menuW = 200,
  menuH = 240
): { x: number; y: number } {
  const maxX = Math.max(8, window.innerWidth - menuW - 8);
  const maxY = Math.max(8, window.innerHeight - menuH - 8);
  return {
    x: Math.min(Math.max(8, x), maxX),
    y: Math.min(Math.max(8, y), maxY),
  };
}

/**
 * 菜单渲染后实测尺寸并校正位置（替代估算宽高）：
 * 首帧按估算夹取渲染，下一帧量 offsetWidth/offsetHeight 重新夹取，
 * 菜单项数量变化（如展开歌单列表）也能贴边不出屏。返回 null = 尚未校正。
 */
export function refineMenuPos(
  el: HTMLElement,
  x: number,
  y: number
): { x: number; y: number } | null {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (!w || !h) return null;
  return clampMenuPos(x, y, w, h);
}

export function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/** 根据字符串生成稳定的占位渐变（暖色系：陶土 / 琥珀 / 赭石） */
export function gradientFor(seed: string): string {
  const h = 15 + (hashStr(seed || "?") % 40);
  const h2 = h + 18;
  return `linear-gradient(135deg, hsl(${h}, 52%, 46%), hsl(${h2}, 58%, 32%))`;
}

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

export function trackTitle(t: TrackMeta): string {
  return t.title || t.path.split(/[\\/]/).pop() || tr("未知曲目", "Unknown Track");
}

export function trackArtist(t: TrackMeta): string {
  return t.artist || tr("未知艺术家", "Unknown Artist");
}

export function matchSearch(t: TrackMeta, q: string): boolean {
  if (!q) return true;
  const s = q.toLowerCase();
  return (
    t.title.toLowerCase().includes(s) ||
    t.artist.toLowerCase().includes(s) ||
    t.album.toLowerCase().includes(s)
  );
}

/** 单个字符的"演唱权重"：CJK/全角字符占更多视觉宽度，窄字母/标点权重较低 */
function charWeight(c: string): number {
  const code = c.codePointAt(0) ?? 0;
  if (code >= 0x1100 && (code <= 0x115f || code === 0x3000)) return 2; // CJK 标点/全角空格
  if (code >= 0x2e80 && code <= 0xa4cf) return 2; // CJK 部首-彝文
  if (code >= 0xac00 && code <= 0xd7a3) return 2; // 谚文音节
  if (code >= 0xf900 && code <= 0xfaff) return 2; // CJK 兼容
  if (code >= 0xff00 && code <= 0xff60) return 2; // 全角形式
  if (c === " ") return 0.45; // 空格快
  if ("',.;:!|()[]{}`\"~".includes(c)) return 0.45; // 窄标点
  if ("ilIjft1r".includes(c)) return 0.65; // 窄拉丁字符
  if ("WMmw@#%&".includes(c)) return 1.35; // 宽拉丁字符
  return 1;
}

/** 歌词行的视觉宽度估算（半角字宽为单位：CJK=2、拉丁=1、空格 0.4）。
 *  桌面歌词长行自动缩字号用——与字号基准联动判断这行是否塞得下 */
export function estimateLyricWidth(text: string): number {
  return [...text].reduce((s, c) => s + charWeight(c), 0);
}

/**
 * 歌词行染色推进比例（0~1）：卡拉OK 染色随演唱节奏走。
 * 1) 有逐字时间戳（yrc/QRC/增强 LRC）：按当前时间落在哪个字、
 *    字内按线性插值，精确贴合实际演唱（句内快慢不均）。
 * 2) 无逐字数据：按"每字耗时 ∝ 字符宽度权重"分配行时长，
 *    比匀速好得多（汉字唱得慢、空格标点瞬时掠过）。
 * 行结束时间取下一行起始（与换行判定一致）。
 */
type PreparedWordLine = {
  kind: "words";
  hasExplicitTailEnd: boolean;
  words: { startMs: number; endMs: number; weight: number }[];
  totalWeight: number;
};

type PreparedTextLine = {
  kind: "text";
  weights: number[];
  totalWeight: number;
};

const lyricLinePrepCache = new WeakMap<LyricLine, PreparedWordLine | PreparedTextLine>();

function prepareLyricLine(line: LyricLine): PreparedWordLine | PreparedTextLine {
  const cached = lyricLinePrepCache.get(line);
  if (cached) return cached;

  const rawWords = line.words;
  if (rawWords && rawWords.length) {
    const hasExplicitTailEnd = rawWords[rawWords.length - 1].text.length === 0;
    const words: { startMs: number; endMs: number; weight: number }[] = [];
    let totalWeight = 0;
    for (let i = 0; i < rawWords.length; i++) {
      const rw = rawWords[i];
      if (!rw.text.length) continue;
      let weight = 0;
      for (const c of rw.text) weight += charWeight(c);
      totalWeight += weight;
      words.push({ startMs: rw.startMs, endMs: rw.endMs, weight });
    }
    if (words.length) {
      const prep: PreparedWordLine = { kind: "words", hasExplicitTailEnd, words, totalWeight };
      lyricLinePrepCache.set(line, prep);
      return prep;
    }
  }

  const weights: number[] = [];
  let totalWeight = 0;
  for (const c of line.text) {
    const w = charWeight(c);
    weights.push(w);
    totalWeight += w;
  }
  const prep: PreparedTextLine = { kind: "text", weights, totalWeight };
  lyricLinePrepCache.set(line, prep);
  return prep;
}

export function lyricLineProgress(
  line: LyricLine,
  posIn: number,
  lineEnd: number
): number {
  const start = line.timeMs ?? 0;
  const end = Math.max(start + 400, lineEnd);
  if (end <= start) return 0;
  const pos = Math.min(end, Math.max(start, posIn));

  const prep = prepareLyricLine(line);
  if (prep.totalWeight <= 0) return 0;

  if (prep.kind === "words") {
    const { words, hasExplicitTailEnd, totalWeight } = prep;
    let sungWeight = 0;
    const lastIdx = words.length - 1;
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const wEnd =
        !hasExplicitTailEnd && i === lastIdx && w.endMs === w.startMs + 600
          ? Math.max(w.endMs, Math.min(end, w.startMs + 1500))
          : w.endMs;
      if (pos >= wEnd) sungWeight += w.weight;
      else if (pos > w.startMs)
        sungWeight += w.weight * ((pos - w.startMs) / (wEnd - w.startMs || 1));
    }
    return Math.min(1, sungWeight / totalWeight);
  }

  // 无逐字数据：按预计算的字宽权重分摊行时长（60fps 零字符串拆分与数组分配）
  const { weights, totalWeight } = prep;
  const span = end - start;
  let cursor = start;
  let sungWeight = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i];
    const wEnd = cursor + (w / totalWeight) * span;
    if (pos >= wEnd) sungWeight += w;
    else if (pos > cursor) {
      sungWeight += w * ((pos - cursor) / (wEnd - cursor || 1));
      break;
    } else {
      break;
    }
    cursor = wEnd;
  }
  return Math.min(1, sungWeight / totalWeight);
}

/**
 * 更新当前歌词行的逐字染色进度（0~1）：
 * - 单行歌词：沿用 CSS `clip-path: inset(0 calc(100% - var(--fill, 0%)) 0 0)`（零测量开销）。
 * - 折行歌词（2 行及以上）：用 Range.getClientRects() 生成百分比 polygon 按视觉行
 *   依次扫色，避免多行同时从左到右扫满（百分比坐标对 CSS zoom 与 transform: scale() 均免疫）。
 */
type LyricLayoutCache = {
  cw: number;
  ch: number;
  text: string;
  single: boolean;
  ovLeft: number;
  ovTop: number;
  ovWidth: number;
  ovHeight: number;
  rows: { left: number; right: number; top: number; bottom: number }[];
  widths: number[];
  totalW: number;
};

const lyricLayoutCache = new WeakMap<HTMLElement, LyricLayoutCache>();
const lyricOverlaySpanCache = new WeakMap<HTMLElement, HTMLElement | null>();
const lyricOverlayOwner = new WeakMap<HTMLElement, HTMLElement>();
const lyricObserved = new WeakSet<HTMLElement>();
const lyricLastFillCache = new WeakMap<HTMLElement, number>();

const lyricResizeObserver =
  typeof ResizeObserver !== "undefined"
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          const ov = entry.target as HTMLElement;
          lyricLayoutCache.delete(ov);
          const owner = lyricOverlayOwner.get(ov);
          if (owner) lyricLastFillCache.delete(owner);
        }
      })
    : null;

function getLyricOverlaySpan(el: HTMLElement): HTMLElement | null {
  const cached = lyricOverlaySpanCache.get(el);
  if (cached !== undefined && (cached === null || cached.isConnected)) {
    return cached;
  }
  const ov = el.querySelector<HTMLElement>(".lyric-fill-ov > span");
  lyricOverlaySpanCache.set(el, ov);
  if (ov) lyricOverlayOwner.set(ov, el);
  return ov;
}

export function applyLyricFill(el: HTMLElement, fill: number): void {
  const clamped = Math.max(0, Math.min(1, fill));
  const prevFill = lyricLastFillCache.get(el);
  // 进度变化极微（<0.15%）时跳过 DOM 读/写，减少 60fps 冗余样式重算
  if (prevFill !== undefined && Math.abs(clamped - prevFill) < 0.0015 && clamped > 0 && clamped < 1) {
    return;
  }
  lyricLastFillCache.set(el, clamped);
  const ov = getLyricOverlaySpan(el);
  // 先读后写：稳态直接命中缓存（零 clientWidth/clientHeight 布局读），
  // 窗口缩放或字号调整由 ResizeObserver 自动失效重建
  let layout: LyricLayoutCache | null = null;
  if (ov) {
    const textNode = ov.firstChild;
    if (textNode) {
      const text = textNode.textContent ?? "";
      const cached = lyricLayoutCache.get(ov);
      if (cached && cached.text === text) {
        layout = cached;
      } else {
        const cw = ov.clientWidth;
        const ch = ov.clientHeight;
        if (cw > 0 && ch > 0) {
          const range = document.createRange();
          range.selectNodeContents(textNode);
          const rawRects = range.getClientRects();
          if (rawRects.length <= 1) {
            layout = {
              cw,
              ch,
              text,
              single: true,
              ovLeft: 0,
              ovTop: 0,
              ovWidth: 0,
              ovHeight: 0,
              rows: [],
              widths: [],
              totalW: 0,
            };
          } else {
            const ovRect = ov.getBoundingClientRect();
            const rows: { left: number; right: number; top: number; bottom: number }[] = [];
            for (let i = 0; i < rawRects.length; i++) {
              const r = rawRects[i];
              if (r.width <= 0 && r.height <= 0) continue;
              const prev = rows[rows.length - 1];
              if (prev && Math.abs(r.top - prev.top) < Math.max(4, prev.bottom - prev.top) * 0.5) {
                prev.left = Math.min(prev.left, r.left);
                prev.right = Math.max(prev.right, r.right);
                prev.top = Math.min(prev.top, r.top);
                prev.bottom = Math.max(prev.bottom, r.bottom);
              } else {
                rows.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
              }
            }
            const widths = rows.map((r) => Math.max(0, r.right - r.left));
            const totalW = widths.reduce((a, b) => a + b, 0);
            layout = {
              cw,
              ch,
              text,
              single: rows.length <= 1 || ovRect.width <= 0 || ovRect.height <= 0 || totalW <= 0,
              ovLeft: ovRect.left,
              ovTop: ovRect.top,
              ovWidth: ovRect.width,
              ovHeight: ovRect.height,
              rows,
              widths,
              totalW,
            };
          }
          lyricLayoutCache.set(ov, layout);
          if (lyricResizeObserver && !lyricObserved.has(ov)) {
            lyricObserved.add(ov);
            lyricResizeObserver.observe(ov);
          }
        }
      }
    }
  }

  el.style.setProperty("--fill", `${(clamped * 100).toFixed(2)}%`);
  if (!ov) return;
  if (!layout || layout.single) {
    if (ov.style.clipPath) ov.style.clipPath = "";
    return;
  }
  if (clamped <= 0) {
    ov.style.clipPath = "polygon(0% 0%, 0% 0%, 0% 0%)";
    return;
  }
  if (clamped >= 1) {
    ov.style.clipPath = "none";
    return;
  }
  const { rows, widths, totalW, ovLeft, ovTop, ovWidth, ovHeight } = layout;
  let target = clamped * totalW;
  let m = rows.length - 1;
  let rowFillPx = widths[m];
  for (let i = 0; i < rows.length; i++) {
    if (target <= widths[i] || i === rows.length - 1) {
      m = i;
      rowFillPx = Math.min(widths[i], Math.max(0, target));
      break;
    }
    target -= widths[i];
  }
  const pctX = (x: number) =>
    `${Math.max(0, Math.min(100, ((x - ovLeft) / ovWidth) * 100)).toFixed(2)}%`;
  const pctY = (y: number) =>
    `${Math.max(0, Math.min(100, ((y - ovTop) / ovHeight) * 100)).toFixed(2)}%`;
  const xCur = pctX(rows[m].left + rowFillPx);
  const yTop = m === 0 ? "0%" : pctY((rows[m - 1].bottom + rows[m].top) / 2);
  const yBot = m === rows.length - 1 ? "100%" : pctY((rows[m].bottom + rows[m + 1].top) / 2);
  if (m === 0) {
    ov.style.clipPath = `polygon(0% 0%, ${xCur} 0%, ${xCur} ${yBot}, 0% ${yBot})`;
  } else {
    ov.style.clipPath = `polygon(0% 0%, 100% 0%, 100% ${yTop}, ${xCur} ${yTop}, ${xCur} ${yBot}, 0% ${yBot})`;
  }
}

export function clearLyricFill(el: HTMLElement): void {
  el.style.removeProperty("--fill");
  lyricLastFillCache.delete(el);
  const ov = getLyricOverlaySpan(el);
  if (ov) {
    ov.style.clipPath = "";
    lyricLayoutCache.delete(ov);
    if (lyricResizeObserver && lyricObserved.has(ov)) {
      lyricResizeObserver.unobserve(ov);
      lyricObserved.delete(ov);
    }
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

/** 判断是否为需经后端拉取落盘的远程封面（含逻辑 Navidrome `nd-cover://` URI） */
export function isRemoteCover(src?: string | null): boolean {
  return (
    !!src &&
    (src.startsWith("http://") ||
      src.startsWith("https://") ||
      src.startsWith("nd-cover://"))
  );
}

/** 远程封面 URL → 后端落盘路径的进程内 LRU 缓存（Promise 复用 + 同步命中表，防重复下载与滚动闪烁；
 *  失败结果自动驱逐不永久缓存，容量上限 600 防内存泄漏）。 */
const REMOTE_COVER_CACHE_MAX = 600;
export const remoteCoverCache = new Map<string, Promise<string | null>>();
const remoteCoverResolved = new Map<string, string>();

export function getCachedRemoteCover(url: string): string | null {
  return remoteCoverResolved.get(url) ?? null;
}

/** 驱逐单个失效的远程封面缓存（缓存目录清空/LRU 回收后允许自愈重下） */
export function evictRemoteCover(url: string): void {
  remoteCoverCache.delete(url);
  remoteCoverResolved.delete(url);
}

/** 清空全部远程封面内存缓存（用户清空缓存或切换缓存目录时调用） */
export function clearRemoteCoverCache(): void {
  remoteCoverCache.clear();
  remoteCoverResolved.clear();
}

export function fetchRemoteCover(
  url: string,
  fetcher: (src: string) => Promise<string>
): Promise<string | null> {
  const hit = remoteCoverCache.get(url);
  if (hit) {
    // 刷新 LRU 位置
    remoteCoverCache.delete(url);
    remoteCoverCache.set(url, hit);
    return hit;
  }
  const p = fetcher(url)
    .then((path) => path || null)
    .catch(() => null)
    .then((res) => {
      if (res) {
        remoteCoverResolved.set(url, res);
        while (remoteCoverResolved.size > REMOTE_COVER_CACHE_MAX) {
          const oldest = remoteCoverResolved.keys().next().value;
          if (oldest !== undefined) remoteCoverResolved.delete(oldest);
          else break;
        }
      } else if (remoteCoverCache.get(url) === p) {
        remoteCoverCache.delete(url);
      }
      return res;
    });
  remoteCoverCache.set(url, p);
  while (remoteCoverCache.size > REMOTE_COVER_CACHE_MAX) {
    const oldest = remoteCoverCache.keys().next().value;
    if (oldest !== undefined) remoteCoverCache.delete(oldest);
    else break;
  }
  return p;
}

/** 封面色板提取进程内 LRU 缓存：DynamicBackdrop / NowPlaying / 拟物播放页共享一次 IPC 结果 */
const COVER_PALETTE_CACHE_MAX = 128;
const coverPaletteCache = new Map<string, Promise<string[]>>();

export function extractCoverPaletteCached(
  cover: string,
  fetcher: (c: string) => Promise<string[]>
): Promise<string[]> {
  const hit = coverPaletteCache.get(cover);
  if (hit) {
    coverPaletteCache.delete(cover);
    coverPaletteCache.set(cover, hit);
    return hit;
  }
  const p = fetcher(cover)
    .then((rows) => (Array.isArray(rows) ? rows : []))
    .catch(() => [] as string[])
    .then((res) => {
      if (res.length === 0 && coverPaletteCache.get(cover) === p) {
        coverPaletteCache.delete(cover);
      }
      return res;
    });
  coverPaletteCache.set(cover, p);
  while (coverPaletteCache.size > COVER_PALETTE_CACHE_MAX) {
    const oldest = coverPaletteCache.keys().next().value;
    if (oldest !== undefined) coverPaletteCache.delete(oldest);
    else break;
  }
  return p;
}
