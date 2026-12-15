import type { RefObject } from "react";
import {
  Clock,
  Download,
  Folder,
  Heart,
  Link2,
  ListMusic,
  Loader2,
  Plus,
  Search,
  Square,
  Tv,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import type { BiliFollow } from "../../types";
import { UpFollowRow } from "./BiliFollowRow";

export type SourceTab = "bilibili" | "navidrome" | "other" | "downloads";

const TABS: { key: SourceTab; zh: string; en: string }[] = [
  { key: "bilibili", zh: "Bilibili", en: "Bilibili" },
  { key: "navidrome", zh: "Navidrome", en: "Navidrome" },
  { key: "other", zh: "其它", en: "Other" },
  { key: "downloads", zh: "已下载", en: "Downloads" },
];

export function SourcesHeader({
  tab,
  setTab,
  isLiquid,
  bili,
  setBili,
  biliInputRef,
  biliInputMode,
  biliBusy,
  submitBili,
  favLoading,
  openFavs,
  biliLoggedIn,
  biliNickname,
  onStartLogin,
  onLogout,
  biliFollows,
  activeSpaceMid,
  onOpenFollowed,
  onToggleFollow,
  onReorderFollows,
  url,
  setUrl,
  title,
  setTitle,
  canAdd,
  submitDirect,
}: {
  tab: SourceTab;
  setTab: (t: SourceTab) => void;
  isLiquid: boolean;
  bili: string;
  setBili: (v: string) => void;
  biliInputRef: RefObject<HTMLInputElement>;
  biliInputMode: "search" | "parse";
  biliBusy: boolean;
  submitBili: () => void;
  favLoading: boolean;
  openFavs: () => void;
  biliLoggedIn: boolean;
  biliNickname: string;
  onStartLogin: () => void;
  onLogout: () => void;
  biliFollows: BiliFollow[];
  activeSpaceMid: string | null;
  onOpenFollowed: (f: BiliFollow) => void;
  onToggleFollow: (f: BiliFollow) => void;
  onReorderFollows: (fromIdx: number, toIdx: number) => void;
  url: string;
  setUrl: (v: string) => void;
  title: string;
  setTitle: (v: string) => void;
  canAdd: boolean;
  submitDirect: () => void;
}) {
  const { tr } = useI18n();

  return (
    <header className={isLiquid ? "px-5 pt-4 pb-3 shrink-0" : "pt-5 pb-3 px-5"}>
      <div className="flex items-center gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.key}
            className={`h-8 px-4 rounded-full text-[12.5px] transition-colors ${
              tab === t.key
                ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                : "text-[var(--ink-2)] hover:bg-[var(--shade)]"
            }`}
            onClick={() => setTab(t.key)}
          >
            {tr(t.zh, t.en)}
          </button>
        ))}
      </div>

      {tab === "bilibili" && (
        <>
          <div className="flex gap-2 mt-3">
            <div className="relative flex-1 max-w-[520px]">
              {biliInputMode === "parse" ? (
                <Tv
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[#fb7299]"
                />
              ) : (
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[#fb7299]"
                />
              )}
              <input
                ref={biliInputRef}
                type="text"
                value={bili}
                onChange={(e) => setBili(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && bili.trim() && !biliBusy) submitBili();
                }}
                placeholder={tr(
                  "搜索 B 站视频关键词，或粘贴视频链接 / BV号 / UP主UID",
                  "Search Bilibili videos, or paste video URL / BV ID / creator UID",
                )}
                className={
                  isLiquid
                    ? "w-full h-9 rounded-xl liquid-input pl-8 pr-8 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
                    : "w-full h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] pl-8 pr-8 text-[12.5px] focus:border-[var(--line)] transition-colors"
                }
              />
              {bili && (
                <button
                  type="button"
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)] transition-colors"
                  title={tr("清空输入", "Clear")}
                  onClick={() => {
                    setBili("");
                    biliInputRef.current?.focus();
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <button
              className="btn-primary shrink-0 whitespace-nowrap"
              disabled={!bili.trim() || biliBusy}
              style={{ opacity: bili.trim() && !biliBusy ? 1 : 0.45 }}
              onClick={submitBili}
            >
              {biliBusy ? (
                <Loader2 size={14} className="animate-spin" />
              ) : biliInputMode === "parse" ? (
                <Tv size={14} />
              ) : (
                <Search size={14} />
              )}
              {biliInputMode === "parse" ? tr("解析", "Parse") : tr("搜索", "Search")}
            </button>
            <button
              className="btn-secondary h-9 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
              disabled={favLoading}
              onClick={openFavs}
              title={tr("查看登录用户创建的收藏夹", "Browse your Bilibili favorite folders")}
            >
              {favLoading ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Folder size={13} />
              )}
              {tr("我的收藏夹", "Favorites")}
            </button>
            <button
              className="btn-secondary h-9 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
              onClick={() => (biliLoggedIn ? undefined : onStartLogin())}
              title={
                biliLoggedIn
                  ? ""
                  : tr(
                      "登录 B 站后可显示视频字幕（作歌词）、按收藏排序",
                      "Sign in to Bilibili to load video subtitles as lyrics and sort by favorites",
                    )
              }
            >
              <Tv size={13} className={biliLoggedIn ? "text-[#fb7299]" : ""} />
              {biliLoggedIn
                ? biliNickname || tr("已登录", "Signed in")
                : tr("B站登录", "Sign In")}
            </button>
            {biliLoggedIn && (
              <button
                className="btn-secondary h-9 px-3 text-[12px] shrink-0 flex items-center gap-1.5 whitespace-nowrap"
                onClick={onLogout}
                title={tr("退出 B 站登录", "Sign out of Bilibili")}
              >
                {tr("退出", "Sign Out")}
              </button>
            )}
          </div>
          <UpFollowRow
            follows={biliFollows}
            activeMid={activeSpaceMid}
            busy={biliBusy}
            onOpen={onOpenFollowed}
            onRemove={onToggleFollow}
            onReorder={onReorderFollows}
          />
        </>
      )}

      {tab === "other" && (
        <div className="flex gap-2 mt-3">
          <div className="relative flex-1 max-w-[480px]">
            <Link2
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-2)]"
            />
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && canAdd) submitDirect();
              }}
              placeholder={tr(
                "https://example.com/song.mp3（添加后立即播放）",
                "https://example.com/song.mp3 (plays immediately)",
              )}
              className={
                isLiquid
                  ? "liquid-input w-full h-9 rounded-lg pl-8 pr-3 text-[12.5px]"
                  : "w-full h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] pl-8 pr-3 text-[12.5px] focus:border-[var(--line)] transition-colors"
              }
            />
          </div>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canAdd) submitDirect();
            }}
            placeholder={tr("名称（可选）", "Title (optional)")}
            className={
              isLiquid
                ? "liquid-input w-[160px] h-9 rounded-lg px-3 text-[12.5px]"
                : "w-[160px] h-9 rounded-lg bg-[var(--shade)] border border-[var(--line)] px-3 text-[12.5px] focus:border-[var(--line)] transition-colors"
            }
          />
          <button
            className="btn-primary shrink-0 whitespace-nowrap"
            disabled={!canAdd}
            style={{ opacity: canAdd ? 1 : 0.45 }}
            onClick={submitDirect}
          >
            <Plus size={14} />
            {tr("添加", "Add")}
          </button>
        </div>
      )}
    </header>
  );
}

