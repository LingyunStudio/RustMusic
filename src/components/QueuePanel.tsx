import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronsDown, CopyX, FolderPlus, GripVertical, ListMusic, Play, Trash2, X } from "lucide-react";
import { useStore } from "../store";
import { tr as trStatic, useI18n } from "../i18n";
import { useLocatePill } from "../hooks/useLocatePill";
import { useDragList } from "../hooks/useDragList";
import LocateCurrentPill from "./LocateCurrentPill";
import { InputModal } from "./Dialogs";
import { fmtTime } from "../utils";
import CoverImg from "./CoverImg";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import type { QueueItem } from "../types";

/** 行标签解析需要的各域缓存（选取粒度收敛到真正用到的字段） */
interface LabelCtx {
  tracksById: Map<number, { title: string; artist: string; cover: string }>;
  netease: Record<number, import("../types").NeteaseTrack>;
  qq: Record<string, import("../types").QqSong>;
  kugou: Record<string, import("../types").KgSong>;
  bili: Record<string, import("../types").BiliTrack>;
  nd: Record<string, { title: string; artist: string; cover: string }>;
  sources: Map<number, import("../types").SourceItem>;
}

function queueLabel(
  item: QueueItem,
  ctx: LabelCtx,
  tr: (zh: string, en: string) => string = trStatic
): { title: string; artist: string; cover?: string } {
  if (item.kind === "track") {
    const t = ctx.tracksById.get(item.id as number);
    if (t)
      return {
        title: t.title,
        artist: t.artist || tr("未知艺术家", "Unknown Artist"),
        cover: t.cover,
      };
    return { title: tr(`曲目 #${item.id}`, `Track #${item.id}`), artist: "" };
  }
  if (item.kind === "netease") {
    const t = ctx.netease[item.id as number];
    if (t)
      return {
        title: t.name,
        artist: t.ar.map((a) => a.name).join(" / ") || tr("网易云", "NetEase"),
        cover: t.al?.picUrl ?? undefined,
      };
    return {
      title: tr(`网易云 #${item.id}`, `NetEase #${item.id}`),
      artist: tr("在线曲库", "Online Music"),
    };
  }
  if (item.kind === "qq") {
    const t = ctx.qq[item.id as string];
    if (t)
      return {
        title: t.name,
        artist: t.singer || tr("QQ音乐", "QQ Music"),
        cover: t.albumMid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${t.albumMid}.jpg`
          : undefined,
      };
    return {
      title: tr(`QQ音乐 #${item.id}`, `QQ Music #${item.id}`),
      artist: tr("在线曲库", "Online Music"),
    };
  }
  if (item.kind === "kugou") {
    const t = ctx.kugou[item.id as string];
    if (t)
      return {
        title: t.name,
        artist: t.singer || tr("酷狗", "KuGou"),
        cover: t.cover || undefined,
      };
    return {
      title: tr(`酷狗 #${item.id}`, `KuGou #${item.id}`),
      artist: tr("在线曲库", "Online Music"),
    };
  }
  if (item.kind === "bilibili") {
    const t = ctx.bili[item.id as string];
    if (t)
      return {
        title: t.title,
        artist: t.artist || tr("哔哩哔哩", "Bilibili"),
        cover: t.cover || undefined,
      };
    return {
      title: tr(`B站 #${item.id}`, `Bilibili #${item.id}`),
      artist: tr("哔哩哔哩", "Bilibili"),
    };
  }
  if (item.kind === "navidrome") {
    const t = ctx.nd[item.id as string];
    if (t)
      return { title: t.title, artist: t.artist || "Navidrome", cover: t.cover || undefined };
    return { title: `Navidrome #${item.id}`, artist: "Navidrome" };
  }
  const src = ctx.sources.get(item.id as number);
  return {
    title: src?.title || src?.url.split("/").pop() || tr("在线音源", "Online Source"),
    artist: tr("在线音源", "Online Source"),
  };
}

/** 底部时间条：单独订阅 pos/dur——此前整面板订阅，250ms 一帧全列表重渲染 */
function QueueFooterTime() {
  const pos = useStore((s) => s.pos);
  const dur = useStore((s) => s.dur);
  return (
    <span className="tabular-nums">
      {fmtTime(pos)} / {fmtTime(dur)}
    </span>
  );
}

