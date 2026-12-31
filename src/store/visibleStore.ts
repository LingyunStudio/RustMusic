import type { StoreApi } from "zustand";

/** 托盘切歌时继续更新真实 store 和队列订阅，只延迟主界面的 React 通知。
 * 恢复可见时读取最新快照，无需保存隐藏期间每次变更或重建当前页面。 */
export function visibleSubscription<T>(store: StoreApi<T>, page: Document) {
  const listeners = new Set<() => void>();
  const notify = () => {
    if (!page.hidden) listeners.forEach((fn) => fn());
  };
  let stop: (() => void) | undefined;
  return (listener: () => void) => {
    if (!stop) {
      stop = store.subscribe(notify);
      page.addEventListener("visibilitychange", notify);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        stop?.();
        stop = undefined;
        page.removeEventListener("visibilitychange", notify);
      }
    };
  };
}
