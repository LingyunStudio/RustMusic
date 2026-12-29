import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

export function scrollContainerTo(el: HTMLElement, targetTop: number) {
  const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
  const target = Math.max(0, Math.min(targetTop, maxTop));
  const dist = el.scrollTop - target;
  if (Math.abs(dist) < 1) return;
  if (Math.abs(dist) > el.clientHeight * 3.5) {
    // 远距离跨屏先瞬移到目标附近（同时打断 Chromium 滚轮惯性），再平滑滑入目标位
    el.scrollTop = target + Math.sign(dist) * el.clientHeight * 2;
    requestAnimationFrame(() => {
      el.scrollTo({ top: target, behavior: "smooth" });
    });
  } else {
    el.scrollTop = el.scrollTop;
    el.scrollTo({ top: target, behavior: "smooth" });
  }
}

/**
 * 「回到当前歌曲」药丸的可见性与定位动作（配合 useVirtualWindow 使用）。
 *
 * 虚拟窗口列表行高恒定：行 i 是否在可视区用数学判断即可，不依赖行 DOM
 * （滚出可视区的行在窗口化下本来就没挂载）。滚动监听 rAF 节流，
 * 状态值有变化才 setState——滚动高频路径上零多余重渲染。
 */
export function useLocatePill(opts: {
  containerRef: RefObject<HTMLDivElement | null>;
  rowHeight: number;
  /** 当前播放行的下标；-1 = 列表无当前曲，药丸永不显示 */
  currentIndex: number;
}) {
  const { containerRef, rowHeight, currentIndex } = opts;
  const [state, setState] = useState({ show: false, atTop: true, atBottom: false });
  const stateRef = useRef(state);
  const rafRef = useRef(0);

  const update = useCallback(() => {
    const el = containerRef.current;
    if (!el || currentIndex < 0) {
      if (stateRef.current.show) {
        const next = { show: false, atTop: true, atBottom: false };
        stateRef.current = next;
        setState(next);
      }
      return;
    }
    const rowTop = currentIndex * rowHeight;
    const rowBottom = rowTop + rowHeight;
    // 行与可视区是否相交（±半行容差吸收容器内边距的数学偏差）
    const visible =
      rowTop < el.scrollTop + el.clientHeight + rowHeight / 2 &&
      rowBottom > el.scrollTop - rowHeight / 2;
    const nextShow = !visible;
    const nextTop = el.scrollTop <= 8;
    const nextBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
    const cur = stateRef.current;
    if (
      nextShow !== cur.show ||
      (nextShow && (nextTop !== cur.atTop || nextBottom !== cur.atBottom))
    ) {
      const next = { show: nextShow, atTop: nextTop, atBottom: nextBottom };
      stateRef.current = next;
      setState(next);
    }
  }, [containerRef, rowHeight, currentIndex]);

  useEffect(() => {
    let attachedEl: HTMLDivElement | null = null;
    let ro: ResizeObserver | null = null;
    const onScroll = () => {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(update);
    };
    const tryAttach = () => {
      const el = containerRef.current;
      if (el === attachedEl) return;
      if (attachedEl) {
        attachedEl.removeEventListener("scroll", onScroll);
        ro?.disconnect();
        ro = null;
      }
      attachedEl = el;
      if (el) {
        update();
        el.addEventListener("scroll", onScroll, { passive: true });
        ro = new ResizeObserver(onScroll);
        ro.observe(el);
      }
    };
    tryAttach();
    const retry = !attachedEl ? requestAnimationFrame(tryAttach) : 0;
    return () => {
      cancelAnimationFrame(retry);
      if (attachedEl) attachedEl.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      cancelAnimationFrame(rafRef.current);
    };
  }, [containerRef, update, currentIndex]);

  const locate = useCallback(() => {
    const el = containerRef.current;
    if (!el || currentIndex < 0) return;
    scrollContainerTo(el, currentIndex * rowHeight - el.clientHeight / 2 + rowHeight / 2);
  }, [containerRef, rowHeight, currentIndex]);

  const toTop = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    scrollContainerTo(el, 0);
  }, [containerRef]);

  const toBottom = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    scrollContainerTo(el, el.scrollHeight);
  }, [containerRef]);

  return {
    show: state.show,
    atTop: state.atTop,
    atBottom: state.atBottom,
    locate,
    toTop,
    toBottom,
  };
}
