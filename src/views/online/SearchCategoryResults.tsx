//! 在线搜索分类结果展示（歌词 / 歌手 / 专辑 / 歌单）
//! 严格按当前 source 隔离渲染：所有卡片与点击动作仅操作本音源数据，绝不跨平台混用。
import {
  Disc3,
  FileText,
  Headphones,
  Heart,
  ListMusic,
  MoreHorizontal,
  Pause,
  Play,
  User,
} from "lucide-react";
import CoverImg from "../../components/CoverImg";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import type {
  OnlineAlbumItem,
  OnlineArtistItem,
  OnlinePlaylistItem,
} from "../../types";
import { fmtTime } from "../../utils";
import { fmtPlayCount, type OnlineRow, type Source } from "./shared";

export interface LyricResultRow {
  row: OnlineRow;
  snippet: string;
}

function highlightText(text: string, keyword: string) {
  const q = keyword.trim();
  if (!q || !text) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + q.length);
  const after = text.slice(idx + q.length);
  return (
    <>
      {before}
      <mark className="bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold rounded px-0.5">
        {match}
      </mark>
      {after}
    </>
  );
}

/** 歌词搜索结果列表（展示曲目 + 命中的歌词片段，支持直接双击播放、收藏、加入队列与右键菜单） */
export function LyricSearchList({
  source,
  items,
  keyword,
  onPlayIndex,
  onNext,
  onLike,
  onMore,
  onContextMenu,
  onOpenDetail,
}: {
  source: Source;
  items: LyricResultRow[];
  keyword: string;
  onPlayIndex: (idx: number) => void;
  onNext: (row: OnlineRow) => void;
  onLike: (row: OnlineRow) => void;
  onMore: (e: React.MouseEvent<HTMLButtonElement>, row: OnlineRow) => void;
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>, row: OnlineRow) => void;
  onOpenDetail: (kind: "artist" | "album", name: string, src: Source) => void;
}) {
  const { tr } = useI18n();
  const current = useStore((s) => s.current);
  const playing = useStore((s) => s.playing);
  const savedOnline = useStore((s) => s.savedOnline);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";

  // 双重隔离：只渲染属于当前平台的条目
  const scoped = items.filter((it) => it.row.kind === source);

  return (
    <div className="flex flex-col gap-2 px-1">
      {scoped.map(({ row: t, snippet }, i) => {
        const active =
          current?.kind === t.kind &&
          (t.kind === "qq"
            ? current.qid === t.id
            : t.kind === "kugou"
              ? current.kgid === t.id
              : current.nid === t.id);
        const saved = !!savedOnline[`${t.kind}-${t.id}`];

        const cardCls = isSkeuo
          ? `skeuo-row group rounded-[14px] px-4 py-3 transition-all cursor-default ${
              active ? "active" : ""
            }`
          : isLiquid
            ? `group rounded-2xl px-4 py-3 border transition-all cursor-default ${
                active
                  ? "bg-[var(--accent-weak)] border-[var(--accent-soft)] shadow-sm"
                  : "bg-[var(--liquid-glass-bg-subtle)] border-[var(--line)] hover:bg-[var(--shade-hover)]"
              }`
            : `group rounded-[14px] px-4 py-3 border transition-colors cursor-default ${
                active
                  ? "bg-[var(--accent-weak)] border-[var(--accent-soft)]"
                  : "bg-[var(--shade)]/45 border-[var(--line)]/60 hover:bg-[var(--shade-hover)]"
              }`;

        return (
          <div
            key={`${t.kind}-lrc-${t.id}-${i}`}
            className={cardCls}
            onDoubleClick={() => onPlayIndex(i)}
            onContextMenu={(e) => onContextMenu(e, t)}
          >
            <div className="flex items-center gap-3.5">
              <div className="relative w-11 h-11 shrink-0 rounded-xl overflow-hidden shadow-[var(--cover-shadow-sm)]">
                <CoverImg
                  src={t.cover}
                  seed={t.name}
                  small
                  className="w-full h-full"
                  iconSize={18}
                />
                <button
                  className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (active) useStore.getState().togglePlay();
                    else onPlayIndex(i);
                  }}
                  title={active && playing ? tr("暂停", "Pause") : tr("播放", "Play")}
                >
                  {active && playing ? (
                    <Pause size={16} className="fill-current" />
                  ) : (
                    <Play size={16} className="fill-current ml-0.5" />
                  )}
                </button>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`text-[13.5px] font-semibold truncate ${
                      active ? "text-[var(--accent-strong)]" : "text-[var(--ink)]"
                    }`}
                  >
                    {t.name}
                  </span>
                  {t.vip && (
                    <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--accent-weak)] text-[var(--accent-strong)] font-bold shrink-0">
                      VIP
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[12px] text-[var(--ink-3)] mt-0.5 min-w-0">
                  <button
                    className="truncate hover:text-[var(--accent-strong)] transition-colors"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (t.artist) onOpenDetail("artist", t.artist, source);
                    }}
                  >
                    {t.artist || tr("未知歌手", "Unknown Artist")}
                  </button>
                  {t.album && (
                    <>
                      <span className="opacity-50">·</span>
                      <button
                        className="truncate hover:text-[var(--accent-strong)] transition-colors"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDetail("album", t.album, source);
                        }}
                      >
                        {t.album}
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="text-[12px] text-[var(--ink-3)] tabular-nums shrink-0 mr-1">
                {fmtTime(t.durationMs)}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  className="btn-ghost w-8 h-8"
                  onClick={(e) => {
                    e.stopPropagation();
                    onLike(t);
                  }}
                  title={saved ? tr("取消喜欢", "Unlike") : tr("喜欢", "Favorite")}
                >
                  <Heart
                    size={15}
                    className={
                      saved
                        ? "fill-[#e0533f] text-[#e0533f]"
                        : "text-[var(--ink-3)] group-hover:text-[var(--ink)]"
                    }
                  />
                </button>
                <button
                  className="btn-ghost w-8 h-8"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNext(t);
                  }}
                  title={tr("下一首播放", "Play Next")}
                >
                  <Play size={14} className="text-[var(--ink-3)] group-hover:text-[var(--ink)]" />
                </button>
                <button
                  className="btn-ghost w-8 h-8"
                  onClick={(e) => onMore(e, t)}
                  title={tr("更多选项", "More")}
                >
                  <MoreHorizontal
                    size={16}
                    className="text-[var(--ink-3)] group-hover:text-[var(--ink)]"
                  />
                </button>
              </div>
            </div>

            {snippet && (
              <div className="mt-2.5 pl-[58px] pr-2">
                <div className="flex items-start gap-1.5 text-[12px] text-[var(--ink-2)] leading-relaxed bg-[var(--shade)]/70 border border-[var(--line)]/60 rounded-lg px-2.5 py-1.5">
                  <FileText size={12} className="text-[var(--accent)] shrink-0 mt-1 opacity-80" />
                  <p className="line-clamp-2 break-words">{highlightText(snippet, keyword)}</p>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** 歌手搜索结果网格 */
export function ArtistSearchGrid({
  source,
  items,
  loading,
  onSelect,
}: {
  source: Source;
  items: OnlineArtistItem[];
  loading: boolean;
  onSelect: (artist: OnlineArtistItem) => void;
}) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";

  const scoped = items.filter((a) => a.source === source);

  const cardCls = isSkeuo
    ? "skeuo-row group flex items-center gap-3.5 p-3.5 rounded-[14px] text-left cursor-pointer transition-all"
    : isLiquid
      ? "group flex items-center gap-3.5 p-3.5 rounded-2xl text-left cursor-pointer bg-[var(--liquid-glass-bg-subtle)] border border-[var(--line)] hover:border-[var(--accent-soft)] hover:bg-[var(--shade-hover)] transition-all"
      : "group flex items-center gap-3.5 p-3.5 rounded-[14px] text-left cursor-pointer bg-[var(--shade)]/55 border border-[var(--line)]/70 hover:border-[var(--accent-soft)] hover:bg-[var(--shade-hover)] transition-colors";

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3 px-1">
      {scoped.map((a) => (
        <button
          key={`${a.source}-artist-${a.id}`}
          disabled={loading}
          onClick={() => onSelect(a)}
          className={cardCls}
          title={tr(`查看歌手「${a.name}」的歌曲`, `View tracks by ${a.name}`)}
        >
          <div className="w-14 h-14 rounded-full overflow-hidden shrink-0 shadow-[var(--cover-shadow-sm)] bg-[var(--shade)] flex items-center justify-center">
            {a.cover ? (
              <CoverImg
                src={a.cover}
                seed={a.name}
                className="w-full h-full rounded-full"
                iconSize={20}
              />
            ) : (
              <User size={22} className="text-[var(--ink-3)]" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-semibold text-[var(--ink)] group-hover:text-[var(--accent-strong)] truncate transition-colors">
              {a.name}
            </div>
            {a.alias && (
              <div className="text-[11.5px] text-[var(--ink-3)] truncate mt-0.5">
                {a.alias}
              </div>
            )}
            <div className="flex items-center gap-2 text-[11px] text-[var(--ink-3)] mt-1 tabular-nums">
              {a.songCount > 0 && (
                <span>{tr(`${a.songCount} 首歌曲`, `${a.songCount} tracks`)}</span>
              )}
              {a.albumCount > 0 && (
                <span>{tr(`${a.albumCount} 张专辑`, `${a.albumCount} albums`)}</span>
              )}
              {a.songCount <= 0 && a.albumCount <= 0 && (
                <span>{tr("点击查看热门歌曲", "View top tracks")}</span>
              )}
            </div>
          </div>
        </button>
      ))}
    </div>
  );
}

/** 专辑搜索结果网格 */
export function AlbumSearchGrid({
  source,
  items,
  loading,
  onSelect,
}: {
  source: Source;
  items: OnlineAlbumItem[];
  loading: boolean;
  onSelect: (album: OnlineAlbumItem) => void;
}) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";

  const scoped = items.filter((a) => a.source === source);

  const cardCls = isSkeuo
    ? "skeuo-row group flex flex-col p-3 rounded-[15px] text-left cursor-pointer transition-all"
    : isLiquid
      ? "group flex flex-col p-3 rounded-2xl text-left cursor-pointer bg-[var(--liquid-glass-bg-subtle)] border border-[var(--line)] hover:border-[var(--accent-soft)] hover:bg-[var(--shade-hover)] transition-all"
      : "group flex flex-col p-3 rounded-[15px] text-left cursor-pointer bg-[var(--shade)]/55 border border-[var(--line)]/70 hover:border-[var(--accent-soft)] hover:bg-[var(--shade-hover)] transition-colors";

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(178px,1fr))] gap-3.5 px-1">
      {scoped.map((a) => (
        <button
          key={`${a.source}-album-${a.id}`}
          disabled={loading}
          onClick={() => onSelect(a)}
          className={cardCls}
          title={tr(`查看专辑「${a.name}」`, `Open album "${a.name}"`)}
        >
          <div className="relative w-full aspect-square rounded-xl overflow-hidden shadow-[var(--cover-shadow-sm)] bg-[var(--shade)] mb-2.5">
            {a.cover ? (
              <CoverImg src={a.cover} seed={a.name} className="w-full h-full" iconSize={28} />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-[var(--ink-3)]">
                <Disc3 size={30} />
              </div>
            )}
            {a.songCount > 0 && (
              <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-black/60 text-white backdrop-blur-sm tabular-nums">
                {tr(`${a.songCount} 首`, `${a.songCount}`)}
              </span>
            )}
          </div>
          <div className="text-[13px] font-semibold text-[var(--ink)] group-hover:text-[var(--accent-strong)] truncate w-full transition-colors">
            {a.name}
          </div>
          <div className="text-[11.5px] text-[var(--ink-2)] truncate w-full mt-0.5">
            {a.artist || tr("未知歌手", "Unknown Artist")}
          </div>
          {a.publishTime && (
            <div className="text-[10.5px] text-[var(--ink-3)] tabular-nums mt-0.5">
              {a.publishTime}
            </div>
          )}
        </button>
      ))}
    </div>
  );
}

