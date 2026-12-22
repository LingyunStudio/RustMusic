import { useEffect, useMemo, useRef, useState } from "react";
import { Disc3, Play, Users } from "lucide-react";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import CoverImg from "./CoverImg";
import type { TrackMeta } from "../types";

export type LibraryGridMode = "albums" | "artists";

interface GridGroup {
  key: string;
  name: string;
  sub: string;
  cover: string;
  tracks: TrackMeta[];
  albumCount?: number;
  latestId: number;
}

interface LibraryGridViewProps {
  mode: LibraryGridMode;
  tracks: TrackMeta[];
  sortKey: "manual" | "added" | "title" | "artist" | "album" | "duration";
  dir: 1 | -1;
}

export default function LibraryGridView({
  mode,
  tracks,
  sortKey,
  dir,
}: LibraryGridViewProps) {
  const { tr, lang } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const playTracks = useStore((s) => s.playTracks);
  const openDetailPage = useStore((s) => s.openDetailPage);
  const isSkeuo = uiTheme === "skeuo";
  const isLiquid = uiTheme === "liquid";
  const isSheep = uiTheme === "sheep";

  const collator = useMemo(
    () =>
      new Intl.Collator(lang === "en" ? "en" : "zh-CN", {
        numeric: true,
        sensitivity: "base",
      }),
    [lang]
  );

  // 按专辑或艺术家聚合曲目，自动继承主搜索与左侧目录筛选
  const groups = useMemo<GridGroup[]>(() => {
    const unknownAlbum = tr("未知专辑", "Unknown Album");
    const unknownArtist = tr("未知艺术家", "Unknown Artist");
    const map = new Map<
      string,
      {
        name: string;
        sub: string;
        cover: string;
        tracks: TrackMeta[];
        albums: Set<string>;
        latestId: number;
      }
    >();

    for (const t of tracks) {
      const rawName =
        mode === "albums"
          ? t.album.trim() || unknownAlbum
          : t.artist.trim() || unknownArtist;
      const key = rawName.toLowerCase();
      let g = map.get(key);
      if (!g) {
        g = {
          name: rawName,
          sub:
            mode === "albums"
              ? t.artist.trim() || unknownArtist
              : "",
          cover: t.cover,
          tracks: [],
          albums: new Set<string>(),
          latestId: t.id,
        };
        map.set(key, g);
      }
      g.tracks.push(t);
      if (!g.cover && t.cover) g.cover = t.cover;
      if (t.id > g.latestId) g.latestId = t.id;
      if (mode === "artists" && t.album.trim()) {
        g.albums.add(t.album.trim().toLowerCase());
      }
    }

    const list: GridGroup[] = [];
    for (const [key, g] of map.entries()) {
      const trackSort = [...g.tracks].sort((a, b) => {
        if (mode === "albums") {
          const tn = (a.trackNo || 9999) - (b.trackNo || 9999);
          if (tn !== 0) return tn;
        }
        return collator.compare(a.title, b.title);
      });
      list.push({
        key,
        name: g.name,
        sub:
          mode === "albums"
            ? g.sub
            : g.albums.size > 0
              ? tr(
                  `${g.albums.size} 张专辑 · ${trackSort.length} 首`,
                  `${g.albums.size} ${g.albums.size === 1 ? "album" : "albums"} · ${trackSort.length} ${trackSort.length === 1 ? "track" : "tracks"}`
                )
              : tr(
                  `${trackSort.length} 首歌曲`,
                  `${trackSort.length} ${trackSort.length === 1 ? "track" : "tracks"}`
                ),
        cover: g.cover,
        tracks: trackSort,
        albumCount: g.albums.size,
        latestId: g.latestId,
      });
    }

    const m = sortKey === "manual" ? 1 : dir;
    list.sort((a, b) => {
      if (sortKey === "added") return m * (a.latestId - b.latestId);
      if (sortKey === "duration") return m * (a.tracks.length - b.tracks.length);
      if (sortKey === "artist" && mode === "albums") {
        const d = collator.compare(a.sub, b.sub);
        if (d !== 0) return m * d;
      }
      return m * collator.compare(a.name, b.name);
    });
    return list;
  }, [tracks, mode, sortKey, dir, collator, tr]);

  // 动态按容器宽度计算网格列数（ResizeObserver），保持卡片自适应与虚拟行高精准
  const [cols, setCols] = useState(5);
  const [cardW, setCardW] = useState(168);
  const rowCount = Math.ceil(groups.length / Math.max(1, cols));
  // 卡片高度 = 正方形封面 + 文字区 56px + 行间距 16px
  const rowHeight = Math.max(196, Math.round(cardW) + 74);
  const win = useVirtualWindow(rowCount, rowHeight, 3);
  const observerRef = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    const el = win.containerRef.current;
    if (!el) return;
    const measure = () => {
      const innerW = Math.max(320, el.clientWidth - 40);
      const gap = 16;
      const minCard = 152;
      const c = Math.max(2, Math.min(8, Math.floor((innerW + gap) / (minCard + gap))));
      const w = (innerW - gap * (c - 1)) / c;
      setCols(c);
      setCardW(w);
    };
    measure();
    observerRef.current?.disconnect();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    observerRef.current = ro;
    return () => {
      ro.disconnect();
      observerRef.current = null;
    };
  }, [win.containerRef, groups.length > 0]);

  if (groups.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-[var(--ink-3)] py-16">
        {mode === "albums" ? <Disc3 size={30} className="opacity-40" /> : <Users size={30} className="opacity-40" />}
        <div className="text-[13px]">
          {mode === "albums"
            ? tr("没有匹配的专辑", "No matching albums")
            : tr("没有匹配的艺术家", "No matching artists")}
        </div>
      </div>
    );
  }

  const cardBase = isSkeuo
    ? "skeuo-row group rounded-2xl p-2.5 flex flex-col cursor-pointer transition-all"
    : isLiquid
      ? "group rounded-2xl p-2.5 flex flex-col cursor-pointer border border-transparent hover:border-[var(--line)] hover:bg-[var(--shade-hover)] transition-all"
      : isSheep
        ? "sheep-card group rounded-2xl p-2.5 flex flex-col cursor-pointer"
        : "group rounded-2xl p-2.5 flex flex-col cursor-pointer hover:bg-[var(--shade-hover)] transition-all";

  return (
    <div
      ref={win.containerRef}
      onScroll={win.onScroll}
      className="flex-1 min-h-0 overflow-y-auto px-5 py-4"
    >
      <div style={{ height: win.start * rowHeight }} aria-hidden />
      {Array.from({ length: Math.max(0, win.end - win.start) }, (_, k) => {
        const rowIdx = win.start + k;
        const slice = groups.slice(rowIdx * cols, rowIdx * cols + cols);
        return (
          <div
            key={rowIdx}
            className="grid gap-4 pb-4"
            style={{
              height: rowHeight,
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            }}
          >
            {slice.map((g) => (
              <div
                key={g.key}
                className={cardBase}
                onClick={() =>
                  openDetailPage(mode === "albums" ? "album" : "artist", g.name)
                }
              >
                <div
                  className={`relative w-full aspect-square overflow-hidden shadow-[var(--cover-shadow-sm)] shrink-0 ${
                    mode === "artists" ? "rounded-full" : "rounded-xl"
                  }`}
                >
                  <CoverImg
                    src={g.cover}
                    seed={g.name}
                    className={`w-full h-full ${mode === "artists" ? "rounded-full" : "rounded-xl"}`}
                    iconSize={34}
                  />
                  <button
                    type="button"
                    className="absolute right-2.5 bottom-2.5 w-9 h-9 rounded-full flex items-center justify-center shadow-lg opacity-0 translate-y-1.5 group-hover:opacity-100 group-hover:translate-y-0 transition-all"
                    style={{
                      background: "var(--accent)",
                      color: "var(--accent-on)",
                    }}
                    title={tr(`播放「${g.name}」`, `Play "${g.name}"`)}
                    onClick={(e) => {
                      e.stopPropagation();
                      playTracks(g.tracks, 0);
                    }}
                  >
                    <Play size={15} className="fill-current ml-0.5" />
                  </button>
                  {mode === "albums" && (
                    <span className="absolute left-2 top-2 px-1.5 py-0.5 rounded-md text-[10px] font-medium tabular-nums bg-black/55 text-white/90 backdrop-blur-sm">
                      {tr(`${g.tracks.length} 首`, `${g.tracks.length}`)}
                    </span>
                  )}
                </div>
                <div
                  className={`mt-2.5 min-w-0 ${mode === "artists" ? "text-center" : ""}`}
                >
                  <div className="text-[13px] font-semibold text-[var(--ink)] truncate group-hover:text-[var(--accent-strong)] transition-colors">
                    {g.name}
                  </div>
                  <div className="text-[11.5px] text-[var(--ink-3)] truncate mt-0.5">
                    {g.sub}
                  </div>
                </div>
              </div>
            ))}
          </div>
        );
      })}
      <div
        style={{ height: Math.max(0, rowCount - win.end) * rowHeight }}
        aria-hidden
      />
    </div>
  );
}
