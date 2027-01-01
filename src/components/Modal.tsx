import { useEffect, useRef, useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useStore } from "../store";
import { SheepSealStamp } from "./sheep/SheepArt";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  width?: number;
  fixedPalette?: boolean;
  children: ReactNode;
}

export default function Modal({ open, onClose, title, width = 400, fixedPalette = false, children }: ModalProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const isSheep = uiTheme === "sheep";

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    if (!dialog.current?.contains(previous)) dialog.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" && !e.defaultPrevented && dialog.current) {
        const layers = document.querySelectorAll("[data-modal-layer]");
        if (layers[layers.length - 1] !== backdrop.current) return;
        const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(
          "button, a[href], input, select, textarea, [tabindex]"
        )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length > 0);
        const first = items[0], last = items[items.length - 1];
        if (!first || document.activeElement === (e.shiftKey ? first : last)
            || document.activeElement === dialog.current || !dialog.current.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
      }
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) {
        const layers = document.querySelectorAll("[data-modal-layer]");
        if (layers[layers.length - 1] !== backdrop.current) return;
        e.stopImmediatePropagation();
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const backdropClass = isLiquid
    ? "fixed inset-0 z-[80] flex items-center justify-center bg-black/52 anim-fade"
    : isSkeuo
      ? "fixed inset-0 z-[80] flex items-center justify-center bg-black/60 anim-fade"
      : "fixed inset-0 z-[80] flex items-center justify-center bg-black/45 anim-fade";

  const cardClass = isLiquid
    ? "liquid-card shadow-2xl anim-np overflow-hidden"
    : isSkeuo
      ? "glass-strong rounded-2xl anim-np overflow-hidden relative border border-[var(--sk-edge)]"
      : isSheep
        ? "glass-strong rounded-[20px] shadow-2xl anim-np overflow-hidden relative"
        : "glass-strong rounded-2xl shadow-2xl anim-np overflow-hidden";

  const cardStyle = isSkeuo
    ? { width, boxShadow: "var(--cover-shadow-lg)" }
    : { width };

  const headerClass = isLiquid
    ? "flex items-center justify-between px-6 pt-5 pb-3 border-b border-[var(--line)]"
    : isSkeuo
      ? "flex items-center justify-between px-5 pt-3.5 pb-3 border-b border-[var(--sk-divider)] shadow-[0_1px_0_var(--sk-divider-hi)]"
      : isSheep
        ? "flex items-center justify-between px-5 pt-4 pb-3 border-b border-[var(--line)]"
        : "flex items-center justify-between px-5 pt-4 pb-3";

  const titleClass = isLiquid
    ? "font-bold text-[15px] text-[var(--ink)] tracking-wide"
    : isSkeuo
      ? "font-bold text-[14.5px] text-[var(--ink)] tracking-wide"
      : "font-semibold text-[15px]";

  const closeBtnClass = isLiquid
    ? "btn-ghost w-8 h-8 rounded-full"
    : isSkeuo
      ? "btn-ghost !w-7 !h-7"
      : "btn-ghost w-7 h-7";

  const contentClass = isLiquid
    ? "px-6 py-5"
    : isSkeuo || isSheep
      ? "p-5"
      : "px-5 pb-5";

  return createPortal(
    <div ref={backdrop} data-modal-layer className={backdropClass} onMouseDown={onClose}>
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        data-surface={fixedPalette ? undefined : "content"}
        className={fixedPalette ? cardClass + " skin-picker-fixed" : cardClass}
        style={cardStyle}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {title && (
          <div className={headerClass}>
            <span className={`flex items-center gap-2 ${titleClass}`}>
              {isSheep && <SheepSealStamp char="未" size="xs" />}
              <span id={titleId} className={isSheep ? "sheep-serif tracking-wider" : ""}>{title}</span>
            </span>
            <button aria-label={document.documentElement.lang.startsWith("en") ? "Close" : "关闭"} className={closeBtnClass} onClick={onClose}>
              <X size={isSkeuo ? 14 : 15} />
            </button>
          </div>
        )}
        <div className={contentClass}>{children}</div>
      </div>
    </div>,
    document.body
  );
}
