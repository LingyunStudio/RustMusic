import { createElement, useCallback, useLayoutEffect, useRef, useState, type ReactElement } from "react";

/**
 * 固定行高列表的窗口化（只渲染可视区 ± overscan 行）。
 *
 * 大曲库下整表全量渲染会让 DOM / 布局对象 / 封面解码缓存随曲库线性增长
 * （渲染进程内存的主要来源），这里把渲染量压成常数。行高必须恒定：
 * - TrackList 行 h-[64px]、PlaylistDetail/NeteaseView 行 h-[60px]、QueuePanel 行 h-12(48px)
 * - 上下内边距（pt-2.5 等）造成的整体偏移 ≤ 一行，由 overscan 吸收
 *
 * 用法：containerRef + onScroll 挂到现有的 overflow-y-auto 容器上，
 * 渲染 spacer(start*rowHeight) + slice(start,end) + spacer((count-end)*rowHeight)。
 */
export function useVirtualWindow(count: number, rowHeight: number, overscan = 8) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [range, setRange] = useState({ start: 0, end: 0, introRows: 0 });
  const rangeRef = useRef(range);
  const countRef = useRef(count);
  countRef.current = count;
  const rafRef = useRef(0);

  const measure = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const total = countRef.current;
    if (total === 0) {
      // 清空列表必须归零：保留旧 range 会留下 start×rowHeight 的空白
      // spacer，把空态提示顶出可视区（count=0 后不再有滚动事件可自愈）
      if (rangeRef.current.start !== 0 || rangeRef.current.end !== 0) {
        rangeRef.current = { start: 0, end: 0, introRows: 0 };
        setRange(rangeRef.current);
      }
      return;
    }
    // 成组移动窗口，避免每跨一行都重建所有可见行的事件和元素。
    // 分组只向外取整，快滚时仍保留完整预渲染区。
    const step = Math.max(1, Math.floor(overscan / 2));
    const first = Math.floor(Math.max(0, el.scrollTop) / rowHeight / step) * step;
    const start = Math.max(0, first - overscan);
    const visibleRows = Math.ceil(el.clientHeight / rowHeight);
    const end = Math.min(total, first + visibleRows + step + overscan);
    const cur = rangeRef.current;
    if (cur.start !== start || cur.end !== end) {
      // 预渲染的屏外行无需入场动画。复用本次测量，不额外读布局。
      const next = { start, end, introRows: Math.min(visibleRows, 24) };
      rangeRef.current = next;
      setRange(next);
    }
  }, [rowHeight, overscan]);

  // 滚动重算 rAF 节流：一帧至多一次 setState
  const onScroll = useCallback(() => {
    // 回滚时重新挂载的头几行不再重复播放入场动画。
    const el = containerRef.current;
    if (el && !el.classList.contains("virtual-scrolled")) el.classList.add("virtual-scrolled");
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      measure();
    });
  }, [measure]);

  // 定位到第 i 行（垂直居中）：打开播放队列/歌单/歌曲列表时跳到当前播放曲。
  // 数学定位对窗口化与全量渲染都成立（行高恒定约定见文件头）；
  // 容器内边距造成的偏差 ≤ 一个 padding，居中视觉下可忽略
  const scrollToIndex = useCallback(
    (i: number) => {
      const el = containerRef.current;
      if (!el || i < 0) return;
      el.scrollTop = Math.max(
        0,
        i * rowHeight - el.clientHeight / 2 + rowHeight / 2
      );
      measure();
    },
    [rowHeight, measure]
  );

  // 追踪当前挂载的实际容器元素：条件渲染的列表（初始 count=0 未挂载，
  // 异步数据到达后才挂载 DOM）必须在元素从 null → HTMLDivElement 时立刻挂上 ResizeObserver
  useLayoutEffect(() => {
    measure();
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [count, measure]);

  return {
    containerRef, rowHeight, onScroll, scrollToIndex, introRows: range.introRows,
    start: Math.min(range.start, count),
    end: Math.min(range.end, count),
  };
}

/** 用同一层级的 key 保留跨屏拖动的原行，其余不可见行仍用等高占位。 */
export function virtualRows<T>(
  rows: readonly T[],
  win: Pick<ReturnType<typeof useVirtualWindow>, "start" | "end" | "rowHeight">,
  pinned: number,
  render: (row: T, index: number) => ReactElement,
) {
  const { start, end, rowHeight } = win;
  const children: ReactElement[] = [];
  const gap = (key: string, count: number) => children.push(createElement("div", {
    key, "aria-hidden": true, "data-drag-skip": "", style: { height: count * rowHeight },
  }));
  const before = pinned >= 0 && pinned < start;
  const after = pinned >= end && pinned < rows.length;
  gap("gap-top", before ? pinned : start);
  if (before) {
    children.push(render(rows[pinned], pinned));
    gap("gap-before", start - pinned - 1);
  }
  for (let i = start; i < end; i++) children.push(render(rows[i], i));
  if (after) {
    gap("gap-after", pinned - end);
    children.push(render(rows[pinned], pinned));
  }
  gap("gap-bottom", rows.length - (after ? pinned + 1 : end));
  return children;
}
