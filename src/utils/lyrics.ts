import type { CurrentTrack, LyricLine, LyricsPayload } from "../types";

/** 根据有序时间轴二分定位当前播放行索引（无匹配/前奏返回 -1）。
 *  统一供 NowPlaying / MiniPlayer / DesktopLyrics / Menubar / Taskbar 复用，避免各端各自重写二分。 */
export function findActiveLyricIndex(lines: readonly LyricLine[], lyricPosMs: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((lines[mid].timeMs ?? Infinity) <= lyricPosMs) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return idx;
}

/** 顶栏 / 任务栏统一文本：同步歌词=当前行（行间/前奏为空）；未同步=♪ 标题；无曲目=空。
 *  抽取至共享歌词工具，消除 taskbar -> menubar 的跨功能模块依赖。 */
export function resolveCurrentLyricText(s: {
  lyrics: LyricsPayload | null;
  pos: number;
  current: CurrentTrack | null;
  lyricOffsetMs?: number;
}): string {
  const cur = s.current;
  if (!cur) return "";
  const lines = s.lyrics?.lines ?? [];
  if (s.lyrics?.synced && lines.length > 0) {
    const pos = Math.max(0, s.pos + (s.lyricOffsetMs ?? 0));
    const idx = findActiveLyricIndex(lines, pos);
    if (idx < 0) return "";
    return lines[idx].text.trim();
  }
  const title = cur.title?.trim() ?? "";
  return title ? `♪ ${title}` : "";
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
  const end = Math.max(start + 400, lineEnd, line.words?.[line.words.length - 1]?.endMs ?? 0);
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
  if (prevFill === clamped ||
      (prevFill !== undefined && Math.abs(clamped - prevFill) < 0.0015 && clamped > 0 && clamped < 1)) {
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
  const ov = lyricOverlaySpanCache.get(el);
  lyricOverlaySpanCache.delete(el);
  if (ov) {
    lyricOverlayOwner.delete(ov);
    ov.style.clipPath = "";
    lyricLayoutCache.delete(ov);
    if (lyricResizeObserver && lyricObserved.has(ov)) {
      lyricResizeObserver.unobserve(ov);
      lyricObserved.delete(ov);
    }
  }
}