export default function QueuePanel() {
  const { tr } = useI18n();
  const queue = useStore((s) => s.queue);
  const unavailable = useStore((s) => s.unavailable);
  const qIndex = useStore((s) => s.qIndex);
  const upNextCount = useStore((s) => s.upNextCount);
  const playing = useStore((s) => s.playing);
  const jumpTo = useStore((s) => s.jumpTo);
  const removeQueueItem = useStore((s) => s.removeQueueItem);
  const reorderQueue = useStore((s) => s.reorderQueue);
  const saveQueueAsPlaylist = useStore((s) => s.saveQueueAsPlaylist);
  const clearQueue = useStore((s) => s.clearQueue);
  const clearQueueFromCurrent = useStore((s) => s.clearQueueFromCurrent);
  const dedupeQueue = useStore((s) => s.dedupeQueue);
  const setQueueOpen = useStore((s) => s.setQueueOpen);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const isSheep = uiTheme === "sheep";

  // 标签解析上下文：本地曲目用 Map（此前每行 O(N) 的 Array.find，
  // “播放全部”万级曲库 + 队列打开时每秒数十万次比较）
  const tracks = useStore((s) => s.tracks);
  const sources = useStore((s) => s.sources);
  const neteaseCache = useStore((s) => s.neteaseCache);
  const qqCache = useStore((s) => s.qqCache);
  const kugouCache = useStore((s) => s.kugouCache);
  const biliCache = useStore((s) => s.biliCache);
  const ndCache = useStore((s) => s.ndCache);
  const tracksById = useMemo(
    () => new Map(tracks.map((t) => [t.id, t])),
    [tracks]
  );
  const sourcesById = useMemo(
    () => new Map(sources.map((x) => [x.id, x])),
    [sources]
  );
  const labelCtx = useMemo<LabelCtx>(
    () => ({
      tracksById,
      netease: neteaseCache,
      qq: qqCache,
      kugou: kugouCache,
      bili: biliCache,
      nd: ndCache,
      sources: sourcesById,
    }),
    [tracksById, sourcesById, neteaseCache, qqCache, kugouCache, biliCache, ndCache]
  );

  // 行 key 的稳定序号：同一首在队列中出现多次时按出现次编号，
  // 删除任意行后其余行的 key 不变（拼下标曾让其后所有行重挂载+级联闪动）
  const keySeq = useMemo(() => {
    const seen = new Map<string, number>();
    return queue.map((q) => {
      const k = `${q.kind}:${q.id}`;
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      return `${k}#${n}`;
    });
  }, [queue]);

  const upcomingCount = Math.max(0, queue.length - 1 - qIndex);

  // 队列可达全库规模（“播放全部”）：窗口化渲染，只挂可视区行；overscan=20 让可视区上下长按拖拽同样顺畅
  const ROW_H = 48;
  const win = useVirtualWindow(queue.length, ROW_H, 20);
  const winStartRef = useRef(win.start);
  winStartRef.current = win.start;
  const { rowProps } = useDragList((from, to) => {
    const base = winStartRef.current;
    reorderQueue(base + from, base + to);
  });

  // 面板是条件挂载（打开 = 挂载）：打开即定位到当前播放行
  useLayoutEffect(() => {
    followRef.current = true;
    if (qIndex >= 0 && queue.length > 0) win.scrollToIndex(qIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 跟随播放：面板开着切歌时滚到新当前行；用户手动滚动/触摸即视为主动
  // 浏览、暂停跟随（点药丸回当前行会恢复），避免滚动条被抢
  const followRef = useRef(true);
  const prevQIdxRef = useRef(qIndex);
  useEffect(() => {
    if (qIndex !== prevQIdxRef.current) {
      prevQIdxRef.current = qIndex;
      if (followRef.current && qIndex >= 0) win.scrollToIndex(qIndex);
    }
  }, [qIndex]);

  // 当前播放行滚出可视区时浮出「回到当前歌曲」药丸
  const pill = useLocatePill({
    containerRef: win.containerRef,
    rowHeight: ROW_H,
    currentIndex: qIndex,
  });

  const asideRef = useRef<HTMLElement | null>(null);

  // 点击队列面板外部或按 Esc 自动关闭（保存歌单弹窗打开期间暂停外部点击关闭，避免点输入框误关面板）
  useEffect(() => {
    if (saveModalOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (asideRef.current?.contains(target)) return;
      if (target.closest('[data-queue-toggle="1"]')) return;
      setQueueOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setQueueOpen(false);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [setQueueOpen, saveModalOpen]);

  const asideClass = isLiquid
    ? "fixed bottom-[86px] right-2 z-[61] w-[340px] max-h-[min(64vh,520px)] flex flex-col liquid-card shadow-2xl anim-menu overflow-hidden"
    : "fixed bottom-[88px] right-6 z-[61] w-[340px] max-h-[min(64vh,520px)] flex flex-col glass-strong rounded-2xl shadow-2xl anim-menu overflow-hidden";

  return (
    // 窗口级浮层（与音量弹出/右键菜单同语言：glass-strong + 圆角 + 浮起阴影）：
    // 悬挂在播放条上方右侧，不挤占内容区布局——侧栏挤位会把窄页面的
    // 标题/搜索框压到竖排换行；bottom 88px = 播放条占位 84px + 4px 空隙
    <aside ref={asideRef} className={asideClass}>
      <div className={`h-14 px-5 flex items-center justify-between shrink-0 ${isLiquid || isSheep ? "border-b border-[var(--line)]" : ""}`}>
        <span className="text-[13.5px] font-semibold flex items-center gap-2.5 text-[var(--ink)]">
          <ListMusic size={15} className="text-[var(--accent)]" />
          <span className={isSheep ? "sheep-serif tracking-wider" : ""}>
            {isSheep ? tr("候播雅列", "Play Queue") : tr("播放队列", "Play Queue")}
          </span>
          <span className="text-[11.5px] text-[var(--ink-3)] font-normal">
            {tr(`${queue.length} 首`, `${queue.length}`)}
          </span>
        </span>
        <div className="flex items-center gap-0.5">
          {queue.length > 0 && (
            <button
              className="btn-ghost w-8 h-8"
              onClick={() => setSaveModalOpen(true)}
              title={tr("将当前队列保存为播放列表", "Save current queue as playlist")}
            >
              <FolderPlus size={14} />
            </button>
          )}
          <button
            className="btn-ghost w-8 h-8"
            onClick={dedupeQueue}
            title={tr("队列去重（移除重复曲目）", "Deduplicate queue (remove duplicates)")}
          >
            <CopyX size={14} />
          </button>
          <button
            className="btn-ghost w-8 h-8"
            onClick={clearQueueFromCurrent}
            title={tr("清除当前曲目之后的队列", "Clear upcoming tracks after current")}
          >
            <ChevronsDown size={14} />
          </button>
          <button
            className="btn-ghost w-8 h-8"
            onClick={clearQueue}
            title={tr("清空队列", "Clear queue")}
          >
            <Trash2 size={14} />
          </button>
          <button className="btn-ghost w-8 h-8" onClick={() => setQueueOpen(false)}>
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={win.containerRef}
          onScroll={win.onScroll}
          onWheel={() => (followRef.current = false)}
          onTouchStart={() => (followRef.current = false)}
          className="flex-1 overflow-y-auto px-2.5 py-1.5"
        >
          {queue.length === 0 && (
            <div data-drag-skip="" className="text-[12.5px] text-[var(--ink-3)] text-center pt-10">
              {tr("队列是空的", "Queue is empty")}
            </div>
          )}
          <div data-drag-skip="" style={{ height: win.start * ROW_H }} aria-hidden />
          {queue.slice(win.start, win.end).map((item, k) => {
            const i = win.start + k;
            const { title, artist, cover } = queueLabel(item, labelCtx, tr);
            const active = i === qIndex;
            const isUpNext = upNextCount > 0 && i > qIndex && i <= qIndex + upNextCount;
            const dead = unavailable[`${item.kind}:${item.id}`] != null;
            const rowClass = isSkeuo
              ? `${i < 24 ? "anim-row" : ""} skeuo-row group flex items-center gap-2.5 h-12 px-2 rounded-xl cursor-pointer select-none ${
                  active ? "active" : ""
                } ${dead ? "opacity-45" : ""}`
              : isLiquid
                ? `${i < 24 ? "anim-row" : ""} group flex items-center gap-2.5 h-12 px-2 rounded-xl cursor-pointer select-none transition-colors ${
                    active ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent-soft)] shadow-sm" : "hover:bg-[var(--shade-hover)] border border-transparent"
                  } ${dead ? "opacity-45" : ""}`
                : `${i < 24 ? "anim-row" : ""} group flex items-center gap-2.5 h-12 px-2 rounded-xl cursor-pointer select-none transition-colors ${
                    active ? "bg-[var(--accent-weak)]" : "hover:bg-[var(--shade-hover)]"
                  } ${dead ? "opacity-45" : ""}`;

            return (
              <div
                key={keySeq[i]}
                {...rowProps(k)}
                style={{ ["--row-idx" as string]: Math.min(i, 12) }}
                className={rowClass}
                title={dead ? tr(`无法播放：${unavailable[`${item.kind}:${item.id}`]}`, `Unplayable: ${unavailable[`${item.kind}:${item.id}`]}`) : tr("点击播放 · 长按拖动调整顺序", "Click to play · Hold and drag to reorder")}
                onClick={() => jumpTo(i)}
              >
                <GripVertical
                  size={12}
                  className="text-[var(--ink-3)] opacity-0 group-hover:opacity-60 transition-opacity shrink-0 -mr-1 cursor-grab"
                />
                <div className="relative w-9 h-9 rounded-lg overflow-hidden shrink-0">
                  <CoverImg src={cover} seed={title} small className="w-9 h-9" iconSize={13} />
                  {/* 播放意图反馈：hover 显示播放/暂停，当前行播放中叠均衡器动画 */}
                  {active && playing ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/35">
                      <div className="eq-bars">
                        <i />
                        <i />
                        <i />
                      </div>
                    </div>
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Play size={11} className="text-white fill-current" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <div
                      className={`text-[12.5px] truncate ${
                        active ? "text-[var(--accent-strong)]" : "text-[var(--ink)]"
                      }`}
                    >
                      {title}
                    </div>
                    {isUpNext && (
                      <span
                        className="shrink-0 text-[9.5px] leading-none px-1.5 py-0.5 rounded-full font-medium"
                        style={{
                          background: "var(--accent-weak)",
                          color: "var(--accent-strong)",
                        }}
                      >
                        {tr("插队", "Next")}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--ink-3)] truncate mt-0.5">{artist}</div>
                </div>
                <button
                  className="btn-ghost w-7 h-7 opacity-0 group-hover:opacity-100 shrink-0"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeQueueItem(i);
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
          <div data-drag-skip="" style={{ height: Math.max(0, queue.length - win.end) * ROW_H }} aria-hidden />
        </div>
        <LocateCurrentPill
          show={pill.show}
          onClick={() => {
            followRef.current = true;
            pill.locate();
          }}
        />
      </div>

      {queue.length > 0 && (
        <div className="px-5 py-3 border-t border-[var(--line)] text-[11px] text-[var(--ink-3)] flex items-center justify-between shrink-0">
          <span>
            {upNextCount > 0
              ? tr(
                  `优先插队 ${upNextCount} 首 · 接下来 ${upcomingCount} 首`,
                  `${upNextCount} prioritized · ${upcomingCount} up next`
                )
              : upcomingCount > 0
                ? tr(`接下来 ${upcomingCount} 首`, `${upcomingCount} up next`)
                : tr("播放到列表末尾", "End of queue")}
          </span>
          <QueueFooterTime />
        </div>
      )}

      <InputModal
        open={saveModalOpen}
        title={tr("将播放队列保存为歌单", "Save Queue as Playlist")}
        placeholder={tr("输入新歌单名称", "Enter playlist name")}
        initialValue={tr(
          `队列歌单 ${new Date().toLocaleDateString("zh-CN")}`,
          `Queue ${new Date().toISOString().slice(0, 10)}`
        )}
        confirmText={tr("保存", "Save")}
        onClose={() => setSaveModalOpen(false)}
        onConfirm={(name) => {
          void saveQueueAsPlaylist(name);
        }}
      />
    </aside>
  );
}
