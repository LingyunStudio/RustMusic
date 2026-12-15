import { Ban, Check, Heart, ListMusic, MoreHorizontal, Pause, Play, Tag, Trash2 } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

const TagEditorModal = lazy(() => import("./TagEditorModal"));
import { useStore } from "../store";
import { useI18n } from "../i18n";
import { useDragList } from "../hooks/useDragList";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import { useLocatePill } from "../hooks/useLocatePill";
import LocateCurrentPill from "./LocateCurrentPill";
import type { PlaylistEntryMeta, TrackMeta } from "../types";
import { clampMenuPos, fmtTime, refineMenuPos, trackArtist, trackTitle } from "../utils";
import CoverImg from "./CoverImg";
import Modal from "./Modal";

interface MenuState {
  x: number;
  y: number;
  track: TrackMeta;
}

interface TrackListProps {
  tracks: TrackMeta[];
  /** 追加在本地曲目之后的在线条目（如“我喜欢”里的在线收藏） */
  onlineEntries?: PlaylistEntryMeta[];
  /** 本地/在线交叉的归并行序列（“最近播放/我喜欢”按时间合并排序时使用）；
   *  提供时优先于 tracks + onlineEntries 的拼接 */
  mergedRows?: (
    | { type: "local"; t: TrackMeta }
    | { type: "online"; e: PlaylistEntryMeta }
  )[];
  inCard?: boolean;
  emptyHint?: string;
  emptyAction?: { label: string; onClick: () => void };
  /** 是否允许长按拖拽调序（仅手动排序视图开启；提交顺序由调用方持久化） */
  dragSortable?: boolean;
  /** 拖拽提交（from → to 都是渲染序列里的下标） */
  onDragReorder?: (from: number, to: number) => void;
  /** 批量多选（由调用方持有选择状态；开启后点击行=勾选，双击播放停用） */
  selection?: {
    active: boolean;
    keys: Set<string>;
    onToggle: (key: string) => void;
  };
  /** 点击歌手/专辑名回调（提供即启用可点击；资料库=填入本页搜索框） */
  onMetaClick?: (
    field: "artist" | "album",
    text: string,
    source?: "netease" | "qq" | "kugou"
  ) => void;
  /** 删除歌曲回调（从硬盘删除，触发二次确认） */
  onDeleteTrack?: (track: TrackMeta) => void;
  /** 归并模式下按所见序列播放（mergedRows 提供时生效；idx = 归并序列下标）。
   *  缺省时归并视图内双击播放的是“同类型子列表”——与画面上交叉排列的顺序不符 */
  onPlayMerged?: (idx: number) => void;
}

export type { SortKey } from "../types";

type MergedRow =
  | { type: "local"; t: TrackMeta }
  | { type: "online"; e: PlaylistEntryMeta };

/** 统一行描述：i = 播放下标（本地在 tracks / 在线在 onlineEntries 里），
 *  idxNum = 显示序号（归并模式下 = 归并序列位置） */
type RowEntry =
  | { type: "local"; t: TrackMeta; i: number; idxNum: number }
  | { type: "online"; e: PlaylistEntryMeta; i: number; idxNum: number };

const ROW_H = 64;
/** 入场交错动画只给首屏行：窗口化后滚动新挂载的行不再重播 rowIn */
const ANIM_ROWS = 24;