/** 歌单搜索结果网格 */
export function PlaylistSearchGrid({
  source,
  items,
  loading,
  onSelect,
}: {
  source: Source;
  items: OnlinePlaylistItem[];
  loading: boolean;
  onSelect: (playlist: OnlinePlaylistItem) => void;
}) {
  const { tr, lang } = useI18n();
  const isEn = lang === "en";
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";

  const scoped = items.filter((p) => p.source === source);

  const cardCls = isSkeuo
    ? "skeuo-row group flex flex-col p-3 rounded-[15px] text-left cursor-pointer transition-all"
    : isLiquid
      ? "group flex flex-col p-3 rounded-2xl text-left cursor-pointer bg-[var(--liquid-glass-bg-subtle)] border border-[var(--line)] hover:border-[var(--accent-soft)] hover:bg-[var(--shade-hover)] transition-all"
      : "group flex flex-col p-3 rounded-[15px] text-left cursor-pointer bg-[var(--shade)]/55 border border-[var(--line)]/70 hover:border-[var(--accent-soft)] hover:bg-[var(--shade-hover)] transition-colors";

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(186px,1fr))] gap-3.5 px-1">
      {scoped.map((p) => {
        const playLabel = fmtPlayCount(p.playCount, isEn);
        return (
          <button
            key={`${p.source}-pl-${p.id}`}
            disabled={loading}
            onClick={() => onSelect(p)}
            className={cardCls}
            title={tr(`查看歌单「${p.name}」`, `Open playlist "${p.name}"`)}
          >
            <div className="relative w-full aspect-square rounded-xl overflow-hidden shadow-[var(--cover-shadow-sm)] bg-[var(--shade)] mb-2.5">
              {p.cover ? (
                <CoverImg src={p.cover} seed={p.name} className="w-full h-full" iconSize={28} />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-[var(--ink-3)]">
                  <ListMusic size={30} />
                </div>
              )}
              {playLabel && (
                <span className="absolute top-2 right-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-black/60 text-white backdrop-blur-sm tabular-nums">
                  <Headphones size={10} />
                  {playLabel}
                </span>
              )}
              {p.trackCount > 0 && (
                <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-black/60 text-white backdrop-blur-sm tabular-nums">
                  {tr(`${p.trackCount} 首`, `${p.trackCount}`)}
                </span>
              )}
            </div>
            <div className="text-[13px] font-semibold text-[var(--ink)] group-hover:text-[var(--accent-strong)] line-clamp-2 leading-snug w-full transition-colors">
              {p.name}
            </div>
            <div className="text-[11px] text-[var(--ink-3)] truncate w-full mt-1">
              {p.creator ? `by ${p.creator}` : tr("公开歌单", "Public Playlist")}
            </div>
          </button>
        );
      })}
    </div>
  );
}
