import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

/**
 * 列表行“鼠标左键长按拖动排序”。
 *
 * 交互：
 * - 按下不动 ≥ HOLD_MS 进入拖拽；期间移动超 SLOP_PX 视为普通点击/滚动，取消
 * - 拖拽中被拖行 1:1 跟随指针（滚动时贴住指针），其余行平移让位；
 *   指针靠近滚动容器上下边缘时自动滚动
 * - 松手：被拖行动画滑入目标槽位，动画结束的同一帧清样式并回调
 *   onSubmit(from, to)——要求回调触发的重渲染同步发生（store 乐观更新），
 *   新顺序的自然位置与拖拽视觉一致，无跳变
 * - ESC / 窗口失焦取消（不提交）；拖拽结束后一小段时间内的 click/dblclick
 *   吞掉（防止误触行内按钮与“双击播放”）
 *
 * 指针跟随直接写 DOM。虚拟列表传入总行数，借助 pinnedIndex 保留被拖行，
 * 让位和提交始终使用全局索引，跨窗口自动滚动也不会丢行。
 */

const HOLD_MS = 250;
const SLOP_PX = 6;
const SETTLE_MS = 150; // 松手滑入槽位 / 取消归位的过渡
const CLICK_QUIET_MS = 400; // 拖拽结束后吞 click/dblclick 的窗口
const EDGE = 48; // 距滚动容器上下边缘多少 px 内开始自动滚动
const MAX_SCROLL = 14; // 自动滚动每帧最大像素

