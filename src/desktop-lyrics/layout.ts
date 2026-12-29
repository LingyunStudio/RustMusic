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
  const fit = (units: number, size: number) =>
    Math.floor(Math.max(11, Math.min(size, (width - 44) / Math.max(1, units * 0.57))));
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
