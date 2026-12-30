import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";

export const EQ_FREQS = ["31", "62", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];

export const PRESETS: { key: string; zh: string; en: string; gains: number[] }[] = [
  { key: "flat", zh: "平直", en: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { key: "pop", zh: "流行", en: "Pop", gains: [-1, 1, 3, 4, 3, 0, -1, -1, -1, -2] },
  { key: "rock", zh: "摇滚", en: "Rock", gains: [4, 3, 2, 0, -1, 0, 2, 4, 4, 3] },
  { key: "classical", zh: "古典", en: "Classical", gains: [3, 2, 0, 0, 0, 0, -2, -2, 0, 3] },
  { key: "jazz", zh: "爵士", en: "Jazz", gains: [2, 1, 0, 2, -1, -1, 0, 1, 2, 3] },
  { key: "electronic", zh: "电子", en: "Electronic", gains: [4, 3, 1, 0, -2, 1, 1, 2, 3, 4] },
  { key: "vocal", zh: "人声", en: "Vocal", gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1] },
];

export const CACHE_LIMITS: { bytes: number; label?: string }[] = [
  { bytes: 512 * 1024 * 1024, label: "512 MB" },
  { bytes: 1024 * 1024 * 1024, label: "1 GB" },
  { bytes: 2 * 1024 * 1024 * 1024, label: "2 GB" },
  { bytes: 5 * 1024 * 1024 * 1024, label: "5 GB" },
  { bytes: 0 },
];

/** 缓存占用展示（GB 感知） */
export function fmtCache(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const gb = bytes / 1024 / 1024 / 1024;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

/** 垂直滑块（均衡器用：普通圆滑轨 / 拟物调音台金属推子） */
export function VSlider({
  label,
  value,
  min,
  max,
  isSkeuo,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  isSkeuo?: boolean;
  onChange: (v: number) => void;
}) {
  const H = 120;
  const zero = (1 - (0 - min) / (max - min)) * H;
  const y = (1 - (value - min) / (max - min)) * H;

  const updateFromClientY = (el: HTMLDivElement, clientY: number) => {
    const rect = el.getBoundingClientRect();
    const ratio = rect.height > 0 ? Math.min(1, Math.max(0, 1 - (clientY - rect.top) / rect.height)) : 0;
    const next = Math.round(min + ratio * (max - min));
    if (next !== value) onChange(next);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientY(e.currentTarget, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    updateFromClientY(e.currentTarget, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const sliderProps = {
    role: "slider",
    tabIndex: 0,
    "aria-label": label,
    "aria-orientation": "vertical" as const,
    "aria-valuemin": min,
    "aria-valuemax": max,
    "aria-valuenow": value,
    "aria-valuetext": `${value} dB`,
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      let next = value;
      switch (e.key) {
        case "ArrowUp":
        case "ArrowRight":
          next += 1;
          break;
        case "ArrowDown":
        case "ArrowLeft":
          next -= 1;
          break;
        case "Home":
          next = min;
          break;
        case "End":
          next = max;
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
      onChange(Math.max(min, Math.min(max, next)));
    },
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: handlePointerUp,
    onPointerCancel: handlePointerUp,
  };

  if (isSkeuo) {
    return (
      <div
        className="relative w-6 rounded-full cursor-pointer touch-none flex justify-center"
        style={{
          height: H,
          background: "var(--sk-groove-bg)",
          border: "1px solid var(--sk-groove-border)",
          boxShadow: "var(--sk-groove-shadow)",
        }}
        {...sliderProps}
      >
        {/* 零点刻度参考线 */}
        <div className="absolute w-4 h-px bg-white/20 pointer-events-none" style={{ top: zero }} />
        {/* 增益/衰减发光柱 */}
        <div
          className="absolute w-2 rounded-full"
          style={{
            top: Math.min(zero, y),
            height: Math.max(2, Math.abs(zero - y)),
            background:
              value >= 0
                ? "linear-gradient(180deg, var(--accent-strong), var(--accent))"
                : "linear-gradient(180deg, #d97706, #b45309)",
            boxShadow: "0 0 6px var(--accent-soft)",
          }}
        />
        {/* 拟物车削金属调音台推子钮 */}
        <div
          className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-3 rounded-[3px] flex items-center justify-center transition-transform"
          style={{
            top: y,
            background: "var(--sk-knob-metal)",
            border: "1px solid var(--sk-edge)",
            boxShadow: "var(--sk-knob-shadow)",
          }}
        >
          <span className="w-3.5 h-[1.5px] bg-red-600 shadow-[0_0_2px_red]" />
        </div>
      </div>
    );
  }

  return (
    <div
      className="relative w-7 rounded-full bg-[var(--shade)] cursor-pointer touch-none"
      style={{ height: H }}
      {...sliderProps}
    >
      <div
        className="absolute left-0 right-0 rounded-full"
        style={{
          top: Math.min(zero, y),
          height: Math.max(2, Math.abs(zero - y)),
          background:
            value >= 0
              ? "linear-gradient(180deg, var(--accent-strong), var(--accent))"
              : "linear-gradient(180deg, #d97706, #b45309)",
        }}
      />
      <div
        className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-2.5 rounded-full bg-white shadow"
        style={{ top: y }}
      />
    </div>
  );
}

/** 三色取色器组 */
export function LyricColorPickers({
  values,
  defaults,
  onChange,
}: {
  values: { sung: string; unsung: string; next: string };
  defaults?: { sung: string; unsung: string; next: string };
  onChange: (key: "sung" | "unsung" | "next", v: string) => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      {(
        [
          { key: "sung", label: tr("已唱", "Sung") },
          { key: "unsung", label: tr("未唱", "Unsung") },
          { key: "next", label: tr("下一句", "Next") },
        ] as const
      ).map((c) => {
        const raw = values[c.key] || defaults?.[c.key] || "#ffffff";
        const m = raw.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        const hex = m
          ? `#${[m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, "0")).join("")}`
          : /^#[0-9a-fA-F]{6}$/.test(raw)
            ? raw
            : "#ffffff";
        return (
          <label
            key={c.key}
            className="flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            title={tr(`${c.label}颜色（点击选择）`, `${c.label} color (click to pick)`)}
          >
            <span
              className="w-5 h-5 rounded-full inline-block shrink-0"
              style={{
                background: hex,
                boxShadow: "0 0 0 1px var(--line), inset 0 0 0 1px rgba(0,0,0,0.06)",
              }}
            />
            <span className="text-[12.5px] text-[var(--ink-2)]">{c.label}</span>
            <input
              type="color"
              value={hex}
              onChange={(e) => onChange(c.key, e.target.value)}
              className="w-0 h-0 opacity-0"
            />
          </label>
        );
      })}
    </div>
  );
}