export default function TrackList({
  tracks,
  onlineEntries = [],
  mergedRows,
  inCard,
  emptyHint,
  emptyAction,
  dragSortable,
  onDragReorder,
  selection,
  onMetaClick,
  onDeleteTrack,
  onPlayMerged,
}: TrackListProps) {
  const { tr } = useI18n();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [pickerFor, setPickerFor] = useState<TrackMeta | null>(null);
  const [editingTags, setEditingTags] = useState<TrackMeta | null>(null);
  const [pickerOnline, setPickerOnline] = useState<PlaylistEntryMeta | null>(null);
  const [onlineMenu, setOnlineMenu] = useState<{
    x: number;
    y: number;
    entry: PlaylistEntryMeta;
  } | null>(null);
  const current = useStore((s) => s.current);
  const playing = useStore((s) => s.playing);
  const playTracks = useStore((s) => s.playTracks);
  const playEntries = useStore((s) => s.playEntries);
  const entryToQueueItem = useStore((s) => s.entryToQueueItem);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const savedOnline = useStore((s) => s.savedOnline);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const toggleLike = useStore((s) => s.toggleLike);
  const addToQueue = useStore((s) => s.addToQueue);
  const playNext = useStore((s) => s.playNext);
  const playlists = useStore((s) => s.playlists);
  const unavailable = useStore((s) => s.unavailable);
  const createPlaylist = useStore((s) => s.createPlaylist);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const [newPlName, setNewPlName] = useState("");

  useEffect(() => {
    if (!menu && !onlineMenu) return;
    const close = () => {
      setMenu(null);
      setOnlineMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("wheel", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("wheel", close);
    };
  }, [menu, onlineMenu]);

  // 菜单定位：右键/锚点位置先按估算尺寸夹取渲染，渲染后实测校正
  // （菜单项数量不定，估算高度会造成贴底菜单出屏）
  const rawX = menu?.x ?? onlineMenu?.x ?? 0;
  const rawY = menu?.y ?? onlineMenu?.y ?? 0;
  const menuRef = useRef<HTMLDivElement>(null);
  const [refined, setRefined] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    setRefined(null);
    if (!menu && !onlineMenu) return;
    let raf = requestAnimationFrame(() => {
      const el = menuRef.current;
      if (el) {
        const r = refineMenuPos(el, rawX, rawY);
        if (r) setRefined(r);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [menu, onlineMenu, rawX, rawY]);
  const menuPos = refined ?? clampMenuPos(rawX, rawY, 210, 200);
  const menuX = menuPos.x;
  const menuY = menuPos.y;

  const hasMerged = !!mergedRows && mergedRows.length > 0;
  // 拖拽调序只在启用且回调存在时生效（视觉反馈由 hook 直接写 DOM）。
  // dragMode 在 rows 计算之后确定（见下）
  const { rowProps, setEnabled } = useDragList((from, to) => {
    if (dragSortable && onDragReorder) onDragReorder(from, to);
  });
  // 拖拽模式下退回全量渲染：useDragList 依赖“行 = 滚动容器全部直接子元素”
  // 直接读写 DOM，与窗口化互斥（手动排序是低频编辑态，临时全量可接受）。
  // 超大列表不进拖拽模式：万级曲库切“手动排序”会一次性挂载上万行 DOM
  const DRAG_MAX = 500;

  // 播放下标映射：归并序列回填原列表下标，消掉渲染期的 indexOf O(n²)
  const localIndexById = useMemo(() => {
    const m = new Map<number, number>();
    tracks.forEach((t, i) => {
      if (!m.has(t.id)) m.set(t.id, i);
    });
    return m;
  }, [tracks]);
  const onlineIndexByKey = useMemo(() => {
    const m = new Map<string, number>();
    onlineEntries.forEach((e, k) => {
      const key = `${e.kind}-${e.onlineId ?? ""}`;
      if (!m.has(key)) m.set(key, k);
    });
    return m;
  }, [onlineEntries]);

  // 统一行序列（归并模式用 mergedRows，否则 tracks + onlineEntries 拼接）
  const rows = useMemo<RowEntry[]>(() => {
    if (hasMerged) {
      return (mergedRows as MergedRow[]).map((row, p) =>
        row.type === "local"
          ? {
              type: "local" as const,
              t: row.t,
              i: localIndexById.get(row.t.id) ?? 0,
              idxNum: p,
            }
          : {
              type: "online" as const,
              e: row.e,
              i: onlineIndexByKey.get(`${row.e.kind}-${row.e.onlineId ?? ""}`) ?? 0,
              idxNum: p,
            }
      );
    }
    return [
      ...tracks.map((t, i) => ({ type: "local" as const, t, i, idxNum: i })),
      ...onlineEntries.map((e, k) => ({
        type: "online" as const,
        e,
        i: k,
        idxNum: tracks.length + k,
      })),
    ];
  }, [hasMerged, mergedRows, tracks, onlineEntries, localIndexById, onlineIndexByKey]);

  // 拖拽模式判定（rows 之后）与 hook 使能
  const dragMode = !!dragSortable && !!onDragReorder && rows.length <= DRAG_MAX;
  const dragTooBig = !!dragSortable && !!onDragReorder && rows.length > DRAG_MAX;
  setEnabled(dragMode);

  // 窗口化：DOM 只保留可视区 ± overscan 行（拖拽模式下计算了但不用）
  const win = useVirtualWindow(rows.length, ROW_H);

  // 当前播放行的下标（本地行比 current.id；在线行按音源比对应 id 字段，
  // 与行内 active 判定同规则）
  const currentIdx = useMemo(() => {
    if (!current) return -1;
    return rows.findIndex((r) =>
      r.type === "local"
        ? current.kind === "track" && current.id === r.t.id
        : current.kind === r.e.kind &&
          (r.e.kind === "netease"
            ? current.nid === Number(r.e.onlineId)
            : r.e.kind === "kugou"
              ? current.kgid === r.e.onlineId
              : current.qid === r.e.onlineId)
    );
  }, [rows, current]);

  // 浏览语义页面（资料库/艺人专辑）：打开恒为顶部、不自动传送；
  // 当前播放行滚出视野时浮出「回到当前歌曲」药丸，点击平滑滚回
  const pill = useLocatePill({
    containerRef: win.containerRef,
    rowHeight: ROW_H,
    currentIndex: currentIdx,
  });
  const renderRow = (r: RowEntry) =>
    r.type === "local" ? renderLocal(r.t, r.i, r.idxNum) : renderOnline(r.e, r.i, r.idxNum);

  if (!tracks.length && !onlineEntries.length && !hasMerged) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-5 anim-fade">
        <div className="relative">
          <div
            className="absolute -inset-8 rounded-full"
            style={{ background: "radial-gradient(circle, var(--accent) 0%, transparent 65%)", opacity: 0.14 }}
          />
          <div
            className="relative w-[76px] h-[76px] rounded-3xl flex items-center justify-center"
            style={{
              background:
                "linear-gradient(135deg, rgba(243,233,216,0.1), rgba(243,233,216,0.03))",
              border: "1px solid rgba(243,233,216,0.12)",
            }}
          >
            <Play size={30} className="text-[var(--ink-2)] ml-1" />
          </div>
        </div>
        <div className="text-[13.5px] text-[var(--ink-2)]">
          {emptyHint ?? tr("这里空空如也", "Nothing here yet")}
        </div>
        {emptyAction && (
          <button className="btn-primary mt-1" onClick={emptyAction.onClick}>
            {emptyAction.label}
          </button>
        )}
      </div>
    );
  }

  const renderLocal = (t: TrackMeta, i: number, idxNum: number) => {
    const active = current?.kind === "track" && current.id === t.id;
    const selKey = `track:${t.id}`;
    const checked = !!selection?.active && selection.keys.has(selKey);
    // 仅首屏行播入场动画，避免大列表/手动排序时给数百条屏外行同时派发动画
    const animCls = idxNum < ANIM_ROWS ? "anim-row" : "";
    const rowClass = isSkeuo
      ? `${animCls} skeuo-row group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[12px] cursor-default ${
          checked ? "checked" : active ? "active" : ""
        }`
      : isLiquid
      ? `${animCls} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-5 rounded-xl transition-colors duration-150 cursor-default ${
          checked
            ? "bg-[var(--accent-weak)] border border-[var(--accent-soft)]"
            : active
              ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent-soft)]"
              : "hover:bg-[var(--shade-hover)] border border-transparent"
        }`
      : `${animCls} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[13px] transition-colors duration-150 cursor-default ${
          checked
            ? "bg-[var(--accent-weak)]"
            : active
              ? "bg-[var(--accent-weak)]"
              : "hover:bg-[var(--shade-hover)]"
        }`;
    return (
      <div
        key={`local-${t.id}`}
        {...(dragSortable && onDragReorder ? rowProps(idxNum) : {})}
        style={{ ["--row-idx" as string]: Math.min(idxNum, 12) }}
        className={rowClass}
        onClick={
          selection?.active
            ? (ev) => {
                ev.stopPropagation();
                selection.onToggle(selKey);
              }
            : undefined
        }
        onDoubleClick={() =>
          !selection?.active &&
          (hasMerged && onPlayMerged ? onPlayMerged(idxNum) : playTracks(tracks, i))
        }
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY, track: t });
        }}
      >
        {/* 序号 / 播放（批量多选时为勾选框） */}
        <div className="relative h-12 flex items-center justify-center">
          {selection?.active ? (
            <span
              className={`w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center transition-colors ${
                checked
                  ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-on)]"
                  : "border-[var(--line)] group-hover:border-[var(--accent)]"
              }`}
            >
              {checked && <Check size={13} strokeWidth={3} />}
            </span>
          ) : (
            <>
              <span
                className={`text-[12.5px] tabular-nums transition-opacity group-hover:opacity-0 ${
                  active ? "text-[var(--accent)] font-bold" : "text-[var(--ink-3)]"
                }`}
              >
                {String(idxNum + 1).padStart(2, "0")}
              </span>
              <button
                className={`absolute inset-0 m-auto w-9 h-9 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all hover:scale-105 ${
                  active
                    ? "bg-[var(--accent)] text-[var(--accent-on)] shadow-[0_2px_10px_rgba(0,0,0,0.2)]"
                    : "bg-[var(--play-btn-bg)] text-[var(--play-btn-on)] shadow-[0_2px_10px_rgba(0,0,0,0.18)]"
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (active) {
                    useStore.getState().togglePlay();
                  } else {
                    hasMerged && onPlayMerged
                      ? onPlayMerged(idxNum)
                      : playTracks(tracks, i);
                  }
                }}
                title={
                  active
                    ? playing
                      ? tr("暂停", "Pause")
                      : tr("播放", "Play")
                    : tr("播放", "Play")
                }
              >
                {active && playing ? (
                  <Pause size={14} className="fill-current" />
                ) : (
                  <Play size={14} className="fill-current ml-px" />
                )}
              </button>
            </>
          )}
        </div>

        {/* 封面 + 标题 */}
        <div className="flex items-center gap-4 min-w-0">
          <CoverImg
            src={t.cover}
            seed={t.title}
            small
            className={
              isSkeuo
                ? "hover-lift w-11 h-11 rounded-[9px] border border-[var(--sk-cover-border)] shadow-[var(--sk-cover-shadow)] shrink-0"
                : "hover-lift w-11 h-11 rounded-xl shadow-[var(--cover-shadow-sm)] shrink-0"
            }
            iconSize={16}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className={`text-[13.5px] truncate ${
                  active ? "text-[var(--accent-strong)] font-semibold" : "text-[var(--ink)]"
                }`}
              >
                {trackTitle(t)}
              </span>
              {active && (
                <span className="shrink-0 inline-flex">
                  <span className={`eq-bars ${playing ? "" : "paused"}`}>
                    <i />
                    <i />
                    <i />
                  </span>
                </span>
              )}
              {t.missing && (
                <span
                  className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium shrink-0"
                  title={tr(
                    "文件已不在监控文件夹中（记录保留，重新添加文件夹后恢复）",
                    "File missing from watched folders (kept in library until folder returns)"
                  )}
                >
                  {tr("文件缺失", "Missing")}
                </span>
              )}
            </div>
            <button
              className={`block text-left text-[12px] truncate mt-1 max-w-full transition-colors ${
                onMetaClick ? "hover:text-[var(--accent-strong)]" : ""
              } ${active ? "text-[var(--accent-strong)]" : "text-[var(--ink-3)]"}`}
              onClick={
                onMetaClick
                  ? (ev) => {
                      ev.stopPropagation();
                      onMetaClick("artist", trackArtist(t));
                    }
                  : undefined
              }
              title={
                onMetaClick
                  ? tr(`搜索：${trackArtist(t)}`, `Search: ${trackArtist(t)}`)
                  : undefined
              }
            >
              {trackArtist(t)}
            </button>
          </div>
        </div>

        {/* 专辑 */}
        <button
          className={`block text-left text-[12.5px] truncate max-w-full transition-colors ${
            onMetaClick ? "hover:text-[var(--accent-strong)]" : ""
          } text-[var(--ink-3)]`}
          onClick={
            onMetaClick
              ? (ev) => {
                  ev.stopPropagation();
                  onMetaClick("album", t.album || tr("未知专辑", "Unknown Album"));
                }
              : undefined
          }
          title={
            onMetaClick
              ? tr(
                  `搜索：${t.album || "未知专辑"}`,
                  `Search: ${t.album || "Unknown Album"}`
                )
              : undefined
          }
        >
          {t.album || tr("未知专辑", "Unknown Album")}
        </button>

        {/* 格式 / 时长（与表头同列，右对齐） */}
        <div className="flex items-center justify-end gap-2.5 min-w-0">
          <span className="text-[10px] px-1.5 py-[2px] rounded-md bg-[var(--shade)] text-[var(--ink-2)] font-semibold tracking-wider whitespace-nowrap shrink-0">
            {t.format || "AUDIO"}
          </span>
          <span className="text-[12.5px] text-[var(--ink-2)] tabular-nums w-10 text-right shrink-0">
            {fmtTime(t.duration * 1000)}
          </span>
        </div>

        {/* 操作 */}
        <div className="flex items-center justify-end gap-1 pr-1">
          <button
            className="btn-ghost w-8 h-8"
            onClick={(e) => {
              e.stopPropagation();
              toggleLike(t.id);
            }}
            title={t.liked ? tr("取消喜欢", "Unlike") : tr("喜欢", "Like")}
          >
            <Heart
              size={15}
              className={
                t.liked
                  ? "fill-[#e0533f] text-[#e0533f]"
                  : isSkeuo
                  ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                  : "opacity-0 group-hover:opacity-100"
              }
            />
          </button>
          {isSkeuo && (
            <button
              className="btn-ghost w-8 h-8"
              onClick={(e) => {
                e.stopPropagation();
                playNext({ kind: "track", id: t.id });
              }}
              title={tr("下一首播放", "Play next")}
            >
              <Play size={14} className="text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors" />
            </button>
          )}
          <button
            className="btn-ghost w-8 h-8"
            onClick={(e) => {
              e.stopPropagation();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              // 菜单右缘对齐按钮右缘、顶边贴按钮下方（210 宽，clamp 负责防出屏）
              setMenu({ x: r.right - 210, y: r.bottom + 4, track: t });
            }}
            title={isSkeuo ? tr("更多选项", "More options") : undefined}
          >
            <MoreHorizontal
              size={16}
              className={
                isSkeuo
                  ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                  : "opacity-0 group-hover:opacity-100"
              }
            />
          </button>
        </div>
      </div>
    );
  };

  const renderOnline = (e: PlaylistEntryMeta, i: number, idxNum: number) => {
    // active/failKey 按来源分派：qq 对 qid、kugou 对 kgid、netease 对 nid
    //（此前 kugou 落入 netease 分支：播放不高亮、失败标记错前缀无法置灰）
    const active =
      e.kind === "qq"
        ? current?.kind === "qq" && current.qid === e.onlineId
        : e.kind === "kugou"
          ? current?.kind === "kugou" && current.kgid === e.onlineId
          : e.kind === "bilibili"
            ? current?.kind === "bilibili" && current.qid === e.onlineId
            : e.kind === "navidrome"
              ? current?.kind === "navidrome" && current.qid === e.onlineId
              : current?.kind === "netease" && current.nid === Number(e.onlineId);
    // 播放失败（无版权/下架）：整行置灰 + 无版权标记（key 与 store unavailable 一致）
    const failKey = `${e.kind}:${e.onlineId}`;
    const dead = unavailable[failKey] != null;
    const checked = !!selection?.active && selection.keys.has(failKey);
    const animCls = idxNum < ANIM_ROWS ? "anim-row" : "";
    const rowClass = isSkeuo
      ? `${animCls} skeuo-row group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[12px] cursor-default ${
          checked ? "checked" : active ? "active" : ""
        } ${dead ? "opacity-45" : ""}`
      : isLiquid
      ? `${animCls} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-5 rounded-xl transition-colors duration-150 cursor-default ${
          checked
            ? "bg-[var(--accent-weak)] border border-[var(--accent-soft)]"
            : active
              ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent-soft)]"
              : "hover:bg-[var(--shade-hover)] border border-transparent"
        } ${dead ? "opacity-45" : ""}`
      : `${animCls} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[13px] transition-colors duration-150 cursor-default ${
          checked || active ? "bg-[var(--accent-weak)]" : "hover:bg-[var(--shade-hover)]"
        } ${dead ? "opacity-45" : ""}`;
    return (
      <div
        key={`online-${e.kind}-${e.onlineId}`}
        {...(dragSortable && onDragReorder ? rowProps(idxNum) : {})}
        style={{ ["--row-idx" as string]: Math.min(idxNum, 12) }}
        title={
          dead
            ? tr(`无法播放：${unavailable[failKey]}`, `Unplayable: ${unavailable[failKey]}`)
            : undefined
        }
        className={rowClass}
        onClick={
          selection?.active
            ? (ev) => {
                ev.stopPropagation();
                selection.onToggle(failKey);
              }
            : undefined
        }
        onDoubleClick={() =>
          !selection?.active &&
          (hasMerged && onPlayMerged
            ? onPlayMerged(idxNum)
            : playEntries(onlineEntries, Math.max(0, i)))
        }
        onContextMenu={(ev) => {
          ev.preventDefault();
          setOnlineMenu({ x: ev.clientX, y: ev.clientY, entry: e });
        }}
      >
        <div className="relative h-12 flex items-center justify-center">
          {selection?.active ? (
            <span
              className={`w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center transition-colors ${
                checked
                  ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-on)]"
                  : "border-[var(--line)] group-hover:border-[var(--accent)]"
              }`}
            >
              {checked && <Check size={13} strokeWidth={3} />}
            </span>
          ) : (
            <>
              <span
                className={`text-[12.5px] tabular-nums transition-opacity group-hover:opacity-0 ${
                  active ? "text-[var(--accent)] font-bold" : "text-[var(--ink-3)]"
                }`}
              >
                {String(idxNum + 1).padStart(2, "0")}
              </span>
              <button
                className={`absolute inset-0 m-auto w-9 h-9 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all hover:scale-105 ${
                  active
                    ? "bg-[var(--accent)] text-[var(--accent-on)] shadow-[0_2px_10px_rgba(0,0,0,0.2)]"
                    : "bg-[var(--accent)] text-[var(--accent-on)] shadow-[0_2px_10px_rgba(0,0,0,0.18)]"
                }`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  if (active) {
                    useStore.getState().togglePlay();
                  } else {
                    hasMerged && onPlayMerged
                      ? onPlayMerged(idxNum)
                      : playEntries(onlineEntries, Math.max(0, i));
                  }
                }}
                title={
                  active
                    ? playing
                      ? tr("暂停", "Pause")
                      : tr("播放", "Play")
                    : tr("播放", "Play")
                }
              >
                {active && playing ? (
                  <Pause size={14} className="fill-current" />
                ) : (
                  <Play size={14} className="fill-current ml-px" />
                )}
              </button>
            </>
          )}
        </div>
        <div className="flex items-center gap-4 min-w-0">
          <CoverImg
            src={e.cover}
            seed={e.title}
            small
            className={
              isSkeuo
                ? "hover-lift w-11 h-11 rounded-[9px] border border-[var(--sk-cover-border)] shadow-[var(--sk-cover-shadow)] shrink-0"
                : "hover-lift w-11 h-11 rounded-xl shadow-[var(--cover-shadow-sm)] shrink-0"
            }
            iconSize={16}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className={`text-[13.5px] truncate ${
                  active ? "text-[var(--accent-strong)] font-semibold" : "text-[var(--ink)]"
                }`}
              >
                {e.title}
              </span>
              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium shrink-0">
                {e.kind === "netease"
                  ? tr("网易云", "NetEase")
                  : e.kind === "kugou"
                    ? tr("酷狗", "Kugou")
                    : e.kind === "bilibili"
                      ? tr("B站", "Bilibili")
                      : e.kind === "navidrome"
                        ? "Navidrome"
                        : tr("QQ音乐", "QQ Music")}
              </span>
              {e.vip && !dead && (
                <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--accent-weak)] text-[var(--accent-strong)] font-bold shrink-0">
                  VIP
                </span>
              )}
              {dead && (
                <span
                  className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium shrink-0 flex items-center gap-1"
                  title={unavailable[failKey]}
                >
                  <Ban size={9} />
                  {tr("无版权", "Unavailable")}
                </span>
              )}
              {active && (
                <span className="shrink-0 inline-flex">
                  <span className={`eq-bars ${playing ? "" : "paused"}`}>
                    <i />
                    <i />
                    <i />
                  </span>
                </span>
              )}
            </div>
            <button
              className={`block text-left text-[12px] truncate mt-1 max-w-full transition-colors ${
                onMetaClick ? "hover:text-[var(--accent-strong)]" : ""
              } ${active ? "text-[var(--accent-strong)]" : "text-[var(--ink-3)]"}`}
              onClick={
                onMetaClick
                  ? (ev) => {
                      ev.stopPropagation();
                      onMetaClick(
                        "artist",
                        e.artist || tr("未知艺术家", "Unknown Artist"),
                        e.kind === "netease" || e.kind === "qq" || e.kind === "kugou"
                          ? e.kind
                          : undefined
                      );
                    }
                  : undefined
              }
              title={
                onMetaClick
                  ? tr(
                      `搜索：${e.artist || "未知艺术家"}`,
                      `Search: ${e.artist || "Unknown Artist"}`
                    )
                  : undefined
              }
            >
              {e.artist || tr("未知艺术家", "Unknown Artist")}
            </button>
          </div>
        </div>
        <button
          className={`block text-left text-[12.5px] truncate max-w-full transition-colors ${
            onMetaClick ? "hover:text-[var(--accent-strong)]" : ""
          } text-[var(--ink-3)]`}
          onClick={
            onMetaClick
              ? (ev) => {
                  ev.stopPropagation();
                  onMetaClick(
                    "album",
                    e.album || tr("未知专辑", "Unknown Album"),
                    e.kind === "netease" || e.kind === "qq" || e.kind === "kugou"
                      ? e.kind
                      : undefined
                  );
                }
              : undefined
          }
          title={
            onMetaClick
              ? tr(
                  `搜索：${e.album || "未知专辑"}`,
                  `Search: ${e.album || "Unknown Album"}`
                )
              : undefined
          }
        >
          {e.album || tr("未知专辑", "Unknown Album")}
        </button>
        <div className="flex items-center justify-end gap-2.5 min-w-0">
          <span className="text-[10px] px-1.5 py-[2px] rounded-md bg-[var(--shade)] text-[var(--ink-2)] font-semibold tracking-wider whitespace-nowrap shrink-0">
            {tr("在线", "Online")}
          </span>
          <span className="text-[12.5px] text-[var(--ink-2)] tabular-nums w-10 text-right shrink-0">
            {fmtTime(e.duration * 1000)}
          </span>
        </div>
        <div className="flex items-center justify-end gap-1 pr-1">
          <button
            className="btn-ghost w-8 h-8"
            onClick={(ev) => {
              ev.stopPropagation();
              toggleLikeOnline({
                kind: e.kind,
                id:
                  e.kind === "netease"
                    ? Number(e.onlineId)
                    : (e.onlineId ?? ""),
                name: e.title,
                artist: e.artist,
                album: e.album,
                cover: e.cover,
                durationMs: Math.round(e.duration * 1000),
                mediaMid: e.mediaMid,
                vip: e.vip,
              });
            }}
            title={
              savedOnline[`${e.kind}-${e.onlineId}`]
                ? tr("取消喜欢", "Unlike")
                : tr("喜欢", "Like")
            }
          >
            <Heart
              size={15}
              className={
                savedOnline[`${e.kind}-${e.onlineId}`]
                  ? "fill-[#e0533f] text-[#e0533f]"
                  : isSkeuo
                  ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                  : "text-[var(--ink-3)] opacity-0 group-hover:opacity-100"
              }
            />
          </button>
          {isSkeuo && (
            <button
              className="btn-ghost w-8 h-8"
              onClick={(ev) => {
                ev.stopPropagation();
                const item = entryToQueueItem(e);
                if (item) playNext(item);
              }}
              title={tr("下一首播放", "Play next")}
            >
              <Play size={14} className="text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors" />
            </button>
          )}
          <button
            className="btn-ghost w-8 h-8"
            onClick={(ev) => {
              ev.stopPropagation();
              const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
              // 与本地行一致：菜单右缘对齐按钮、顶边贴按钮下方
              setOnlineMenu({ x: r.right - 210, y: r.bottom + 4, entry: e });
            }}
            title={isSkeuo ? tr("更多选项", "More options") : undefined}
          >
            <MoreHorizontal
              size={16}
              className={
                isSkeuo
                  ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                  : "opacity-0 group-hover:opacity-100"
              }
            />
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {dragTooBig && (
        <div className="mx-3 mb-2 px-3 py-1.5 rounded-lg text-[11.5px] text-[var(--ink-2)] glass">
          {tr(
            `当前列表 ${rows.length} 首，超过 ${DRAG_MAX} 首暂不支持拖拽排序（已临时关闭，其它排序方式不受影响）`,
            `List has ${rows.length} tracks; drag reorder is disabled above ${DRAG_MAX} tracks (other sort modes still work)`
          )}
        </div>
      )}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={win.containerRef}
          onScroll={win.onScroll}
          className={`flex-1 min-h-0 overflow-y-auto ${inCard ? "px-2.5 pt-2.5 pb-12" : "px-5 pb-[62px]"}`}
        >
      {dragMode ? (
        // 拖拽模式：全量渲染（useDragList 直接按 container.children 顺序读写 DOM）
        rows.map(renderRow)
      ) : (
        // 窗口化：上下 spacer 撑起总高度，DOM 只有可视区 ± overscan 行
        <>
          <div style={{ height: win.start * ROW_H }} aria-hidden />
          {rows.slice(win.start, win.end).map(renderRow)}
          <div style={{ height: Math.max(0, rows.length - win.end) * ROW_H }} aria-hidden />
        </>
      )}
      </div>
      <LocateCurrentPill
        show={pill.show}
        onClick={pill.locate}
        className={`absolute ${inCard ? "bottom-[98px]" : "bottom-[70px]"} left-1/2 -translate-x-1/2`}
      />
      </div>

      {/* 在线条目右键菜单（Portal 到 body：fixed 定位的包含块必须是视口；
          留在 .glass 卡片内会被 backdrop-filter 变成相对卡片定位，
          导致菜单弹到远离按钮的位置） */}
      {onlineMenu &&
        createPortal(
          <div
            ref={menuRef}
            className={`fixed z-[75] w-[210px] glass-strong ${isLiquid ? "!rounded-2xl" : "rounded-xl"} p-1.5 shadow-2xl anim-menu`}
            style={{ left: menuX, top: menuY }}
            onMouseDown={(ev) => ev.stopPropagation()}
            onMouseLeave={() => setOnlineMenu(null)}
          >
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              // 不用对象身份 indexOf：菜单开着时后台扫描刷新列表会替换
              // 行对象，indexOf 得 -1 → Math.max(0,-1)=0 实际播了第一首。
              // 按 kind+onlineId 身份定位
              const idx = Math.max(
                0,
                onlineEntries.findIndex(
                  (x) =>
                    x.kind === onlineMenu.entry.kind &&
                    x.onlineId === onlineMenu.entry.onlineId
                )
              );
              playEntries(onlineEntries, idx);
              setOnlineMenu(null);
            }}
          >
            <Play size={13} /> {tr("播放", "Play")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              const item = entryToQueueItem(onlineMenu.entry);
              if (item) playNext(item);
              setOnlineMenu(null);
            }}
          >
            <Play size={13} /> {tr("下一首播放", "Play Next")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              const item = entryToQueueItem(onlineMenu.entry);
              if (item) addToQueue(item);
              setOnlineMenu(null);
            }}
          >
            <Play size={13} /> {tr("加入队列", "Add to Queue")}
          </button>
          <div className="my-1 mx-2 border-t border-[var(--line)]" />
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              downloadOnline({
                kind: onlineMenu.entry.kind,
                id:
                  onlineMenu.entry.kind === "netease"
                    ? Number(onlineMenu.entry.onlineId)
                    : (onlineMenu.entry.onlineId ?? ""),
                name: onlineMenu.entry.title,
                artist: onlineMenu.entry.artist,
                album: onlineMenu.entry.album,
                cover: onlineMenu.entry.cover,
                durationMs: Math.round(onlineMenu.entry.duration * 1000),
                mediaMid: onlineMenu.entry.mediaMid,
              });
              setOnlineMenu(null);
            }}
          >
            <Play size={13} /> {tr("下载到本地", "Download to Local")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              setPickerOnline(onlineMenu.entry);
              setOnlineMenu(null);
            }}
          >
            <ListMusic size={13} /> {tr("添加到播放列表…", "Add to Playlist…")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              toggleLikeOnline({
                kind: onlineMenu.entry.kind,
                id:
                  onlineMenu.entry.kind === "netease"
                    ? Number(onlineMenu.entry.onlineId)
                    : (onlineMenu.entry.onlineId ?? ""),
                name: onlineMenu.entry.title,
                artist: onlineMenu.entry.artist,
                album: onlineMenu.entry.album,
                cover: onlineMenu.entry.cover,
                durationMs: Math.round(onlineMenu.entry.duration * 1000),
                mediaMid: onlineMenu.entry.mediaMid,
                vip: onlineMenu.entry.vip,
              });
              setOnlineMenu(null);
            }}
          >
            <Play size={13} />{" "}
            {savedOnline[`${onlineMenu.entry.kind}-${onlineMenu.entry.onlineId}`]
              ? tr("取消喜欢", "Unlike")
              : tr("喜欢", "Like")}
          </button>
        </div>,
          document.body
        )}

      {/* 右键菜单（Portal 到 body，同上：脱离 .glass 祖保，fixed 才相对视口） */}
      {menu &&
        createPortal(
        <div
          ref={menuRef}
          className={`fixed z-[75] w-[210px] glass-strong ${isLiquid ? "!rounded-2xl" : "rounded-xl"} p-1.5 shadow-2xl anim-menu`}
          style={{ left: menuX, top: menuY }}
          onMouseDown={(ev) => ev.stopPropagation()}
          onMouseLeave={() => setMenu(null)}
        >
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              // 不用对象身份 indexOf：菜单开着时后台扫描刷新会替换行对象，
              // indexOf 得 -1 被 clamp 成 0 → 实际播放了第一首（在线菜单已修过同款）
              const idx = Math.max(
                0,
                tracks.findIndex((x) => x.id === menu.track.id)
              );
              playTracks(tracks, idx);
              setMenu(null);
            }}
          >
            <Play size={13} /> {tr("播放", "Play")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              playNext({ kind: "track", id: menu.track.id });
              setMenu(null);
            }}
          >
            <Play size={13} /> {tr("下一首播放", "Play Next")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              addToQueue({ kind: "track", id: menu.track.id });
              setMenu(null);
            }}
          >
            <Play size={13} /> {tr("加入队列", "Add to Queue")}
          </button>
          <div className="my-1 mx-2 border-t border-[var(--line)]" />
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              setPickerFor(menu.track);
              setMenu(null);
            }}
          >
            <ListMusic size={13} /> {tr("添加到播放列表…", "Add to Playlist…")}
          </button>
          <button
            className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
            onClick={() => {
              setEditingTags(menu.track);
              setMenu(null);
            }}
          >
            <Tag size={13} /> {tr("编辑标签信息…", "Edit Tags…")}
          </button>
          {onDeleteTrack && (
            <>
              <div className="my-1 mx-2 border-t border-[var(--line)]" />
              <button
                className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[#e0533f] hover:bg-[#e0533f]/10 text-left transition-colors"
                onClick={() => {
                  const target = menu.track;
                  setMenu(null);
                  onDeleteTrack(target);
                }}
              >
                <Trash2 size={13} /> {tr("从硬盘删除", "Delete from Disk")}
              </button>
            </>
          )}
        </div>,
        document.body
      )}

      {/* 在线条目添加到播放列表弹窗 */}
      <Modal
        open={!!pickerOnline}
        onClose={() => setPickerOnline(null)}
        title={tr("添加到播放列表", "Add to Playlist")}
        width={380}
      >
        <div className="flex flex-col gap-1.5 max-h-[260px] overflow-y-auto">
          {playlists.map((p) => (
            <button
              key={p.id}
              className="h-10 px-3 rounded-lg text-left text-[13px] text-[var(--ink)] hover:bg-[var(--shade)] flex items-center justify-between transition-colors"
              onClick={async () => {
                if (pickerOnline)
                  await useStore
                    .getState()
                    .addOnlineToPlaylist(p.id, {
                      kind: pickerOnline.kind,
                      id: pickerOnline.onlineId ?? "",
                      name: pickerOnline.title,
                      artist: pickerOnline.artist,
                      album: pickerOnline.album,
                      cover: pickerOnline.cover,
                      durationMs: Math.round(pickerOnline.duration * 1000),
                      mediaMid: pickerOnline.mediaMid ?? "",
                      vip: pickerOnline.vip ?? false,
                    });
                setPickerOnline(null);
              }}
            >
              <span className="truncate">{p.name}</span>
              <span className="text-[11px] text-[var(--ink-2)]">
                {tr(
                  `${p.entryCount ?? p.entries.length} 首`,
                  `${p.entryCount ?? p.entries.length} ${(p.entryCount ?? p.entries.length) === 1 ? "track" : "tracks"}`
                )}
              </span>
            </button>
          ))}
          {!playlists.length && (
            <div className="text-[12.5px] text-[var(--ink-2)] py-2">
              {tr("还没有播放列表，请先在侧边栏创建", "No playlists yet. Create one in the sidebar first.")}
            </div>
          )}
        </div>
        <div className="flex justify-end mt-2">
          <button className="btn-secondary" onClick={() => setPickerOnline(null)}>
            {tr("关闭", "Close")}
          </button>
        </div>
      </Modal>

      {/* 添加到播放列表弹窗 */}
      <Modal
        open={!!pickerFor}
        onClose={() => setPickerFor(null)}
        title={tr("添加到播放列表", "Add to Playlist")}
        width={380}
      >
        <div className="flex flex-col gap-1.5 max-h-[260px] overflow-y-auto">
          {playlists.map((p) => (
            <button
              key={p.id}
              className="h-10 px-3 rounded-lg text-left text-[13px] text-[var(--ink)] hover:bg-[var(--shade)] flex items-center justify-between transition-colors"
              onClick={async () => {
                if (pickerFor) await useStore.getState().addToPlaylist(p.id, pickerFor.id);
                setPickerFor(null);
              }}
            >
              <span className="truncate">{p.name}</span>
              <span className="text-[11px] text-[var(--ink-2)]">
                {tr(
                  `${p.entryCount ?? p.entries.length} 首`,
                  `${p.entryCount ?? p.entries.length} ${(p.entryCount ?? p.entries.length) === 1 ? "track" : "tracks"}`
                )}
              </span>
            </button>
          ))}
          {!playlists.length && (
            <div className="text-[12.5px] text-[var(--ink-2)] py-2">
              {tr("还没有播放列表，在下方创建", "No playlists yet. Create one below.")}
            </div>
          )}
        </div>
        <div className="flex gap-2 mt-3">
          <input
            type="text"
            value={newPlName}
            onChange={(e) => setNewPlName(e.target.value)}
            placeholder={tr("新播放列表名称", "New playlist name")}
            className={
              isLiquid
                ? "flex-1 h-9 rounded-xl liquid-input px-3 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none"
                : "flex-1 h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] px-3 text-[13px] focus:border-[var(--line)] outline-none"
            }
          />
          <button
            className="btn-secondary"
            onClick={async () => {
              if (!newPlName.trim() || !pickerFor) return;
              const pid = await createPlaylist(newPlName.trim());
              if (pid >= 0) await useStore.getState().addToPlaylist(pid, pickerFor.id);
              setNewPlName("");
              setPickerFor(null);
            }}
          >
            {tr("创建并添加", "Create & Add")}
          </button>
        </div>
      </Modal>

      {editingTags && (
        <Suspense fallback={null}>
          <TagEditorModal track={editingTags} onClose={() => setEditingTags(null)} />
        </Suspense>
      )}
    </>
  );
}
