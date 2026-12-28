/** CSS pixels. Keep the primary line in place when hover controls appear. */
export function lyricLayout(width: number, height: number) {
  const showSecond = height >= 94;
  const available = Math.max(24, height - 48);
  const base = Math.min(60, Math.max(19, width / 23), available / (showSecond ? 2.05 : 1.3));
  const fit = (units: number, size: number) =>
    Math.floor(Math.max(11, Math.min(size, (width - 32) / Math.max(1, units * 0.56))));
  return {
    showSecond,
    title: Math.round(base * 0.82),
    primary: (units: number) => fit(units, base),
    secondary: (units: number) => fit(units, Math.max(12, base * 0.58)),
  };
}
