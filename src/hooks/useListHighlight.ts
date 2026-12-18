import { useCallback, useLayoutEffect, useRef, type MouseEvent } from "react";

/** 菜单高亮只影响两行。鼠标移动不重渲染列表，回车同步读取最后指向的项。 */
export function useListHighlight(open: boolean, items: readonly unknown[], fallback = 0) {
  const listRef = useRef<HTMLDivElement>(null);
  const indexRef = useRef(fallback);

  const highlight = useCallback((index: number, scroll = false) => {
    indexRef.current = index;
    const list = listRef.current;
    if (!list) return;
    const prev = list.querySelector("[data-highlighted]");
    const next = index < 0 ? null : list.querySelector(`[data-option-index="${index}"]`);
    if (prev !== next) {
      prev?.removeAttribute("data-highlighted");
      next?.setAttribute("data-highlighted", "");
      if (prev?.role === "option") prev.setAttribute("aria-selected", "false");
      if (next?.role === "option") next.setAttribute("aria-selected", "true");
    }
    if (scroll) next?.scrollIntoView({ block: "nearest" });
  }, []);

  // 异步搜索结果替换后，原位置可能换了节点或已超出范围。
  useLayoutEffect(() => {
    if (open) highlight(indexRef.current < items.length ? indexRef.current : fallback);
  }, [open, items, fallback, highlight]);

  // 键盘滚动会让静止的鼠标进入另一行，只有指针真的移动时才交还控制权。
  const onMouseMove = useCallback((e: MouseEvent<HTMLElement>) => {
    if (!e.movementX && !e.movementY) return;
    const index = Number(e.currentTarget.dataset.optionIndex);
    if (index !== indexRef.current) highlight(index);
  }, [highlight]);

  return { listRef, indexRef, highlight, onMouseMove };
}
