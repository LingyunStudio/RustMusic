import { useEffect, useMemo, useRef, useState } from "react";
import { MenuSurface } from "./MenuSurface";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Library,
  ListMusic,
  ListPlus,
  Play,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import { clampMenuPos } from "../utils";
import type { LibraryFolderNode } from "../utils/libraryFolders";

const RAIL_WIDTH_STORAGE = "rustmusic.libraryFolderRailWidth";
const RAIL_COLLAPSED_STORAGE = "rustmusic.libraryFolderCollapsed";
const DEFAULT_RAIL_WIDTH = 216;
const MIN_RAIL_WIDTH = 172;
const MAX_RAIL_WIDTH = 560;

function loadRailWidth(): number {
  try {
    const raw = Number(localStorage.getItem(RAIL_WIDTH_STORAGE));
    if (Number.isFinite(raw) && raw >= MIN_RAIL_WIDTH && raw <= MAX_RAIL_WIDTH) {
      return Math.round(raw);
    }
  } catch {}
  return DEFAULT_RAIL_WIDTH;
}

function saveRailWidth(w: number) {
  try {
    localStorage.setItem(RAIL_WIDTH_STORAGE, String(Math.round(w)));
  } catch {}
}

function loadCollapsedSet(selectedKey: string | null): Set<string> {
  const set = new Set<string>();
  try {
    const raw = localStorage.getItem(RAIL_COLLAPSED_STORAGE);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item !== "string" || !item) continue;
          // 若当前记忆的选中目录位于某父目录下，初始化时自动展开其祖先，避免选中项被隐藏
          if (selectedKey) {
            const prefix = item.endsWith("/") ? item : `${item}/`;
            if (selectedKey.startsWith(prefix)) continue;
          }
          set.add(item);
        }
      }
    }
  } catch {}
  return set;
}

function saveCollapsedSet(set: Set<string>) {
  try {
    if (set.size === 0) localStorage.removeItem(RAIL_COLLAPSED_STORAGE);
    else localStorage.setItem(RAIL_COLLAPSED_STORAGE, JSON.stringify(Array.from(set)));
  } catch {}
}

interface LibraryFolderRailProps {
  roots: LibraryFolderNode[];
  totalTracks: number;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onPlayFolder: (node: LibraryFolderNode) => void;
}

/**
 * 资料库左侧目录分类栏：
 * - 自动呈现音乐根目录下的各级子目录，便于按本地整理习惯筛选；
 * - 支持一键将任意自定义目录添加到侧边栏“播放列表”区（实时同步目录曲目）；
 * - 深度适配三套皮肤（standard / liquid / skeuo）的明暗双色材质语言。
 */
