/** CSS pixels. Keep the primary line in place when hover controls appear. */
export function lyricLayout(width: number, height: number, subScale = 0.58) {
  const ratio = Math.min(1, Math.max(0.5, Number.isFinite(subScale) ? subScale : 0.58));
  const showSecond = height >= 94;
  const chrome = height <= 106 ? 36 : 50;
  const available = height - chrome - 2;
  const twoLineFactor = 1.25 + ratio * 1.224;
  const base = Math.min(
    64,
    Math.max(19, width / 21),
    (available - 2) / (showSecond ? twoLineFactor : 1.25)
  );
  // 略长的句子仅温和微缩（不低于 78% 字号），保持清晰可读；真正超出展示区域的超长句交由横向平滑滚动展示
  const fit = (units: number, size: number) => {
    const minReadable = Math.min(size, Math.max(14, size * 0.78));
    return Math.floor(
      Math.max(minReadable, Math.min(size, (width - 44) / Math.max(1, units * 0.57)))
    );
  };
  return {
    showSecond,
    chrome,
    base,
    subScale: ratio,
    title: Math.round(base * 0.82),
    primary: (units: number) => fit(units, base),
    secondary: (units: number) => fit(units, Math.max(12, base * ratio)),
  };
}
