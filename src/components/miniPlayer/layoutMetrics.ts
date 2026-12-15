//! 迷你窗口动态排版尺寸与字体缩放持久化。

const MINI_LYRIC_SCALE_KEY = "rustmusic.miniLyricFontScale";

export function loadMiniLyricScale(): number {
  try {
    const v = Number(localStorage.getItem(MINI_LYRIC_SCALE_KEY));
    return Number.isFinite(v) && v >= 0.8 && v <= 1.35 ? v : 1;
  } catch {
    return 1;
  }
}

export function saveMiniLyricScale(scale: number): void {
  try {
    localStorage.setItem(MINI_LYRIC_SCALE_KEY, String(scale));
  } catch {}
}

/** 迷你窗口动态排版尺寸表（随窗口宽高实时计算，顶栏与多行歌词舞台解耦缩放） */
export interface MiniLayoutMetrics {
  width: number;
  height: number;
  scale: number;
  isUltraCompact: boolean;
  padX: number;
  padTop: number;
  padBottom: number;
  headerGap: number;
  coverSize: number;
  coverRadius: number;
  coverIconSize: number;
  coverPlaceholderIcon: number;
  titleFont: number;
  artistFont: number;
  metaGap: number;
  qualityFont: number;
  qualityPadX: number;
  qualityPadY: number;
  winBtnSize: number;
  winIconSize: number;
  winCloseIconSize: number;
  winGap: number;
  ctrlBtnSize: number;
  ctrlIconSize: number;
  playBtnSize: number;
  playIconSize: number;
  ctrlGap: number;
  rightStackHeight: number;
  progressHeight: number;
  progressHoverHeight: number;
  thumbSize: number;
  lyric: {
    multiLine: boolean;
    availableHeight: number;
    barHeight: number;
    marginX: number;
    marginBottom: number;
    padX: number;
    padY: number;
    radius: number;
    fontSize: number;
    activeFontSize: number;
    subFontSize: number;
    transFontSize: number;
    linePadY: number;
    linePadX: number;
    timeFontSize: number;
    iconSize: number;
    gap: number;
    marqueeGap: number;
  };
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function computeMiniLayout(
  width: number,
  height: number,
  userLyricScale: number
): MiniLayoutMetrics {
  const safeW = Math.max(240, width || 360);
  const safeH = Math.max(64, height || 118);
  const isUltraCompact = safeH < 94;

  const rawScale = isUltraCompact
    ? clamp(Math.min(safeW / 360, safeH / 84), 0.78, 1.25)
    : clamp(Math.min(safeW / 360, safeH / 118), 0.84, 1.68);

  // 拉高成歌词卡片窗时，顶栏在 1.12x 以上温和收敛，避免大窗顶栏臃肿挤压歌词舞台，且保持全程连续无跳变
  const heightExcess = isUltraCompact ? 0 : clamp((safeH - 150) / 140, 0, 1);
  const scale =
    rawScale <= 1.12
      ? rawScale
      : 1.12 + (rawScale - 1.12) * (1 - 0.56 * heightExcess);

  // 横向单独拉宽时在垂直安全裕度内温和提升字号与留白，让宽扁小窗也更有阅读舒展感
  const extraWidthRatio = clamp(safeW / 360 - scale, 0, 0.85);
  const fontBoost = isUltraCompact ? 0 : extraWidthRatio * 1.6;

  const padX = Math.round(clamp(12 * scale + extraWidthRatio * 5, 9, 24));
  const padTop = isUltraCompact
    ? Math.round(clamp(6 * scale, 4, 11))
    : Math.round(clamp(9 * scale, 6, 16));
  const padBottom = isUltraCompact
    ? Math.round(clamp(6 * scale, 4, 11))
    : Math.round(clamp((5.5 + heightExcess * 2.5) * scale, 4, 13));
  const headerGap = Math.round(clamp(11 * scale + extraWidthRatio * 3.5, 8, 22));

  const coverSize = Math.round(clamp(48 * scale, 36, 76));
  const coverRadius = Math.round(clamp(8 * scale, 6, 13));
  const coverIconSize = Math.round(clamp(17 * scale, 14, 28));
  const coverPlaceholderIcon = Math.round(clamp(20 * scale, 16, 32));

  const titleFont = Number(clamp(13 * scale + fontBoost, 11.5, 21).toFixed(1));
  const artistFont = Number(clamp(11.2 * scale + fontBoost * 0.65, 10, 17).toFixed(1));
  const metaGap = Math.round(clamp(6 * scale, 4, 10));
  const qualityFont = Number(clamp(8.5 * scale + fontBoost * 0.25, 8, 12.5).toFixed(1));
  const qualityPadX = Math.round(clamp(4.5 * scale, 3, 8));
  const qualityPadY = Math.round(clamp(1.4 * scale, 1, 3));

  const winBtnSize = Math.round(clamp(20 * scale, 17, 30));
  const winIconSize = Math.round(clamp(11.5 * scale, 10, 17));
  const winCloseIconSize = Math.round(clamp(12.5 * scale, 11, 18));
  const winGap = Math.round(clamp(2 * scale, 1, 5));

  const ctrlBtnSize = Math.round(clamp(24 * scale, 20, 36));
  const ctrlIconSize = Math.round(clamp(13 * scale, 11, 20));
  const playBtnSize = Math.round(clamp(26 * scale, 22, 40));
  const playIconSize = Math.round(clamp(12 * scale, 10, 18));
  const ctrlGap = Math.round(clamp(4 * scale, 2, 8));

  const rightStackHeight = Math.max(
    coverSize,
    winBtnSize + playBtnSize + Math.round(4 * scale)
  );

  const progressHeight = Math.round(clamp(3 * scale, 3, 5));
  const progressHoverHeight = progressHeight + 2;
  const thumbSize = Math.round(clamp(8 * scale, 8, 13));

  const lyricBarHeight = Math.round(
    clamp(27 * scale + (extraWidthRatio > 0.15 ? 2 : 0), 24, 46)
  );
  // 歌词卡片与顶栏左右严格对齐，保证视觉边界整洁统一
  const lyricMarginX = padX;
  const lyricMarginBottom = Math.round(clamp((6 + heightExcess * 2.5) * scale, 5, 14));

  const estimatedHeaderHeight = padTop + rightStackHeight + padBottom;
  const lyricAvailableHeight = Math.max(
    0,
    safeH - estimatedHeaderHeight - progressHeight - lyricMarginBottom
  );
  // 垂直拉高且剩余空间足够展示多行歌词时，自动升级为多行滚动歌词舞台
  const multiLine =
    !isUltraCompact && lyricAvailableHeight >= Math.max(76, lyricBarHeight * 2.2);

  // 多行歌词舞台按自身可用宽高独立计算字号，彻底摆脱窄顶栏 scale 的束缚
  const stageW = Math.max(220, safeW - lyricMarginX * 2);
  const stageH = lyricAvailableHeight;
  const wFactor = clamp(stageW / 320, 0.82, 2.6);
  const hFactor = clamp(stageH / 190, 0.72, 2.8);
  const rawStage = Math.pow(wFactor, 0.58) * Math.pow(hFactor, 0.42);
  const stageScale = clamp(
    rawStage <= 1.25 ? rawStage : 1.25 + (rawStage - 1.25) * 0.55,
    0.8,
    Math.min(wFactor * 1.25, hFactor * 1.35, 1.85)
  );
  const effectiveStageScale = stageScale * clamp(userLyricScale || 1, 0.8, 1.35);

  const lyricPadX = multiLine
    ? Math.round(clamp(12 * scale, 10, 20))
    : Math.round(clamp(10 * scale, 7, 18));
  const lyricPadY = multiLine
    ? Math.round(clamp(8 * scale, 6, 14))
    : Math.round(clamp(6 * scale, 5, 12));
  const lyricRadius = multiLine
    ? Math.round(clamp(10 * scale, 8, 16))
    : Math.round(clamp(7 * scale, 5, 12));

  const lyricFont = Number(clamp(12 * scale + fontBoost * 0.7, 11, 20).toFixed(1));
  const lyricActiveFont = Number(clamp(18.2 * effectiveStageScale, 15, 34).toFixed(1));
  const lyricSubFont = Number(clamp(13.0 * effectiveStageScale, 11.5, 22).toFixed(1));
  const lyricTransFont = Number(clamp(11.8 * effectiveStageScale, 10.5, 19).toFixed(1));
  const lyricLinePadY = Math.round(clamp(7.5 * stageScale, 5, 15));
  const lyricLinePadX = Math.round(clamp(10 * stageScale, 6, 24));
  const lyricTimeFont = Number(clamp(10.5 * scale + fontBoost * 0.3, 9.5, 14).toFixed(1));
  const lyricIconSize = Math.round(clamp(12 * scale, 10, 17));
  const lyricGap = Math.round(clamp(6 * scale, 4, 10));
  const marqueeGap = Math.round(clamp(48 * scale, 36, 96));

  return {
    width: safeW,
    height: safeH,
    scale,
    isUltraCompact,
    padX,
    padTop,
    padBottom,
    headerGap,
    coverSize,
    coverRadius,
    coverIconSize,
    coverPlaceholderIcon,
    titleFont,
    artistFont,
    metaGap,
    qualityFont,
    qualityPadX,
    qualityPadY,
    winBtnSize,
    winIconSize,
    winCloseIconSize,
    winGap,
    ctrlBtnSize,
    ctrlIconSize,
    playBtnSize,
    playIconSize,
    ctrlGap,
    rightStackHeight,
    progressHeight,
    progressHoverHeight,
    thumbSize,
    lyric: {
      multiLine,
      availableHeight: lyricAvailableHeight,
      barHeight: lyricBarHeight,
      marginX: lyricMarginX,
      marginBottom: lyricMarginBottom,
      padX: lyricPadX,
      padY: lyricPadY,
      radius: lyricRadius,
      fontSize: lyricFont,
      activeFontSize: lyricActiveFont,
      subFontSize: lyricSubFont,
      transFontSize: lyricTransFont,
      linePadY: lyricLinePadY,
      linePadX: lyricLinePadX,
      timeFontSize: lyricTimeFont,
      iconSize: lyricIconSize,
      gap: lyricGap,
      marqueeGap,
    },
  };
}
