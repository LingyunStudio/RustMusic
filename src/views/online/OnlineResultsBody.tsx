import type { RefObject } from "react";
import { Loader2 } from "lucide-react";
import { api } from "../../api";
import { useI18n } from "../../i18n";
import type {
  OnlineAlbumItem,
  OnlineArtistItem,
  OnlinePlaylistItem,
  OnlineRecState,
  OnlineSearchCategory,
  OnlineTypedSearchState,
} from "../../types";
import type { OnlineRow, Source } from "../../utils/online";
import type { ToplistBrief } from "./mappers";
import { OnlineDiscoverHome } from "./OnlineDiscoverHome";
import {
  AlbumSearchGrid,
  ArtistSearchGrid,
  LyricSearchList,
  PlaylistSearchGrid,
  type LyricResultRow,
} from "./SearchCategoryResults";
import { TrackRowItem } from "./TrackRowItem";

const ROW_H = 60;

export function OnlineResultsBody({
  source,
  sourceName,
  isLiquid,
  isSongTableMode,
  category,
  rec,
  rows,
  lyricItems,
  typed,
  kw,
  searching,
  searched,
  recLoading,
  activeResultCount,
  hasMore,
  batchMode,
  sel,
  neteaseLoggedIn,
  toplists,
  searchHistory,
  win,
  onToggleSel,
  onPlayRow,
  onPlayLyricIndex,
  onNext,
  onLike,
  onOpenMenu,
  onOpenDetail,
  onLoadRandom,
  onLoadNeteaseFeed,
  onLoadToplist,
  onPickHistory,
  onOpenArtist,
  onOpenAlbum,
  onOpenPlaylist,
  onLoadMoreSearch,
}: {
  source: Source;
  sourceName: string;
  isLiquid: boolean;
  isSongTableMode: boolean;
  category: OnlineSearchCategory;
  rec: OnlineRecState | null;
  rows: OnlineRow[];
  lyricItems: LyricResultRow[];
  typed: OnlineTypedSearchState;
  kw: string;
  searching: boolean;
  searched: boolean;
  recLoading: boolean;
  activeResultCount: number;
  hasMore: boolean;
  batchMode: boolean;
  sel: Set<string>;
  neteaseLoggedIn: boolean;
  toplists: ToplistBrief[];
  searchHistory: string[];
  win: {
    containerRef: RefObject<HTMLDivElement>;
    onScroll: () => void;
    start: number;
    end: number;
    introRows: number;
  };
  onToggleSel: (row: OnlineRow) => void;
  onPlayRow: (idx: number) => void;
  onPlayLyricIndex: (idx: number) => void;
  onNext: (row: OnlineRow) => void;
  onLike: (row: OnlineRow) => void;
  onOpenMenu: (x: number, y: number, row: OnlineRow) => void;
  onOpenDetail: (kind: "artist" | "album", name: string) => void;
  onLoadRandom: () => void;
  onLoadNeteaseFeed: (
    kind: "daily" | "fm",
    loader: typeof api.neteaseDailyRecommend | typeof api.neteasePersonalFm,
  ) => void;
  onLoadToplist: (t: ToplistBrief, page?: number) => void;
  onPickHistory: (h: string) => void;
  onOpenArtist: (artist: OnlineArtistItem, page: number) => void;
  onOpenAlbum: (album: OnlineAlbumItem, page: number) => void;
  onOpenPlaylist: (pl: OnlinePlaylistItem) => void;
  onLoadMoreSearch: () => void;
}) {
  const { tr } = useI18n();

  return (
    <>
      {isSongTableMode && rows.length > 0 && (
        <div
          className={
            isLiquid
              ? "grid grid-cols-[56px_minmax(200px,460px)_minmax(180px,300px)_92px_136px] items-center gap-4 h-11 px-5 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)] text-[10.5px] text-[var(--ink-3)] tracking-[0.18em] font-medium"
              : "grid grid-cols-[56px_minmax(200px,460px)_minmax(180px,300px)_92px_136px] items-center gap-4 h-10 px-5 border-b border-[var(--line)] text-[10.5px] text-[var(--ink-3)] tracking-[0.18em]"
          }
        >
          <span className="text-center">{tr("序号", "#")}</span>
          <span>{tr("歌曲", "TITLE")}</span>
          <span>{tr("专辑", "ALBUM")}</span>
          <span className="text-right">{tr("时长", "DURATION")}</span>
          <span className="text-right">{tr("操作", "ACTIONS")}</span>
        </div>
      )}

      <div
        ref={win.containerRef}
        onScroll={win.onScroll}
        className="flex-1 min-h-0 overflow-y-auto px-2.5 pt-2.5 pb-10"
      >
        {searching && activeResultCount === 0 && (
          <div className="flex items-center justify-center gap-2.5 text-[var(--ink-3)] text-[13px] pt-16">
            <Loader2 size={15} className="animate-spin" />
            {tr(`正在搜索${sourceName}…`, `Searching ${sourceName}…`)}
          </div>
        )}
        {!searching && searched && !rec && activeResultCount === 0 && (
          <div className="text-center text-[var(--ink-3)] text-[13px] pt-16">
            {category === "song"
              ? tr(`在${sourceName}中没有找到相关歌曲`, `No matching songs found on ${sourceName}`)
              : category === "artist"
                ? tr(`在${sourceName}中没有找到相关歌手`, `No matching artists found on ${sourceName}`)
                : category === "lyric"
                  ? tr(`在${sourceName}中没有找到相关歌词`, `No matching lyrics found on ${sourceName}`)
                  : category === "album"
                    ? tr(`在${sourceName}中没有找到相关专辑`, `No matching albums found on ${sourceName}`)
                    : tr(`在${sourceName}中没有找到相关歌单`, `No matching playlists found on ${sourceName}`)}
          </div>
        )}
        {!searched && !searching && !rec && (
          <OnlineDiscoverHome
            source={source}
            sourceName={sourceName}
            neteaseLoggedIn={neteaseLoggedIn}
            recLoading={recLoading}
            toplists={toplists}
            searchHistory={searchHistory}
            onLoadRandom={onLoadRandom}
            onLoadDaily={() => onLoadNeteaseFeed("daily", api.neteaseDailyRecommend)}
            onLoadFm={() => onLoadNeteaseFeed("fm", api.neteasePersonalFm)}
            onLoadToplist={(t) => onLoadToplist(t)}
            onPickHistory={onPickHistory}
          />
        )}
        {rec && rows.length === 0 && recLoading && (
          <div className="flex items-center justify-center gap-2.5 text-[var(--ink-3)] text-[13px] pt-16">
            <Loader2 size={15} className="animate-spin" />
            {tr("正在挑选推荐内容…", "Picking recommendations…")}
          </div>
        )}
        {recLoading && !rec && (
          <div className="flex items-center justify-center gap-2 text-[var(--accent-strong)] text-[12.5px] py-2">
            <Loader2 size={14} className="animate-spin" />
            {tr(`正在加载${sourceName}详情…`, `Loading ${sourceName} details…`)}
          </div>
        )}

        {isSongTableMode ? (
          <>
            <div style={{ height: win.start * ROW_H }} aria-hidden />
            {rows.slice(win.start, win.end).map((t, k) => {
              const i = win.start + k;
              const checked = sel.has(`${t.kind}-${t.id}`);
              return (
                <TrackRowItem
                  key={`${t.kind}-${t.id}`}
                  row={t}
                  index={i}
                  animateIn={i < win.introRows}
                  batchMode={batchMode}
                  checked={checked}
                  onToggleSel={() => onToggleSel(t)}
                  onPlay={() => onPlayRow(i)}
                  onNext={() => onNext(t)}
                  onLike={() => onLike(t)}
                  onMore={(e) => {
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    onOpenMenu(r.right - 215, r.bottom + 4, t);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onOpenMenu(e.clientX, e.clientY, t);
                  }}
                  onOpenDetail={onOpenDetail}
                />
              );
            })}
            <div style={{ height: Math.max(0, rows.length - win.end) * ROW_H }} aria-hidden />
          </>
        ) : category === "lyric" && lyricItems.length > 0 ? (
          <LyricSearchList
            source={source}
            items={lyricItems}
            keyword={typed.keyword || kw}
            onPlayIndex={onPlayLyricIndex}
            onNext={onNext}
            onLike={onLike}
            onMore={(e, row) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              onOpenMenu(r.right - 215, r.bottom + 4, row);
            }}
            onContextMenu={(e, row) => {
              e.preventDefault();
              onOpenMenu(e.clientX, e.clientY, row);
            }}
            onOpenDetail={onOpenDetail}
          />
        ) : category === "artist" && typed.artists.length > 0 ? (
          <ArtistSearchGrid
            source={source}
            items={typed.artists}
            loading={recLoading}
            onSelect={(artist) => onOpenArtist(artist, 1)}
          />
        ) : category === "album" && typed.albums.length > 0 ? (
          <AlbumSearchGrid
            source={source}
            items={typed.albums}
            loading={recLoading}
            onSelect={(album) => onOpenAlbum(album, 1)}
          />
        ) : category === "playlist" && typed.playlists.length > 0 ? (
          <PlaylistSearchGrid
            source={source}
            items={typed.playlists}
            loading={recLoading}
            onSelect={onOpenPlaylist}
          />
        ) : null}

        {rec?.origin === "top" && rec.recHasMore && (
          <div className="flex justify-center pt-1 pb-2">
            <button
              className="btn-secondary !py-1.5 !px-4"
              disabled={recLoading}
              onClick={() =>
                rec.topId != null &&
                onLoadToplist(
                  { id: rec.topId, name: rec.title, cover: rec.cover },
                  (rec.recPage ?? 1) + 1,
                )
              }
            >
              {recLoading ? <Loader2 size={13} className="animate-spin" /> : null}
              {tr("加载更多", "Load More")}
            </button>
          </div>
        )}
        {(rec?.origin === "artist" || rec?.origin === "album") &&
          rec.recHasMore &&
          rec.collectionId != null && (
            <div className="flex justify-center pt-2 pb-2">
              <button
                className="btn-secondary !py-1.5 !px-4"
                disabled={recLoading}
                onClick={() => {
                  const nextPage = (rec.recPage ?? 1) + 1;
                  if (rec.origin === "artist") {
                    onOpenArtist(
                      {
                        source,
                        id: String(rec.collectionId),
                        name: rec.title,
                        cover: rec.cover,
                        alias: "",
                        songCount: 0,
                        albumCount: 0,
                      },
                      nextPage,
                    );
                  } else {
                    onOpenAlbum(
                      {
                        source,
                        id: String(rec.collectionId),
                        name: rec.title,
                        artist: rec.subtitle,
                        cover: rec.cover,
                        publishTime: "",
                        songCount: 0,
                      },
                      nextPage,
                    );
                  }
                }}
              >
                {recLoading ? <Loader2 size={13} className="animate-spin" /> : null}
                {tr("加载更多", "Load More")}
              </button>
            </div>
          )}
        {hasMore && !rec && (
          <div className="flex justify-center pt-3 pb-2">
            <button
              className="btn-secondary !py-1.5 !px-4"
              disabled={searching}
              onClick={onLoadMoreSearch}
            >
              {searching ? <Loader2 size={13} className="animate-spin" /> : null}
              {tr("加载更多", "Load More")}
            </button>
          </div>
        )}
      </div>
    </>
  );
}
