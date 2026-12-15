import { ListMusic, Loader2, Search, Square, Star, Tv, Users } from "lucide-react";
import CoverImg from "../../components/CoverImg";
import { useI18n } from "../../i18n";
import type { BiliCollection, BiliFollow, BiliSearchOrder, SourcesResult } from "../../types";

const ORDERS: { key: "pubdate" | "click" | "stow"; zh: string; en: string }[] = [
  { key: "pubdate", zh: "最新发布", en: "Newest" },
  { key: "click", zh: "最多播放", en: "Most Played" },
  { key: "stow", zh: "最多收藏", en: "Most Favorited" },
];

const SEARCH_ORDERS: { key: BiliSearchOrder; zh: string; en: string }[] = [
  { key: "totalrank", zh: "综合排序", en: "Relevance" },
  { key: "click", zh: "最多播放", en: "Most Played" },
  { key: "pubdate", zh: "最新发布", en: "Newest" },
  { key: "stow", zh: "最多收藏", en: "Most Favorited" },
];

type SpaceResult = Extract<SourcesResult, { type: "space" }>;
type SearchResult = Extract<SourcesResult, { type: "search" }>;

export function BiliResultHeader({
  space,
  searchRes,
  isLiquid,
  selMode,
  visibleCount,
  listRowsCount,
  spaceFollowed,
  onToggleFollow,
  onEnterSelect,
  onCloseResult,
  onChangeOrder,
  onOpenCollection,
  onExitCollection,
  onChangeSearchOrder,
}: {
  space: SpaceResult | null;
  searchRes: SearchResult | null;
  isLiquid: boolean;
  selMode: boolean;
  visibleCount: number;
  listRowsCount: number;
  spaceFollowed: boolean;
  onToggleFollow: (f: BiliFollow) => void;
  onEnterSelect: () => void;
  onCloseResult: () => void;
  onChangeOrder: (order: "pubdate" | "click" | "stow") => void;
  onOpenCollection: (c: BiliCollection) => void;
  onExitCollection: () => void;
  onChangeSearchOrder: (order: BiliSearchOrder) => void;
}) {
  const { tr } = useI18n();

  return (
    <>
      {space && (
        <>
          <div
            className={`flex items-center gap-3 px-3.5 py-3 rounded-xl ${
              isLiquid
                ? "bg-[var(--shade)] border border-[var(--line)]"
                : "bg-white/[0.03] border border-white/[0.05]"
            }`}
          >
            <CoverImg
              src={space.face}
              seed={space.name}
              className="w-14 h-14 rounded-full shrink-0"
              iconSize={18}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[14.5px] font-bold text-[var(--ink)] truncate flex items-center gap-2">
                <Tv size={13} className="text-[#fb7299] shrink-0" />
                {space.name}
              </div>
              <div className="text-[11.5px] text-[var(--ink-2)] flex items-center gap-1.5 mt-0.5">
                <Users size={10} />
                {space.mid === "fav"
                  ? tr(
                      `共 ${space.total} 个视频`,
                      `${space.total} ${space.total === 1 ? "video" : "videos"}`,
                    )
                  : tr(
                      `${space.fans} · 共 ${space.total} 个视频`,
                      `${space.fans} · ${space.total} ${space.total === 1 ? "video" : "videos"}`,
                    )}
              </div>
            </div>
            {!selMode && space.mid !== "fav" && (
              <button
                className={`btn-ghost h-8 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap ${
                  spaceFollowed ? "text-[#fb7299]" : ""
                }`}
                onClick={() =>
                  onToggleFollow({
                    mid: space.mid,
                    name: space.name,
                    face: space.face,
                  })
                }
                title={
                  spaceFollowed
                    ? tr("取消收藏该 UP 主", "Unfollow creator")
                    : tr("收藏该 UP 主（显示在顶部横排）", "Follow creator (pins to top bar)")
                }
              >
                <Star size={12} className={spaceFollowed ? "fill-current" : ""} />
                {spaceFollowed ? tr("已收藏", "Following") : tr("收藏UP主", "Follow")}
              </button>
            )}
            {!selMode && (
              <button
                className="btn-ghost h-8 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                onClick={onEnterSelect}
              >
                <Square size={12} /> {tr("多选", "Select")}
              </button>
            )}
            <button
              className="btn-ghost h-8 px-3 text-[12px] shrink-0 whitespace-nowrap"
              onClick={onCloseResult}
            >
              {tr("关闭", "Close")}
            </button>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {space.mid !== "fav" &&
              ORDERS.map((o) => (
                <button
                  key={o.key}
                  className={`h-7 px-3 rounded-full text-[11.5px] transition-colors ${
                    !space.activeCollection && space.order === o.key
                      ? "bg-[#fb7299]/15 text-[#fb7299] font-semibold"
                      : "text-[var(--ink-2)] hover:bg-[var(--shade)]"
                  }`}
                  onClick={() => onChangeOrder(o.key)}
                >
                  {tr(o.zh, o.en)}
                </button>
              ))}
            {space.collections.map((c) => (
              <button
                key={`${c.kind}-${c.id}`}
                className={`h-7 px-3 rounded-full text-[11.5px] transition-colors max-w-[220px] truncate ${
                  space.activeCollection?.id === c.id
                    ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                    : "text-[var(--ink-2)] hover:bg-[var(--shade)]"
                }`}
                title={`${c.title} (${c.total})`}
                onClick={() => onOpenCollection(c)}
              >
                <ListMusic size={10} className="inline mr-1 -mt-px" />
                {c.title}
              </button>
            ))}
          </div>
          {space.activeCollection && (
            <div className="text-[12px] text-[var(--ink-2)] px-1 flex items-center gap-2">
              <span className="text-[var(--ink)] font-medium">{space.activeCollection.title}</span>
              <span>
                {tr(
                  `${space.activeCollection.total} 个视频`,
                  `${space.activeCollection.total} ${space.activeCollection.total === 1 ? "video" : "videos"}`,
                )}
              </span>
              <button className="text-[var(--accent)] hover:underline" onClick={onExitCollection}>
                {tr("返回全部投稿", "Back to all uploads")}
              </button>
            </div>
          )}
        </>
      )}

      {searchRes && (
        <>
          <div className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl bg-[var(--shade)] border border-[var(--line)]">
            <div className="w-9 h-9 rounded-full bg-[#fb7299]/15 text-[#fb7299] flex items-center justify-center shrink-0">
              <Search size={16} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-semibold text-[var(--ink)] truncate">
                {tr(`搜索「${searchRes.keyword}」`, `Search "${searchRes.keyword}"`)}
              </div>
              <div className="text-[11.5px] text-[var(--ink-2)] mt-0.5">
                {tr(
                  `共 ${searchRes.total} 个视频 · 点击 UP 主名称可直达空间`,
                  `${searchRes.total} ${searchRes.total === 1 ? "video" : "videos"} · Click a creator to open their space`,
                )}
              </div>
            </div>
            {!selMode && searchRes.rows.length > 0 && (
              <button
                className="btn-ghost h-8 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                onClick={onEnterSelect}
              >
                <Square size={12} /> {tr("多选", "Select")}
              </button>
            )}
            <button
              className="btn-ghost h-8 px-3 text-[12px] shrink-0 whitespace-nowrap"
              onClick={onCloseResult}
            >
              {tr("关闭", "Close")}
            </button>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {SEARCH_ORDERS.map((o) => (
              <button
                key={o.key}
                className={`h-7 px-3 rounded-full text-[11.5px] transition-colors ${
                  searchRes.order === o.key
                    ? "bg-[#fb7299]/15 text-[#fb7299] font-semibold"
                    : "text-[var(--ink-2)] hover:bg-[var(--shade)]"
                }`}
                onClick={() => onChangeSearchOrder(o.key)}
              >
                {tr(o.zh, o.en)}
              </button>
            ))}
          </div>
          {searchRes.loadingMore && searchRes.rows.length === 0 && (
            <div className="flex items-center justify-center gap-2 py-12 text-[12.5px] text-[var(--ink-3)]">
              <Loader2 size={15} className="animate-spin text-[#fb7299]" />
              <span>{tr("正在搜索 B 站视频…", "Searching Bilibili videos…")}</span>
            </div>
          )}
          {!searchRes.loadingMore && searchRes.rows.length === 0 && (
            <div className="text-center py-12 text-[12.5px] text-[var(--ink-3)]">
              {tr("未找到相关 B 站视频，换个关键词试试", "No matching Bilibili videos found")}
            </div>
          )}
        </>
      )}

      {!space && !searchRes && !selMode && visibleCount > 0 && (
        <div className="flex items-center justify-between px-1">
          <span className="text-[11.5px] text-[var(--ink-3)]">
            {tr(
              `${visibleCount} 个结果`,
              `${visibleCount} ${visibleCount === 1 ? "result" : "results"}`,
            )}
          </span>
          <button
            className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1.5 whitespace-nowrap"
            onClick={onEnterSelect}
          >
            <Square size={12} /> {tr("多选", "Select")}
          </button>
        </div>
      )}
      {!space && !searchRes && selMode && listRowsCount === 0 && (
        <div className="text-[12px] text-[var(--ink-3)] text-center py-2">
          {tr("当前结果为空", "No results")}
        </div>
      )}
    </>
  );
}
