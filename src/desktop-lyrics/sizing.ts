/** 用窗口面积的平方根作为线性缩放系数，等比拖动时字号跟着等比变化。
 * 宽高单独变化也平滑生效。边界受工具栏、两行行高和长句可用宽度限制。 */
export function lyricSizing(width: number, height: number, lineUnits: number) {
  const compact = height < 84;
  const smallControls = height < 104 || width < 300;
  const preferred = Math.sqrt((width * height) / (800 * 112));
  // 短窗口的工具栏占 32px，普通窗口占 39px。跨过断点前逐渐预留高度，
  // 避免刚恢复副行或展开按钮时主行反而变小。
  const reserve = 42 + Math.min(7, Math.max(0, (height - 84) * 0.35));
  const linesHeight = 34 * 1.25 + 15 * 1.2;
  const heightLimit = compact ? height / 122 : (height - reserve) / linesHeight;
  const widthLimit = (width - 48) / (Math.max(1, lineUnits) * 0.55 * 34);
  const scale = Math.max(10 / 34, Math.min(preferred, heightLimit, widthLimit));
  return {
    compact,
    smallControls,
    mainFont: 34 * scale,
    nextFont: 15 * scale,
    headerFont: 26 * scale,
  };
}
