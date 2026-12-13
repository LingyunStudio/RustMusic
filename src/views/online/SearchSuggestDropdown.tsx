import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Disc3,
  History,
  ListMusic,
  Loader2,
  Music2,
  Search,
  Trash2,
  User,
  X,
} from "lucide-react";
import { api } from "../../api";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import type { OnlineSource, OnlineSuggestItem } from "../../types";
import CoverImg from "../../components/CoverImg";

const SUGGEST_CACHE_TTL_MS = 5 * 60 * 1000;
const SUGGEST_CACHE_MAX = 120;
const suggestCache = new Map<string, { at: number; items: OnlineSuggestItem[] }>();

function getCachedSuggest(key: string): OnlineSuggestItem[] | null {
  const hit = suggestCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > SUGGEST_CACHE_TTL_MS) {
    suggestCache.delete(key);
    return null;
  }
  suggestCache.delete(key);
  suggestCache.set(key, hit);
  return hit.items;
}

function setCachedSuggest(key: string, items: OnlineSuggestItem[]) {
  suggestCache.set(key, { at: Date.now(), items });
  while (suggestCache.size > SUGGEST_CACHE_MAX) {
    const oldest = suggestCache.keys().next().value;
    if (oldest !== undefined) suggestCache.delete(oldest);
    else break;
  }
}

export interface SearchSuggestHandle {
  /** 返回 true 表示已消费按键（↑/↓/Enter/Escape） */
  handleKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => boolean;
}

interface Props {
  source: OnlineSource;
  keyword: string;
  open: boolean;
  composing: boolean;
  anchorRef: React.RefObject<HTMLDivElement | null>;
  history: string[];
  onClose: () => void;
  onSelectKeyword: (kw: string) => void;
  onSelectItem: (item: OnlineSuggestItem) => void;
  onRemoveHistory: (kw: string) => void;
  onClearHistory: () => void;
  handleRef: React.MutableRefObject<SearchSuggestHandle | null>;
}

/** 高亮匹配子串 */
function HighlightText({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <span className="text-[var(--accent-strong)] font-semibold">
        {text.slice(idx, idx + q.length)}
      </span>
      {text.slice(idx + q.length)}
    </>
  );
}