export function BiliBatchBar({
  selectedCount,
  allSelected,
  onSelectAll,
  onBatchLike,
  onBatchDownload,
  onOpenPicker,
  onExit,
}: {
  selectedCount: number;
  allSelected: boolean;
  onSelectAll: () => void;
  onBatchLike: () => void;
  onBatchDownload: () => void;
  onOpenPicker: () => void;
  onExit: () => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="mx-5 mb-2 h-10 px-3 rounded-xl glass-strong flex items-center gap-1.5 shrink-0">
      <Square size={13} className="text-[var(--accent)] shrink-0" />
      <span className="text-[12px] text-[var(--ink)] mr-1 shrink-0">
        {tr(`已选 ${selectedCount}`, `${selectedCount} selected`)}
      </span>
      <button className="btn-ghost h-7 px-2.5 text-[11.5px] whitespace-nowrap" onClick={onSelectAll}>
        {allSelected ? tr("全不选", "Select None") : tr("全选", "Select All")}
      </button>
      <button
        className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1 whitespace-nowrap"
        disabled={!selectedCount}
        onClick={onBatchLike}
      >
        <Heart size={12} /> {tr("收藏", "Favorite")}
      </button>
      <button
        className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1 whitespace-nowrap"
        disabled={!selectedCount}
        onClick={onBatchDownload}
      >
        <Download size={12} /> {tr("下载", "Download")}
      </button>
      <button
        className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1 whitespace-nowrap"
        disabled={!selectedCount}
        onClick={onOpenPicker}
      >
        <ListMusic size={12} /> {tr("加歌单", "Add to Playlist")}
      </button>
      <div className="flex-1" />
      <button
        className="btn-ghost h-7 px-2.5 text-[11.5px] flex items-center gap-1 whitespace-nowrap"
        onClick={onExit}
      >
        <X size={12} /> {tr("完成", "Done")}
      </button>
    </div>
  );
}