export default function LibraryFolderRail({
  roots,
  totalTracks,
  selectedKey,
  onSelect,
  onPlayFolder,
}: LibraryFolderRailProps) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isSkeuo = uiTheme === "skeuo";
  const isLiquid = uiTheme === "liquid";
  const isSheep = uiTheme === "sheep";

  const pinnedFolders = useStore((s) => s.pinnedFolders);
  const pinFolderToPlaylists = useStore((s) => s.pinFolderToPlaylists);
  const unpinFolderFromPlaylists = useStore((s) => s.unpinFolderFromPlaylists);
  const convertFolderToPlaylist = useStore((s) => s.convertFolderToPlaylist);
  const toast = useStore((s) => s.toast);

  const pinnedSet = useMemo(
    () => new Set(pinnedFolders.map((f) => f.key)),
    [pinnedFolders]
  );

  // 默认全部展开，仅记录被用户折叠的节点键（持久化，切页/重启不丢失）
  const [collapsed, setCollapsed] = useState<Set<string>>(() =>
    loadCollapsedSet(selectedKey)
  );
  const [railWidth, setRailWidth] = useState<number>(() => loadRailWidth());
  const [dragging, setDragging] = useState(false);
  const asideRef = useRef<HTMLElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    node: LibraryFolderNode;
  } | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  // 当选中目录切换（或扫描完成后记忆目录重新命中）时，自动展开其被折叠的祖先目录
  useEffect(() => {
    if (!selectedKey) return;
    setCollapsed((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        const prefix = k.endsWith("/") ? k : `${k}/`;
        if (selectedKey.startsWith(prefix)) {
          changed = true;
        } else {
          next.add(k);
        }
      }
      if (!changed) return prev;
      saveCollapsedSet(next);
      return next;
    });
  }, [selectedKey]);

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      saveCollapsedSet(next);
      return next;
    });
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const aside = asideRef.current;
    if (!aside) return;
    e.preventDefault();
    e.stopPropagation();

    dragCleanupRef.current?.();

    const startX = e.clientX;
    const startW = aside.getBoundingClientRect().width;
    const parentW = aside.parentElement?.clientWidth ?? 0;
    const dynamicMax =
      parentW > 0
        ? Math.min(MAX_RAIL_WIDTH, Math.max(MIN_RAIL_WIDTH, Math.floor(parentW * 0.55)))
        : MAX_RAIL_WIDTH;
    let latestW = Math.round(Math.max(MIN_RAIL_WIDTH, Math.min(dynamicMax, startW)));

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    setDragging(true);

    const onMove = (ev: PointerEvent) => {
      const next = Math.round(
        Math.max(MIN_RAIL_WIDTH, Math.min(dynamicMax, startW + (ev.clientX - startX)))
      );
      latestW = next;
      if (asideRef.current) {
        asideRef.current.style.width = `${next}px`;
      }
    };

    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      dragCleanupRef.current = null;
      setDragging(false);
      setRailWidth(latestW);
      saveRailWidth(latestW);
    };

    dragCleanupRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      dragCleanupRef.current = null;
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
  };

  const resetWidth = () => {
    if (asideRef.current) {
      asideRef.current.style.width = `${DEFAULT_RAIL_WIDTH}px`;
    }
    setRailWidth(DEFAULT_RAIL_WIDTH);
    saveRailWidth(DEFAULT_RAIL_WIDTH);
  };

  // 单根目录且存在子目录时，将根目录作为柔和分组标题并在下方直接展示其子目录（零多余缩进）；
  // 多根目录时每棵目录树完整呈现，方便跨目录切换
  const singleRootWithChildren = roots.length === 1 && roots[0].children.length > 0;

  const railClass = isSkeuo
    ? "relative shrink-0 flex flex-col min-h-0 border-r border-[var(--sk-divider)] shadow-[inset_-1px_0_0_var(--sk-divider-hi)] bg-[var(--shade)]"
    : isLiquid
      ? "relative shrink-0 flex flex-col min-h-0 border-r border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)]"
      : isSheep
        ? "sheep-rail relative shrink-0 flex flex-col min-h-0"
        : "relative shrink-0 flex flex-col min-h-0 border-r border-[var(--line)] bg-[var(--shade)]/40";

  const renderBadge = (count: number, active: boolean) => {
    if (isSkeuo) {
      return (
        <span className="ml-auto text-[10.5px] px-1.5 py-0.5 rounded-full bg-[var(--sk-groove-bg)] border border-[var(--sk-groove-border)] text-[var(--ink-2)] tabular-nums shadow-[var(--sk-groove-shadow)] shrink-0">
          {count}
        </span>
      );
    }
    if (isLiquid) {
      return (
        <span
          className={`ml-auto text-[10.5px] px-1.5 py-0.5 rounded-full font-medium tabular-nums shrink-0 ${
            active
              ? "bg-[var(--accent)] text-[var(--accent-on)]"
              : "bg-[var(--shade-strong)] text-[var(--ink-3)]"
          }`}
        >
          {count}
        </span>
      );
    }
    return (
      <span
        className={`ml-auto text-[11px] tabular-nums shrink-0 ${
          active ? "text-[var(--accent-strong)] font-medium" : "text-[var(--ink-3)]"
        }`}
      >
        {count}
      </span>
    );
  };

  const rowStyle = (active: boolean) => {
    if (isSkeuo) {
      return active
        ? {
            background: "var(--sk-pressed-bg)",
            border: "1px solid var(--sk-pressed-border)",
            boxShadow: "var(--sk-pressed-shadow)",
          }
        : { border: "1px solid transparent" };
    }
    if (isLiquid) {
      return active ? { background: "var(--accent-weak)" } : undefined;
    }
    return active
      ? { background: "var(--accent-weak)", border: "1px solid transparent" }
      : { border: "1px solid transparent" };
  };

  const rowBaseClass = (active: boolean) =>
    isSkeuo
      ? `group relative h-8.5 pr-1.5 rounded-lg flex items-center gap-1.5 text-[12.5px] transition-all cursor-pointer select-none ${
          active
            ? "text-[var(--ink)] font-semibold"
            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--sk-row-hover-bg)]"
        }`
      : isLiquid
        ? `group relative h-9 pr-2 rounded-xl flex items-center gap-1.5 text-[12.5px] transition-all cursor-pointer select-none ${
            active
              ? "text-[var(--ink)] font-semibold"
              : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
          }`
        : `group relative h-8.5 pr-2 rounded-lg flex items-center gap-1.5 text-[12.5px] transition-all cursor-pointer select-none ${
            active
              ? "text-[var(--accent-strong)] font-medium"
              : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
          }`;

  const renderIndicator = (active: boolean) => {
    if (!active) return null;
    if (isSkeuo) {
      return (
        <span
          className="absolute left-1 top-1/2 -translate-y-1/2 w-[3px] h-3.5 rounded-full"
          style={{
            background: "var(--accent)",
            boxShadow: "0 0 8px var(--accent-soft)",
          }}
        />
      );
    }
    if (isLiquid) {
      return (
        <span
          className="absolute left-1 top-1/2 -translate-y-1/2 w-1 h-3.5 rounded-full"
          style={{ background: "var(--accent)" }}
        />
      );
    }
    return (
      <span
        className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full"
        style={{ background: "var(--accent)" }}
      />
    );
  };

  const renderNode = (node: LibraryFolderNode, depth: number) => {
    const active = selectedKey === node.key;
    const hasKids = node.children.length > 0;
    const isCollapsed = collapsed.has(node.key);
    const isPinned = pinnedSet.has(node.key);
    const indentPx = 8 + Math.min(depth, 4) * 14;

    return (
      <div key={node.key}>
        <div
          role="button"
          tabIndex={-1}
          title={node.fullPath}
          onClick={() => onSelect(node.key)}
          onContextMenu={(ev) => {
            ev.preventDefault();
            setCtxMenu({ x: ev.clientX, y: ev.clientY, node });
          }}
          className={rowBaseClass(active)}
          style={{ ...rowStyle(active), paddingLeft: indentPx }}
        >
          {renderIndicator(active)}

          {hasKids ? (
            <button
              type="button"
              className="w-4 h-4 rounded flex items-center justify-center text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0"
              onClick={(e) => {
                e.stopPropagation();
                toggleCollapse(node.key);
              }}
              title={isCollapsed ? tr("展开子目录", "Expand") : tr("折叠子目录", "Collapse")}
            >
              {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}

          {active ? (
            <FolderOpen
              size={14}
              className={`shrink-0 ${
                isSkeuo || isLiquid ? "text-[var(--accent-strong)]" : "text-[var(--accent)]"
              }`}
            />
          ) : (
            <Folder size={14} className="shrink-0 text-[var(--ink-3)]" />
          )}

          <span className="truncate flex-1 min-w-0">{node.name}</span>

          {/* 悬停快速固定到侧边栏播放列表区（已添加则常显勾选徽标） */}
          <button
            type="button"
            className={`w-5 h-5 rounded flex items-center justify-center shrink-0 transition-opacity ${
              isPinned
                ? "text-[var(--accent-strong)] opacity-90 hover:opacity-100"
                : "text-[var(--ink-3)] hover:text-[var(--ink)] opacity-0 group-hover:opacity-100"
            }`}
            title={
              isPinned
                ? tr("已在播放列表区（点击移出）", "Pinned in Playlists (click to remove)")
                : tr("添加到播放列表区", "Add folder to Playlists")
            }
            onClick={(e) => {
              e.stopPropagation();
              if (isPinned) unpinFolderFromPlaylists(node.key);
              else pinFolderToPlaylists(node.fullPath, node.name);
            }}
          >
            {isPinned ? <Check size={12} strokeWidth={2.6} /> : <ListPlus size={12} />}
          </button>

          {renderBadge(node.totalCount, active)}
        </div>

        {hasKids && !isCollapsed && (
          <div className="flex flex-col gap-0.5 mt-0.5">
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      ref={asideRef}
      className={railClass}
      style={{ width: railWidth, maxWidth: "55%" }}
    >
      <div className="p-2.5 flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col gap-1">
        {/* 全部歌曲入口 */}
        <button
          type="button"
          onClick={() => onSelect(null)}
          className={rowBaseClass(selectedKey === null)}
          style={{ ...rowStyle(selectedKey === null), paddingLeft: 10 }}
        >
          {renderIndicator(selectedKey === null)}
          <Library
            size={14}
            className={`shrink-0 ${
              selectedKey === null
                ? isSkeuo || isLiquid
                  ? "text-[var(--accent-strong)]"
                  : "text-[var(--accent)]"
                : "text-[var(--ink-3)]"
            }`}
          />
          <span className="truncate flex-1 text-left">{tr("全部歌曲", "All Tracks")}</span>
          {renderBadge(totalTracks, selectedKey === null)}
        </button>

        {/* 分割与分组标题 */}
        <div
          className={`mt-2 mb-1 px-2 pt-2 flex items-center justify-between gap-1.5 ${
            isSkeuo
              ? "border-t border-[var(--sk-divider)] shadow-[0_-1px_0_var(--sk-divider-hi)]"
              : "border-t border-[var(--line)]"
          }`}
        >
          <span className="text-[10px] font-semibold tracking-[0.16em] text-[var(--ink-3)] uppercase truncate min-w-0">
            {tr("本地目录分类", "FOLDERS")}
          </span>
          <span className="text-[10px] text-[var(--ink-3)] shrink-0" title={tr("点击目录右侧 + 可固定到侧边栏播放列表区", "Click + on a folder to pin it to Playlists")}>
            {tr("右键可管理", "Right-click")}
          </span>
        </div>

        {/* 目录树 */}
        <div className="flex flex-col gap-0.5">
          {singleRootWithChildren ? (
            <>
              {/* 单根目录：若根目录自身有零散歌曲（或当前正选中根目录）则保留根目录项，否则直接平铺子目录减少视觉冗余 */}
              {(roots[0].directCount > 0 || selectedKey === roots[0].key) &&
                renderNode({ ...roots[0], children: [] }, 0)}
              {roots[0].children.map((child) => renderNode(child, 0))}
            </>
          ) : (
            roots.map((root) => renderNode(root, 0))
          )}
        </div>
      </div>

      {/* 右侧可拖动调宽手柄（8px 易命中热区，双击恢复默认宽度） */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={tr("调整目录栏宽度", "Resize folder rail")}
        title={tr(
          "拖动调整目录栏宽度（双击恢复默认）",
          "Drag to resize folder rail (double-click to reset)"
        )}
        onPointerDown={startResize}
        onDoubleClick={resetWidth}
        className="absolute top-0 right-0 bottom-0 w-2 translate-x-1/2 z-20 cursor-col-resize group/resize select-none touch-none flex items-center justify-center"
      >
        <span
          className={`w-[2px] h-full transition-opacity duration-150 ${
            dragging
              ? "bg-[var(--accent)] opacity-90"
              : "bg-[var(--accent)] opacity-0 group-hover/resize:opacity-60"
          }`}
        />
      </div>

      {/* 目录右键菜单 */}
      {ctxMenu &&
        createPortal(
          <MenuSurface
            className={`fixed z-[75] w-[178px] glass-strong ${
              isLiquid ? "!rounded-2xl" : "rounded-xl"
            } p-1.5 shadow-2xl anim-menu border border-[var(--line)]`}
            style={(() => {
              const p = clampMenuPos(ctxMenu.x, ctxMenu.y, 178, 170);
              return { left: p.x, top: p.y };
            })()}
            onMouseDown={(ev) => ev.stopPropagation()}
            onDismiss={() => setCtxMenu(null)}
          >
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                onPlayFolder(ctxMenu.node);
                setCtxMenu(null);
              }}
            >
              <Play size={13} className="text-[var(--ink-3)]" />
              {tr("播放此目录", "Play Folder")}
            </button>
            {pinnedSet.has(ctxMenu.node.key) ? (
              <button
                className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] text-[#e0533f] hover:bg-[var(--shade-strong)] text-left"
                onClick={() => {
                  unpinFolderFromPlaylists(ctxMenu.node.key);
                  setCtxMenu(null);
                }}
              >
                <Trash2 size={13} />
                {tr("移出播放列表区", "Remove from Playlists")}
              </button>
            ) : (
              <button
                className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
                onClick={() => {
                  pinFolderToPlaylists(ctxMenu.node.fullPath, ctxMenu.node.name);
                  setCtxMenu(null);
                }}
              >
                <ListPlus size={13} className="text-[var(--ink-3)]" />
                {tr("添加到播放列表区", "Add to Playlists")}
              </button>
            )}
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                void convertFolderToPlaylist(ctxMenu.node.fullPath, ctxMenu.node.name);
                setCtxMenu(null);
              }}
            >
              <ListMusic size={13} className="text-[var(--ink-3)]" />
              {tr("另存为普通歌单", "Save as Playlist")}
            </button>
            <div className="my-1 border-t border-[var(--line)]" />
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                api.openFolder(ctxMenu.node.fullPath).catch((e) => toast(String(e), "error"));
                setCtxMenu(null);
              }}
            >
              <FolderOpen size={13} className="text-[var(--ink-3)]" />
              {tr("打开所在目录", "Open Folder")}
            </button>
          </MenuSurface>,
          document.body
        )}
    </aside>
  );
}