export function useDragList(onSubmit: (from: number, to: number) => void, count?: number) {
  const [pinnedIndex, setPinnedIndex] = useState(-1);
  const countRef = useRef(count);
  countRef.current = count;
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  /** 拖拽总开关（调用方每次渲染更新；false 时长按不进入拖拽） */
  const enabledRef = useRef(true);

  const st = useRef({
    pressedIndex: -1,
    pressedRow: null as HTMLElement | null,
    dragging: false,
    from: -1,
    to: -1,
    startY: 0,
    pointerY: 0,
    scroll0: 0,
    scrollDir: 0,
    container: null as HTMLElement | null,
    /** 自动滚动目标：行容器的最近可滚动祖先（侧边栏歌单的行容器
     *  自身不滚动，滚动的是外层 overflow-y-auto）；空 = 用 container */
    scrollEl: null as HTMLElement | null,
    ghost: null as HTMLElement | null,
    total: 0,
    rowH: 48,
    holdTimer: null as ReturnType<typeof setTimeout> | null,
    settleTimer: null as ReturnType<typeof setTimeout> | null,
    raf: 0,
  }).current;
  const dragEndAt = useRef(-1e9);
  const beginRef = useRef<() => void>(() => {});

  const shiftRows = useCallback(() => {
    if (!st.container) return;
    for (const child of st.container.children) {
      const r = child as HTMLElement;
      if (r === st.ghost || r.dataset.dragIndex == null) continue;
      const i = Number(r.dataset.dragIndex);
      const shift = st.from < i && i <= st.to ? -st.rowH
        : st.to <= i && i < st.from ? st.rowH : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : "";
    }
  }, [st]);

  useLayoutEffect(() => {
    // 窗口移动后，新挂载的行在绘制前同步让位。
    if (st.dragging) shiftRows();
  });

  useEffect(() => {
    const clearRows = () => {
      if (st.dragging) return; // 新一轮拖拽已开始，样式归它管
      for (const child of st.container?.children ?? []) {
        const r = child as HTMLElement;
        if (r.dataset.dragIndex == null) continue;
        r.style.transform = "";
        r.style.transition = "";
        r.style.pointerEvents = "";
        r.classList.remove("drag-row-ghost");
      }
      st.container?.classList.remove("drag-list-active");
      st.container = st.scrollEl = st.ghost = null;
      st.settleTimer = null;
      document.body.classList.remove("dragging-rows");
    };

    // 松手提交 / 取消归位。submit=false 时只做视觉复位不回调。
    const finish = (submit: boolean) => {
      st.dragging = false;
      st.pressedIndex = -1;
      st.pressedRow = null;
      st.scrollDir = 0;
      cancelAnimationFrame(st.raf);
      dragEndAt.current = performance.now();
      const from = st.from;
      const to = st.to;
      const g = st.ghost;
      submit = submit && enabledRef.current && g?.isConnected === true &&
        (countRef.current == null || countRef.current === st.total);
      if (!g) {
        clearRows();
        return;
      }
      if (submit && to !== from) {
        // 滑入目标槽位
        g.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;
        g.style.transform = `translateY(${(to - from) * st.rowH}px)`;
      } else {
        // 原地松手 / ESC 取消：被拖行与让位行都归位
        g.style.transition = `transform ${SETTLE_MS}ms ease`;
        g.style.transform = "";
        st.to = from;
        shiftRows();
      }
      if (st.settleTimer) clearTimeout(st.settleTimer);
      st.settleTimer = setTimeout(() => {
        // 清样式 + 提交在同一任务里：onSubmit 走 store 乐观更新同步重渲染，
        // 新 DOM 顺序即视觉顺序，中间不会闪回旧顺序
        clearRows();
        setPinnedIndex(-1);
        if (submit && to !== from && g.isConnected && Number(g.dataset.dragIndex) === from &&
            (countRef.current == null || countRef.current === st.total)) {
          submitRef.current(from, to);
        }
      }, SETTLE_MS);
    };

    // 每帧：跟随指针 + 槽位计算 + 让位平移（幂等重写）+ 边缘自动滚动
    const frame = () => {
      st.raf = requestAnimationFrame(frame);
      const c = st.scrollEl ?? st.container;
      if (!c || !st.dragging) return;
      if (st.scrollDir !== 0) c.scrollTop += st.scrollDir;
      // 容器滚动时内容整体位移，被拖行要贴住指针：补偿滚动量。
      // 幽灵行的“内容坐标”位置 = 自然位置 + ghostDy，槽位按它计算
      const ghostDy =
        st.pointerY - st.startY + (c.scrollTop - st.scroll0);
      const g = st.ghost;
      if (g) g.style.transform = `translateY(${ghostDy}px)`;
      const to = Math.max(0, Math.min(st.total - 1, st.from + Math.round(ghostDy / st.rowH)));
      if (to !== st.to) {
        st.to = to;
        shiftRows();
      }
    };

    const begin = () => {
      const row = st.pressedRow;
      if (!row?.isConnected || st.pressedIndex < 0 || st.dragging || st.settleTimer) return;
      if (!enabledRef.current) return; // 该列表未开启拖拽（非手动排序视图等）
      const container = row.parentElement;
      if (!container) return;
      // 侧栏歌单有行间距，虚拟列表的相邻 DOM 行可能隔着占位块。
      const rows = (Array.from(container.children) as HTMLElement[]).filter(
        (el) => el.dataset.dragIndex != null
      );
      const rowH = countRef.current == null && rows.length > 1
        ? rows[1].offsetTop - rows[0].offsetTop : row.offsetHeight;
      const idx = Number(row.dataset.dragIndex);
      if (rowH <= 0 || !Number.isInteger(idx)) return;
      st.total = countRef.current ?? rows.length;
      st.ghost = row;
      if (countRef.current != null) setPinnedIndex(idx);
      st.rowH = rowH;
      st.container = container;
      // 自动滚动目标：容器自身不可滚动时向上找最近的滚动祖先
      //（侧边栏歌单的行容器不滚，滚动的是外层 overflow-y-auto；
      // 找不到则置空——边缘自动滚动自然不生效，不会误滚别的容器）
      let sc: HTMLElement | null = container;
      while (
        sc &&
        sc.scrollHeight <= sc.clientHeight + 1 &&
        sc.parentElement &&
        sc.parentElement !== document.body
      ) {
        sc = sc.parentElement;
      }
      st.scrollEl = sc && sc.scrollHeight > sc.clientHeight + 1 ? sc : null;
      st.from = idx;
      st.to = idx;
      st.scroll0 = (st.scrollEl ?? container).scrollTop;
      st.dragging = true;
      document.body.classList.add("dragging-rows");
      container.classList.add("drag-list-active");
      for (const r of rows) {
        // 入场动画必须禁用：rowIn 的 delay 绑定 --row-idx，重排后 delay
        // 变化会让已完成的动画倒放（整列表重新入场闪一遍）
        r.style.animation = "none";
      }
      row.style.pointerEvents = "";
      row.style.transition = "none"; // 被拖行 1:1 跟随，不平滑
      row.classList.add("drag-row-ghost");
      st.raf = requestAnimationFrame(frame);
    };
    beginRef.current = begin;

    const onMove = (e: MouseEvent) => {
      st.pointerY = e.clientY;
      if (st.dragging) {
        e.preventDefault();
        const c = st.scrollEl ?? st.container;
        if (c) {
          const r = c.getBoundingClientRect();
          const overTop = e.clientY - r.top;
          const overBottom = r.bottom - e.clientY;
          st.scrollDir =
            overTop < EDGE
              ? -Math.max(2, Math.min(MAX_SCROLL, (EDGE - overTop) / 3))
              : overBottom < EDGE
                ? Math.max(2, Math.min(MAX_SCROLL, (EDGE - overBottom) / 3))
                : 0;
        }
        return;
      }
      // 未到长按时限就大幅移动：判定为点击/滚动，取消拖拽候选
      if (st.pressedIndex >= 0 && Math.abs(e.clientY - st.startY) > SLOP_PX) {
        if (st.holdTimer) clearTimeout(st.holdTimer);
        st.holdTimer = null;
        st.pressedIndex = -1;
        st.pressedRow = null;
      }
    };

    const onUp = () => {
      if (st.holdTimer) {
        clearTimeout(st.holdTimer);
        st.holdTimer = null;
      }
      if (st.dragging) finish(true);
      st.pressedIndex = -1;
      st.pressedRow = null;
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && st.dragging) finish(false);
    };
    const onBlur = () => {
      if (st.dragging) finish(false);
    };
    // 拖拽刚结束的 click / dblclick 吞掉（长按松手必发 click，
    // 会误触行内按钮；“双击播放”也依赖两次 click，一并防住）
    const onQuiet = (e: MouseEvent) => {
      if (performance.now() - dragEndAt.current < CLICK_QUIET_MS) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    window.addEventListener("click", onQuiet, true);
    window.addEventListener("dblclick", onQuiet, true);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("click", onQuiet, true);
      window.removeEventListener("dblclick", onQuiet, true);
      if (st.holdTimer) clearTimeout(st.holdTimer);
      if (st.settleTimer) clearTimeout(st.settleTimer);
      cancelAnimationFrame(st.raf);
      st.dragging = false;
      st.pressedIndex = -1;
      st.pressedRow = null;
      clearRows();
    };
  }, [shiftRows, st]);

  const rowProps = useCallback(
    (index: number) => ({
      "data-drag-index": index,
      onMouseDown: (e: ReactMouseEvent) => {
        if (e.button !== 0) return;
        if (!enabledRef.current) return;
        // 行内按钮/输入框不触发拖拽（长按“喜欢”不应拖走整行）
        const t = e.target as HTMLElement;
        if (t.closest("button, input, a, textarea, [data-nodrag]")) return;
        st.pressedIndex = index;
        st.pressedRow = e.currentTarget as HTMLElement;
        st.startY = e.clientY;
        st.pointerY = e.clientY;
        if (st.holdTimer) clearTimeout(st.holdTimer);
        st.holdTimer = setTimeout(() => beginRef.current(), HOLD_MS);
      },
    }),
    []
  );

  return { rowProps, pinnedIndex, setEnabled: (v: boolean) => (enabledRef.current = v) };
}