export function SourcesEmptyState({
  tab,
  isLiquid,
  biliHistory,
  onRunHistory,
  onRemoveHistory,
  onClearHistory,
}: {
  tab: SourceTab;
  isLiquid: boolean;
  biliHistory: string[];
  onRunHistory: (kw: string) => void;
  onRemoveHistory: (kw: string) => void;
  onClearHistory: () => void;
}) {
  const { tr } = useI18n();
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 text-[var(--ink-3)]">
      <div
        className="w-16 h-16 rounded-2xl flex items-center justify-center"
        style={
          isLiquid
            ? { background: "var(--shade)", border: "1px solid var(--line)" }
            : { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.06)" }
        }
      >
        {tab === "other" ? (
          <Link2 size={26} className="text-[var(--ink-3)]" />
        ) : (
          <Search size={26} className="text-[var(--ink-3)]" />
        )}
      </div>
      <div className="text-[13.5px] text-center">
        {tab === "other"
          ? tr("粘贴音频文件直链开始", "Paste a direct audio URL to get started")
          : tr(
              "输入关键词直接搜索 B 站视频，或粘贴链接 / BV号 / UP 主 UID 解析",
              "Search Bilibili videos by keyword, or paste a video / creator URL or UID",
            )}
      </div>
      {tab === "bilibili" && biliHistory.length > 0 && (
        <div className="mt-2 max-w-[520px] w-full flex flex-col items-center gap-2">
          <div className="flex items-center gap-2 text-[11.5px] text-[var(--ink-3)]">
            <Clock size={11} />
            <span>{tr("最近搜索", "Recent Searches")}</span>
            <button
              type="button"
              className="hover:text-[var(--ink)] transition-colors ml-1"
              onClick={onClearHistory}
            >
              {tr("清空", "Clear")}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {biliHistory.map((kw) => (
              <span
                key={kw}
                className={`group inline-flex items-center gap-1 h-7 pl-2.5 pr-1.5 rounded-full text-[12px] text-[var(--ink-2)] transition-colors cursor-pointer ${
                  isLiquid
                    ? "bg-[var(--shade)] border border-[var(--line)] hover:bg-[var(--shade-hover)] hover:text-[var(--ink)]"
                    : "bg-[var(--shade)] hover:bg-[var(--shade-hover)] hover:text-[var(--ink)]"
                }`}
                onClick={() => onRunHistory(kw)}
              >
                <span className="max-w-[160px] truncate">{kw}</span>
                <button
                  type="button"
                  className="w-4 h-4 rounded-full flex items-center justify-center opacity-60 hover:opacity-100 hover:bg-[var(--shade-strong)]"
                  title={tr("删除记录", "Remove")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveHistory(kw);
                  }}
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
