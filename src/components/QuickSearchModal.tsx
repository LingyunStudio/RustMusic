import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useListHighlight } from "../hooks/useListHighlight";
import {
  CornerDownLeft,
  ListMusic,
  ListPlus,
  Loader2,
  Play,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import { fmtTime, matchSearch } from "../utils";
import CoverImg from "./CoverImg";
import type { BiliSpaceItem, KgSong, NeteaseTrack, Playlist, QqSong, TrackMeta } from "../types";

type TabKey = "all" | "local" | "playlists" | "netease" | "qq" | "kugou" | "bilibili";

type QuickItem =
  | { kind: "local"; key: string; track: TrackMeta; title: string; sub: string; cover?: string; durMs: number }
  | { kind: "playlist"; key: string; pl: Playlist; title: string; sub: string; cover?: string; durMs: number }
  | { kind: "netease"; key: string; song: NeteaseTrack; title: string; sub: string; cover?: string; durMs: number }
  | { kind: "qq"; key: string; song: QqSong; title: string; sub: string; cover?: string; durMs: number }
  | { kind: "kugou"; key: string; song: KgSong; title: string; sub: string; cover?: string; durMs: number }
  | { kind: "bilibili"; key: string; item: BiliSpaceItem; title: string; sub: string; cover?: string; durMs: number };

interface QuickSearchModalProps {
  open: boolean;
  onClose: () => void;
}

export default function QuickSearchModal({ open, onClose }: QuickSearchModalProps) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const tracks = useStore((s) => s.tracks);
  const playlists = useStore((s) => s.playlists);

  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<TabKey>("all");
  const [loadingOnline, setLoadingOnline] = useState(false);
  const [onlineRes, setOnlineRes] = useState<{
    netease: NeteaseTrack[];
    qq: QqSong[];
    kugou: KgSong[];
    bilibili: BiliSpaceItem[];
  }>({ netease: [], qq: [], kugou: [], bilibili: [] });

  const inputRef = useRef<HTMLInputElement>(null);
  const reqGenRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // 本地曲库与歌单即时过滤（0ms 响应）
  const localMatches = useMemo<QuickItem[]>(() => {
    const q = query.trim();
    if (!q) {
      return tracks
        .filter((t) => !t.missing && t.lastPlayed > 0)
        .sort((a, b) => b.lastPlayed - a.lastPlayed)
        .slice(0, 6)
        .map((t) => ({
          kind: "local" as const,
          key: `local:${t.id}`,
          track: t,
          title: t.title,
          sub: `${t.artist || tr("未知艺术家", "Unknown")}${t.album ? ` · ${t.album}` : ""}`,
          cover: t.cover,
          durMs: Math.round(t.duration * 1000),
        }));
    }
    const out: QuickItem[] = [];
    for (const t of tracks) {
      if (t.missing) continue;
      if (matchSearch(t, q)) {
        out.push({
          kind: "local",
          key: `local:${t.id}`,
          track: t,
          title: t.title,
          sub: `${t.artist || tr("未知艺术家", "Unknown")}${t.album ? ` · ${t.album}` : ""}`,
          cover: t.cover,
          durMs: Math.round(t.duration * 1000),
        });
        if (out.length >= 12) break;
      }
    }
    return out;
  }, [tracks, query, tr]);

  const playlistMatches = useMemo<QuickItem[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return playlists
      .filter((p) => p.name.toLowerCase().includes(q))
      .slice(0, 6)
      .map((p) => ({
        kind: "playlist" as const,
        key: `pl:${p.id}`,
        pl: p,
        title: p.name,
        sub: tr(
          `播放列表 · ${p.entryCount ?? p.entries.length} 首`,
          `Playlist · ${p.entryCount ?? p.entries.length} tracks`
        ),
        cover: p.cover ?? undefined,
        durMs: 0,
      }));
  }, [playlists, query, tr]);
  useEffect(() => {
    if (tab === "playlists" && !playlistMatches.length) setTab("all");
  }, [tab, playlistMatches.length]);

  // 在线多源并行检索（280ms 防抖 + 代次防竞态）
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      reqGenRef.current += 1;
      setLoadingOnline(false);
      setOnlineRes({ netease: [], qq: [], kugou: [], bilibili: [] });
      return;
    }
    const gen = ++reqGenRef.current;
    setLoadingOnline(true);
    const timer = setTimeout(() => {
      Promise.allSettled([
        api.neteaseSearch(q, 0),
        api.qqSearch(q, 1),
        api.kugouSearch(q, 1),
        api.biliSearch(q, "totalrank", 1),
      ]).then(([rNet, rQq, rKg, rBili]) => {
        if (reqGenRef.current !== gen) return;
        setOnlineRes({
          netease: rNet.status === "fulfilled" ? (rNet.value.songs ?? []).slice(0, 6) : [],
          qq: rQq.status === "fulfilled" ? (rQq.value.songs ?? []).slice(0, 6) : [],
          kugou: rKg.status === "fulfilled" ? (rKg.value.songs ?? []).slice(0, 6) : [],
          bilibili: rBili.status === "fulfilled" ? (rBili.value.items ?? []).slice(0, 5) : [],
        });
        setLoadingOnline(false);
      });
    }, 280);
    return () => clearTimeout(timer);
  }, [open, query]);

  const neteaseItems = useMemo<QuickItem[]>(
    () =>
      onlineRes.netease.map((s) => ({
        kind: "netease",
        key: `net:${s.id}`,
        song: s,
        title: s.name,
        sub: `${s.ar.map((a) => a.name).join(" / ")}${s.al?.name ? ` · ${s.al.name}` : ""}`,
        cover: s.al?.picUrl ?? undefined,
        durMs: s.dt,
      })),
    [onlineRes.netease]
  );

  const qqItems = useMemo<QuickItem[]>(
    () =>
      onlineRes.qq.map((s) => ({
        kind: "qq",
        key: `qq:${s.id}`,
        song: s,
        title: s.name,
        sub: `${s.singer}${s.album ? ` · ${s.album}` : ""}`,
        cover: s.albumMid
          ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${s.albumMid}.jpg`
          : undefined,
        durMs: s.durationMs,
      })),
    [onlineRes.qq]
  );

  const kugouItems = useMemo<QuickItem[]>(
    () =>
      onlineRes.kugou.map((s) => ({
        kind: "kugou",
        key: `kg:${s.id}`,
        song: s,
        title: s.name,
        sub: `${s.singer}${s.album ? ` · ${s.album}` : ""}`,
        cover: s.cover || undefined,
        durMs: s.durationMs,
      })),
    [onlineRes.kugou]
  );

  const biliItems = useMemo<QuickItem[]>(
    () =>
      onlineRes.bilibili.map((it) => ({
        kind: "bilibili",
        key: `bili:${it.rid}`,
        item: it,
        title: it.title,
        sub: it.artist || tr("哔哩哔哩", "Bilibili"),
        cover: it.cover || undefined,
        durMs: it.durationMs,
      })),
    [onlineRes.bilibili, tr]
  );

  const visibleItems = useMemo<QuickItem[]>(() => {
    if (tab === "local") return localMatches;
    if (tab === "playlists") return playlistMatches;
    if (tab === "netease") return neteaseItems;
    if (tab === "qq") return qqItems;
    if (tab === "kugou") return kugouItems;
    if (tab === "bilibili") return biliItems;
    return [
      ...localMatches.slice(0, 6),
      ...playlistMatches.slice(0, 3),
      ...neteaseItems.slice(0, 4),
      ...qqItems.slice(0, 4),
      ...kugouItems.slice(0, 4),
      ...biliItems.slice(0, 3),
    ];
  }, [tab, localMatches, playlistMatches, neteaseItems, qqItems, kugouItems, biliItems]);

  const { listRef, indexRef, highlight, onMouseMove } = useListHighlight(open, visibleItems);
  useLayoutEffect(() => {
    if (open) highlight(0, true);
  }, [open, tab, query, highlight]);

  const executeItem = (item: QuickItem, queueNext = false) => {
    const st = useStore.getState();
    if (item.kind === "playlist") {
      st.setView("playlist", item.pl.id);
      onClose();
      return;
    }
    if (queueNext) {
      if (item.kind === "local") {
        st.playNext({ kind: "track", id: item.track.id });
      } else if (item.kind === "netease") {
        useStore.setState((s) => ({
          neteaseCache: { ...s.neteaseCache, [item.song.id]: item.song },
        }));
        st.playNext({ kind: "netease", id: item.song.id });
      } else if (item.kind === "qq") {
        useStore.setState((s) => ({
          qqCache: { ...s.qqCache, [item.song.id]: item.song },
        }));
        st.playNext({ kind: "qq", id: item.song.id });
      } else if (item.kind === "kugou") {
        useStore.setState((s) => ({
          kugouCache: { ...s.kugouCache, [item.song.id]: item.song },
        }));
        st.playNext({ kind: "kugou", id: item.song.id });
      } else if (item.kind === "bilibili") {
        useStore.setState((s) => ({
          biliCache: {
            ...s.biliCache,
            [item.item.rid]: {
              rid: item.item.rid,
              title: item.item.title,
              artist: item.item.artist,
              album: tr("哔哩哔哩", "Bilibili"),
              cover: item.item.cover,
              durationMs: item.item.durationMs,
            },
          },
        }));
        st.playNext({ kind: "bilibili", id: item.item.rid });
      }
      onClose();
      return;
    }

    if (item.kind === "local") {
      const list = localMatches
        .filter((x): x is Extract<QuickItem, { kind: "local" }> => x.kind === "local")
        .map((x) => x.track);
      const idx = Math.max(0, list.findIndex((t) => t.id === item.track.id));
      st.playTracks(list.length ? list : [item.track], idx);
    } else if (item.kind === "netease") {
      const idx = Math.max(0, onlineRes.netease.findIndex((s) => s.id === item.song.id));
      st.playNetease(onlineRes.netease.length ? onlineRes.netease : [item.song], idx);
    } else if (item.kind === "qq") {
      const idx = Math.max(0, onlineRes.qq.findIndex((s) => s.id === item.song.id));
      st.playQq(onlineRes.qq.length ? onlineRes.qq : [item.song], idx);
    } else if (item.kind === "kugou") {
      const idx = Math.max(0, onlineRes.kugou.findIndex((s) => s.id === item.song.id));
      st.playKugou(onlineRes.kugou.length ? onlineRes.kugou : [item.song], idx);
    } else if (item.kind === "bilibili") {
      st.playBilibili({
        rid: item.item.rid,
        title: item.item.title,
        artist: item.item.artist,
        cover: item.item.cover,
        durationMs: item.item.durationMs,
      });
    }
    onClose();
  };

  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      const layers = document.querySelectorAll("[data-modal-layer]");
      if (layers[layers.length - 1] !== overlayRef.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const tabs: { key: TabKey; label: string; count: number }[] = [
    {
      key: "all",
      label: tr("全部", "All"),
      count:
        localMatches.length +
        playlistMatches.length +
        neteaseItems.length +
        qqItems.length +
        kugouItems.length +
        biliItems.length,
    },
    { key: "local", label: tr("本地", "Local"), count: localMatches.length },
    ...(playlistMatches.length
      ? [{ key: "playlists" as const, label: tr("歌单", "Playlists"), count: playlistMatches.length }]
      : []),
    { key: "netease", label: tr("网易云", "NetEase"), count: neteaseItems.length },
    { key: "qq", label: tr("QQ", "QQ"), count: qqItems.length },
    { key: "kugou", label: tr("酷狗", "KuGou"), count: kugouItems.length },
    { key: "bilibili", label: tr("B站", "Bili"), count: biliItems.length },
  ];

  const badgeOf = (kind: QuickItem["kind"]) => {
    switch (kind) {
      case "local":
        return tr("本地", "Local");
      case "playlist":
        return tr("歌单", "Playlist");
      case "netease":
        return tr("网易云", "NetEase");
      case "qq":
        return "QQ";
      case "kugou":
        return tr("酷狗", "KuGou");
      case "bilibili":
        return tr("B站", "Bili");
    }
  };

  return createPortal(
    <div
      ref={overlayRef}
      data-modal-layer
      className="fixed inset-0 z-[90] flex items-start justify-center pt-[11vh] px-4 bg-black/50 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const count = visibleItems.length;
          const step = e.key === "ArrowDown" ? 1 : -1;
          if (count) highlight((indexRef.current + count + step) % count, true);
        } else if (e.key === "Enter") {
          e.preventDefault();
          const hit = visibleItems[indexRef.current];
          if (hit) executeItem(hit, e.shiftKey);
        }
      }}
    >
      <div
        data-skin-popup="content"
        className={`w-full max-w-[640px] max-h-[72vh] flex flex-col overflow-hidden shadow-2xl anim-menu ${
          isLiquid
            ? "liquid-card"
            : "glass-strong rounded-2xl border border-[var(--line)]"
        }`}
      >
        {/* 顶部搜索输入 */}
        <div className="flex items-center gap-3 px-4 h-14 border-b border-[var(--line)] shrink-0">
          <Search size={17} className="text-[var(--accent)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr(
              "搜索本地歌曲、歌单、网易云、QQ、酷狗、B站…",
              "Search local library, playlists, NetEase, QQ, KuGou, Bilibili…"
            )}
            className="flex-1 bg-transparent text-[14.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none"
          />
          {loadingOnline && <Loader2 size={15} className="animate-spin text-[var(--accent)] shrink-0" />}
          {query && (
            <button
              type="button"
              onClick={() => { setQuery(""); inputRef.current?.focus(); }}
              className="btn-ghost w-7 h-7 rounded-lg text-[var(--ink-3)] hover:text-[var(--ink)]"
              title={tr("清空", "Clear")}
            >
              <X size={14} />
            </button>
          )}
          <kbd className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-mono shrink-0">
            ESC
          </kbd>
        </div>

        {/* 来源过滤胶囊 */}
        <div className="flex items-center gap-1.5 px-4 py-2 border-b border-[var(--line)] overflow-x-auto shrink-0">
          {tabs.map((t) => {
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`px-2.5 py-1 rounded-full text-[11.5px] flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  active
                    ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                    : "text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                }`}
              >
                <span>{t.label}</span>
                {t.count > 0 && (
                  <span className="text-[10px] opacity-75 tabular-nums">{t.count}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* 结果列表 */}
        <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto p-2">
          {!query.trim() && visibleItems.length > 0 && (
            <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-[var(--ink-3)] flex items-center gap-1.5">
              <Sparkles size={11} className="text-[var(--accent)]" />
              {tr("最近常听 · 输入 ≥2 个字符同时检索全部在线音源", "Recently played · Type 2+ chars to search all online sources")}
            </div>
          )}
          {visibleItems.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-[var(--ink-3)]">
              {loadingOnline
                ? tr("正在并行检索多平台曲库…", "Searching across music platforms…")
                : query.trim()
                  ? tr("没有找到匹配的结果", "No matching results")
                  : tr("输入歌名、歌手或专辑名立即搜索播放", "Type a track, artist, or album to search")}
            </div>
          ) : (
            visibleItems.map((item, idx) => {
              return (
                <div
                  key={item.key}
                  data-option-index={idx}
                  onMouseMove={onMouseMove}
                  onClick={() => executeItem(item, false)}
                  className="group flex items-center gap-3 px-2.5 h-12 rounded-xl cursor-pointer transition-colors data-highlighted:bg-[var(--accent-weak)]"
                >
                  <div className="relative w-9 h-9 rounded-lg overflow-hidden shrink-0">
                    {item.kind === "playlist" && !item.cover ? (
                      <div className="w-9 h-9 rounded-lg bg-[var(--shade-strong)] flex items-center justify-center text-[var(--accent)]">
                        <ListMusic size={16} />
                      </div>
                    ) : (
                      <CoverImg src={item.cover} seed={item.title} small className="w-9 h-9" iconSize={14} />
                    )}
                    <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <Play size={12} className="text-white fill-current" />
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[13px] truncate text-[var(--ink)] group-data-highlighted:text-[var(--accent-strong)] group-data-highlighted:font-semibold">
                        {item.title}
                      </span>
                      <span className="shrink-0 text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium">
                        {badgeOf(item.kind)}
                      </span>
                    </div>
                    <div className="text-[11.5px] text-[var(--ink-3)] truncate">{item.sub}</div>
                  </div>
                  {item.durMs > 0 && (
                    <span className="text-[11.5px] text-[var(--ink-3)] tabular-nums shrink-0">
                      {fmtTime(item.durMs)}
                    </span>
                  )}
                  {item.kind !== "playlist" && (
                    <button
                      type="button"
                      className="btn-ghost w-7 h-7 rounded-lg opacity-0 group-hover:opacity-100 shrink-0"
                      title={tr("下一首播放 (Shift+Enter)", "Play Next (Shift+Enter)")}
                      onClick={(e) => {
                        e.stopPropagation();
                        executeItem(item, true);
                      }}
                    >
                      <ListPlus size={14} />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* 底部快捷键提示条 */}
        <div className="px-4 py-2 border-t border-[var(--line)] text-[11px] text-[var(--ink-3)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft size={11} />
              {tr("播放 / 打开", "Play / Open")}
            </span>
            <span>{tr("Shift+Enter 下一首播放", "Shift+Enter Play Next")}</span>
          </div>
          <span>{tr("↑↓ 切换选择", "↑↓ Navigate")}</span>
        </div>
      </div>
    </div>,
    document.body
  );
}