export function SearchSuggestDropdown({
  source,
  keyword,
  open,
  composing,
  anchorRef,
  history,
  onClose,
  onSelectKeyword,
  onSelectItem,
  onRemoveHistory,
  onClearHistory,
  handleRef,
}: Props) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const [items, setItems] = useState<OnlineSuggestItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const genRef = useRef(0);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const trimmed = keyword.trim();
  const isHistoryMode = trimmed.length === 0;

  // 同步面板位置到输入框正下方（Portal 到 document.body，避免被 ViewShell overflow-hidden 裁剪）
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    let raf = 0;
    const sync = () => {
      const el = anchorRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const width = Math.max(260, Math.min(r.width, window.innerWidth - 24));
      const left = Math.max(12, Math.min(r.left, window.innerWidth - width - 12));
      const top = Math.min(r.bottom + 6, window.innerHeight - 80);
      setPos({ top, left, width });
    };
    const onMove = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(sync);
    };
    sync();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, anchorRef]);

  // 点击面板与输入框外部时关闭
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [open, anchorRef, onClose]);

  // 防抖拉取三源联想词（220ms，IME 组词期间跳过，单调代次号防乱序覆盖）
  useEffect(() => {
    if (!open || composing) return;
    if (!trimmed) {
      genRef.current += 1;
      setItems([]);
      setLoading(false);
      setActiveIdx(-1);
      return;
    }
    const cacheKey = `${source}:${trimmed.toLowerCase()}`;
    const cached = getCachedSuggest(cacheKey);
    if (cached) {
      setItems(cached);
      setLoading(false);
      setActiveIdx(-1);
      return;
    }
    const myGen = ++genRef.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      const fetcher =
        source === "netease"
          ? api.neteaseSearchSuggest(trimmed)
          : source === "qq"
            ? api.qqSearchSuggest(trimmed)
            : api.kugouSearchSuggest(trimmed);
      fetcher
        .then((res) => {
          if (myGen !== genRef.current) return;
          const list = Array.isArray(res?.items) ? res.items : [];
          setCachedSuggest(cacheKey, list);
          setItems(list);
          setActiveIdx(-1);
        })
        .catch(() => {
          if (myGen === genRef.current) setItems([]);
        })
        .finally(() => {
          if (myGen === genRef.current) setLoading(false);
        });
    }, 220);
    return () => {
      window.clearTimeout(timer);
    };
  }, [source, trimmed, open, composing]);

  const navigableCount = isHistoryMode ? history.length : items.length;

  useEffect(() => {
    if (activeIdx >= navigableCount) setActiveIdx(-1);
  }, [activeIdx, navigableCount]);

  // 暴露给输入框的键盘导航钩子
  handleRef.current = useMemo<SearchSuggestHandle>(
    () => ({
      handleKeyDown(e) {
        if (!open) return false;
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
          return true;
        }
        if (e.key === "ArrowDown") {
          if (navigableCount <= 0) return false;
          e.preventDefault();
          setActiveIdx((i) => (i + 1) % navigableCount);
          return true;
        }
        if (e.key === "ArrowUp") {
          if (navigableCount <= 0) return false;
          e.preventDefault();
          setActiveIdx((i) => (i <= 0 ? navigableCount - 1 : i - 1));
          return true;
        }
        if (e.key === "Enter" && activeIdx >= 0 && activeIdx < navigableCount) {
          e.preventDefault();
          if (isHistoryMode) {
            onSelectKeyword(history[activeIdx]);
          } else {
            onSelectItem(items[activeIdx]);
          }
          return true;
        }
        return false;
      },
    }),
    [open, navigableCount, activeIdx, isHistoryMode, history, items, onClose, onSelectKeyword, onSelectItem]
  );

  if (!open || !pos) return null;
  if (isHistoryMode && history.length === 0) return null;
  if (!isHistoryMode && !loading && items.length === 0) return null;

  const badgeOf = (kind: OnlineSuggestItem["kind"]) => {
    switch (kind) {
      case "song":
        return { icon: <Music2 size={13} />, label: tr("单曲", "Song") };
      case "artist":
        return { icon: <User size={13} />, label: tr("歌手", "Artist") };
      case "album":
        return { icon: <Disc3 size={13} />, label: tr("专辑", "Album") };
      case "playlist":
        return { icon: <ListMusic size={13} />, label: tr("歌单", "Playlist") };
      default:
        return { icon: <Search size={13} />, label: tr("搜索", "Search") };
    }
  };

  return createPortal(
    <div
      ref={panelRef}
      role="listbox"
      className={`fixed z-[120] overflow-hidden shadow-2xl anim-menu ${
        isLiquid ? "liquid-card !rounded-2xl" : "glass-strong rounded-2xl"
      }`}
      style={{
        top: pos.top,
        left: pos.left,
        width: pos.width,
        maxHeight: Math.min(380, Math.max(180, window.innerHeight - pos.top - 24)),
      }}
      onMouseDown={(e) => {
        // 阻止 mousedown 抢走输入框焦点导致 onBlur 提前关掉面板
        e.preventDefault();
      }}
    >
      <div className="overflow-y-auto max-h-[inherit] py-1.5">
        {isHistoryMode ? (
          <>
            <div className="flex items-center justify-between px-3.5 py-1.5 text-[11px] text-[var(--ink-3)]">
              <span className="inline-flex items-center gap-1.5">
                <History size={12} />
                {tr("最近搜索", "Recent Searches")}
              </span>
              <button
                type="button"
                onClick={onClearHistory}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors cursor-pointer"
              >
                <Trash2 size={11} />
                {tr("清空", "Clear")}
              </button>
            </div>
            {history.map((h, idx) => (
              <div
                key={h}
                role="option"
                aria-selected={activeIdx === idx}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => onSelectKeyword(h)}
                className={`group flex items-center justify-between gap-2 px-3.5 py-2 text-[12.5px] cursor-pointer transition-colors ${
                  activeIdx === idx
                    ? "bg-[var(--shade-hover)] text-[var(--ink)]"
                    : "text-[var(--ink-2)] hover:bg-[var(--shade-hover)] hover:text-[var(--ink)]"
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <History size={13} className="shrink-0 text-[var(--ink-3)]" />
                  <span className="truncate">{h}</span>
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveHistory(h);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade)] transition-all cursor-pointer"
                  title={tr("移除", "Remove")}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </>
        ) : (
          <>
            <div className="flex items-center justify-between px-3.5 py-1.5 text-[11px] text-[var(--ink-3)]">
              <span>{tr("搜索建议", "Suggestions")}</span>
              {loading && <Loader2 size={12} className="animate-spin text-[var(--accent)]" />}
            </div>
            {items.map((item, idx) => {
              const badge = badgeOf(item.kind);
              const isDirectEntity =
                (item.kind === "artist" || item.kind === "album" || item.kind === "playlist") &&
                !!item.id;
              return (
                <button
                  key={`${item.kind}-${item.id || item.text}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={activeIdx === idx}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => onSelectItem(item)}
                  className={`w-full text-left flex items-center gap-2.5 px-3.5 py-2 text-[12.5px] cursor-pointer transition-colors ${
                    activeIdx === idx
                      ? "bg-[var(--shade-hover)] text-[var(--ink)]"
                      : "text-[var(--ink-2)] hover:bg-[var(--shade-hover)] hover:text-[var(--ink)]"
                  }`}
                >
                  {item.cover ? (
                    <CoverImg
                      src={item.cover}
                      seed={item.text}
                      small
                      iconSize={12}
                      className={`w-7 h-7 shrink-0 ${
                        item.kind === "artist" ? "rounded-full" : "rounded-md"
                      }`}
                    />
                  ) : (
                    <span className="w-6 h-6 shrink-0 rounded-md flex items-center justify-center text-[var(--ink-3)] bg-[var(--shade)]/70">
                      {badge.icon}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[var(--ink)] leading-snug">
                      <HighlightText text={item.text} query={trimmed} />
                    </div>
                    {item.subtitle && (
                      <div className="truncate text-[11px] text-[var(--ink-3)] leading-tight mt-0.5">
                        {item.subtitle}
                      </div>
                    )}
                  </div>
                  <span
                    className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded-md ${
                      isDirectEntity
                        ? "bg-[var(--accent)]/15 text-[var(--accent-strong)]"
                        : "bg-[var(--shade)] text-[var(--ink-3)]"
                    }`}
                  >
                    {badge.label}
                  </span>
                </button>
              );
            })}
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
