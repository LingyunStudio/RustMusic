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
