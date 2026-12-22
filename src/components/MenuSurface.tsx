import { useEffect, useRef, type ComponentPropsWithoutRef } from "react";

/** Portal 菜单独立处理外部指针和 Escape，避免快捷键透传到播放页。 */
export function MenuSurface({ onDismiss, ...props }: ComponentPropsWithoutRef<"div"> & {
  onDismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (ref.current && !event.composedPath().includes(ref.current)) onDismiss();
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
  return <div {...props} ref={ref} data-popup-menu />;
}
