import { forwardRef, useEffect, useRef, type ComponentPropsWithoutRef } from "react";

/** Portal 菜单独立处理外部指针和 Escape，避免快捷键透传到播放页。 */
export const MenuSurface = forwardRef<
  HTMLDivElement,
  ComponentPropsWithoutRef<"div"> & { onDismiss: () => void; region?: "content" | "menu" }
>(function MenuSurface({ onDismiss, region = "content", ...props }, forwardedRef) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (innerRef.current && !event.composedPath().includes(innerRef.current)) onDismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onDismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [onDismiss]);
  return (
    <div
      {...props}
      ref={(node) => {
        innerRef.current = node;
        if (typeof forwardedRef === "function") forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      }}
      data-popup-menu
      data-list-menu
      data-skin-popup={region}
    />
  );
});
