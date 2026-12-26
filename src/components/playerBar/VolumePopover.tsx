import { useEffect, useRef, useState } from "react";
import { Volume1, Volume2, VolumeX } from "lucide-react";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";

/** 竖向音量弹出条 */
export function VolumePopover({
  volume,
  onSet,
  muted,
  onToggleMute,
  onClose,
  uiTheme,
  anchorRef,
  onDraggingChange,
}: {
  volume: number;
  onSet: (v: number) => void;
  muted: boolean;
  onToggleMute: () => void;
  onClose: () => void;
  uiTheme: string;
  anchorRef: React.RefObject<HTMLDivElement | null>;
  onDraggingChange: (dragging: boolean) => void;
}) {
  const { tr } = useI18n();
  const H = 140;
  const y = (1 - volume) * H;
  const isSkeuo = uiTheme === "skeuo";
  const isLiquid = uiTheme === "liquid";

  const onPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = 1 - (e.clientY - rect.top) / rect.height;
    onSet(Math.min(1, Math.max(0, ratio)));
  };

  // 点击弹层与触发按钮外部或按 Esc 自动关闭（不拦截目标点击，切其它按钮一键直达）
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      if (document.querySelector("[data-modal-layer]")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [anchorRef, onClose]);

  return (
    <div
      data-popup-menu
      data-skin-popup="player"
      className={`absolute ${
        isLiquid ? "bottom-[46px]" : "bottom-[44px]"
      } right-0 z-[61] ${
        isLiquid || isSkeuo ? "w-14 p-2.5 gap-2" : "w-13 p-2 gap-1.5"
      } rounded-2xl flex flex-col items-center glass-strong anim-menu`}
      style={isLiquid ? undefined : { boxShadow: "var(--bar-shadow)" }}
    >
        {isSkeuo ? (
          <button
            className="btn-ghost !w-auto !min-w-[32px] !h-6 !px-1.5 !text-[10px] !font-bold whitespace-nowrap"
            onClick={onToggleMute}
            title={muted ? tr("取消静音", "Unmute") : tr("静音", "Mute")}
          >
            {muted ? tr("有声", "Unmute") : tr("静音", "Mute")}
          </button>
        ) : isLiquid ? (
          <button
            className="liquid-pill !py-0.5 !px-2 text-[10px] font-semibold text-[var(--ink)] whitespace-nowrap"
            onClick={onToggleMute}
            title={muted ? tr("取消静音", "Unmute") : tr("静音", "Mute")}
          >
            {muted ? tr("有声", "Unmute") : tr("静音", "Mute")}
          </button>
        ) : (
          <button
            className="min-w-[28px] h-6 px-1.5 rounded-lg flex items-center justify-center text-[10px] font-semibold text-[var(--ink-2)] hover:bg-[var(--shade-strong)] hover:text-[var(--ink)] transition-colors whitespace-nowrap"
            onClick={onToggleMute}
            title={muted ? tr("取消静音", "Unmute") : tr("静音", "Mute")}
          >
            {muted ? tr("有声", "Unmute") : tr("静音", "Mute")}
          </button>
        )}

        <div
          className={`relative ${
            isSkeuo
              ? "w-3"
              : isLiquid
              ? "w-2 border border-[var(--line)] shadow-inner"
              : "w-1.5"
          } rounded-full cursor-pointer touch-none ${
            !isSkeuo ? "bg-[var(--shade-strong)]" : ""
          }`}
          style={
            isSkeuo
              ? {
                  height: H,
                  background: "var(--sk-groove-bg)",
                  border: "1px solid var(--sk-groove-border)",
                  boxShadow: "var(--sk-groove-shadow)",
                }
              : { height: H }
          }
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            onDraggingChange(true);
            e.currentTarget.setPointerCapture(e.pointerId);
            onPointer(e);
          }}
          onPointerMove={(e) => {
            if (e.buttons !== 1) return;
            onPointer(e);
          }}
          onPointerUp={(e) => {
            onDraggingChange(false);
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
          onPointerCancel={(e) => {
            onDraggingChange(false);
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
        >
          <div
            className={`absolute ${
              isSkeuo ? "left-0.5 right-0.5 bottom-0.5" : "left-0 right-0 bottom-0"
            } rounded-full`}
            style={{
              height: Math.max(isLiquid ? 3 : 2, H - y),
              background: "linear-gradient(180deg, var(--accent-strong), var(--accent))",
              boxShadow: isLiquid
                ? "0 0 8px var(--accent-soft)"
                : isSkeuo
                ? "0 0 6px var(--accent-soft)"
                : undefined,
            }}
          />
          {isSkeuo ? (
            <div
              className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 w-4 h-3 rounded-[3px] flex items-center justify-center transition-transform"
              style={{
                top: y,
                background: "var(--sk-knob-metal)",
                border: "1px solid var(--sk-edge)",
                boxShadow: "var(--sk-knob-shadow)",
              }}
            >
              <span className="w-2.5 h-[1px] bg-red-600 shadow-[0_0_2px_red]" />
            </div>
          ) : (
            <div
              className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 ${
                isLiquid
                  ? "w-4 h-4 shadow-[0_2px_8px_rgba(0,0,0,0.4),0_0_10px_var(--accent-soft)] border border-white/80"
                  : "w-3.5 h-3.5 shadow"
              } rounded-full bg-white`}
              style={{ top: y }}
            />
          )}
        </div>
      </div>
  );
}

