import type { RefObject } from "react";
import { ArrowLeft, Cloud, Home, ListChecks, Loader2, Search, ShieldCheck, X } from "lucide-react";
import { useI18n } from "../../i18n";
import type { OnlineRecState, OnlineSuggestItem } from "../../types";
import type { Source } from "../../utils/online";
import { SearchSuggestDropdown, type SearchSuggestHandle } from "./SearchSuggestDropdown";

export function OnlineSearchHeader({
  source,
  sourceName,
  isLiquid,
  activeResultCount,
  navStackLength,
  searched,
  rec,
  kw,
  setKw,
  searching,
  suggestOpen,
  setSuggestOpen,
  composing,
  setComposing,
  searchInputRef,
  searchBoxRef,
  suggestHandleRef,
  searchHistory,
  categoryPlaceholder,
  isSongTableMode,
  batchMode,
  loggedIn,
  nickname,
  onGoBack,
  onResetHome,
  onSubmit,
  onSelectSuggestItem,
  onRemoveHistory,
  onClearHistory,
  onToggleBatch,
  onOpenImport,
  onLogout,
  onOpenQr,
}: {
  source: Source;
  sourceName: string;
  isLiquid: boolean;
  activeResultCount: number;
  navStackLength: number;
  searched: boolean;
  rec: OnlineRecState | null;
  kw: string;
  setKw: (v: string) => void;
  searching: boolean;
  suggestOpen: boolean;
  setSuggestOpen: (v: boolean) => void;
  composing: boolean;
  setComposing: (v: boolean) => void;
  searchInputRef: RefObject<HTMLInputElement>;
  searchBoxRef: RefObject<HTMLDivElement>;
  suggestHandleRef: RefObject<SearchSuggestHandle>;
  searchHistory: string[];
  categoryPlaceholder: string;
  isSongTableMode: boolean;
  batchMode: boolean;
  loggedIn: boolean;
  nickname: string;
  onGoBack: () => void;
  onResetHome: () => void;
  onSubmit: (query?: string) => void;
  onSelectSuggestItem: (item: OnlineSuggestItem) => void;
  onRemoveHistory: (text: string) => void;
  onClearHistory: () => void;
  onToggleBatch: () => void;
  onOpenImport: () => void;
  onLogout: () => void;
  onOpenQr: () => void;
}) {
  const { tr } = useI18n();

  return (
    <div className="flex items-end justify-between gap-5">
      <div className="min-w-0 anim-rise shrink-0">
        <div className="flex items-center gap-2 text-[11px] text-[var(--ink-3)] tracking-[0.2em] mb-2">
          <Cloud size={13} />
          <span>{sourceName}</span>
          <span className="opacity-50">·</span>
          <span>{tr("在线曲库", "Online Music")}</span>
        </div>
        <h1 className="text-[30px] font-extrabold leading-none tracking-tight text-[var(--ink)]">
          {tr("搜一下，就能听", "Search & Stream")}
        </h1>
        <div className="flex items-center gap-3 mt-3 text-[12.5px] text-[var(--ink-2)]">
          <span className="tabular-nums">
            {tr(
              `${activeResultCount} 条结果`,
              `${activeResultCount} ${activeResultCount === 1 ? "result" : "results"}`,
            )}
          </span>
        </div>
      </div>

      {/* 搜索栏：有导航历史时显示返回按钮，处于搜索/推荐态时支持一键回到默认主页 */}
      <div className="flex items-center gap-2.5 flex-1 max-w-[540px] mb-1">
        {navStackLength > 0 && (
          <button
            className="btn-ghost w-10 h-10 shrink-0"
            onClick={onGoBack}
            title={tr("返回上一页", "Back")}
          >
            <ArrowLeft size={16} />
          </button>
        )}
        {(searched || rec) && (
          <button
            className="btn-ghost w-10 h-10 shrink-0"
            onClick={onResetHome}
            title={tr("回到默认发现页", "Back to Discover Home")}
          >
            <Home size={15} />
          </button>
        )}
        <div ref={searchBoxRef} className="relative flex-1">
          <Search
            size={14}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--ink-3)] pointer-events-none"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={kw}
            onFocus={() => setSuggestOpen(true)}
            onBlur={() => setSuggestOpen(false)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(e) => {
              setComposing(false);
              setKw(e.currentTarget.value);
            }}
            onChange={(e) => {
              setKw(e.target.value);
              if (!suggestOpen) setSuggestOpen(true);
            }}
            onKeyDown={(e) => {
              if (composing) return;
              if (suggestHandleRef.current?.handleKeyDown(e)) return;
              if (e.key === "Enter") onSubmit();
            }}
            placeholder={categoryPlaceholder}
            className={
              isLiquid
                ? "w-full h-10 rounded-2xl liquid-input pl-9 pr-9 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:border-[var(--accent)] transition-all outline-none"
                : "w-full h-10 rounded-xl bg-[var(--shade)] border border-[var(--line)] pl-9 pr-9 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:border-[rgba(240,162,74,0.45)] transition-colors"
            }
          />
          {(kw || searched || rec) && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (kw) {
                  setKw("");
                  if (searched || rec) onResetHome();
                  searchInputRef.current?.focus();
                } else {
                  onResetHome();
                }
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-[var(--ink-3)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)] transition-colors cursor-pointer"
              title={tr("清空并返回默认界面", "Clear & Reset to Home")}
            >
              <X size={13} />
            </button>
          )}
          <SearchSuggestDropdown
            source={source}
            keyword={kw}
            open={suggestOpen}
            composing={composing}
            anchorRef={searchBoxRef}
            history={searchHistory}
            onClose={() => setSuggestOpen(false)}
            onSelectKeyword={(text) => {
              setKw(text);
              onSubmit(text);
            }}
            onSelectItem={onSelectSuggestItem}
            onRemoveHistory={onRemoveHistory}
            onClearHistory={onClearHistory}
            handleRef={suggestHandleRef}
          />
        </div>
        <button
          className="btn-primary h-10 shrink-0 whitespace-nowrap"
          onClick={() => onSubmit()}
          disabled={searching}
        >
          {searching ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
          {tr("搜索", "Search")}
        </button>
        {isSongTableMode && (
          <button
            className={`btn-ghost w-10 h-10 shrink-0 ${batchMode ? "text-[var(--accent)]" : ""}`}
            onClick={onToggleBatch}
            title={
              batchMode
                ? tr("退出多选", "Exit Selection")
                : tr(
                    "批量选择：加入播放列表 / 队列 / 下载",
                    "Batch Select: Add to Playlist / Queue / Download",
                  )
            }
          >
            <ListChecks size={17} />
          </button>
        )}
      </div>

      {/* 登录状态 */}
      <div className="shrink-0 flex flex-col items-end gap-2 mb-1">
        {loggedIn ? (
          <>
            <span
              className="chip text-[var(--accent-strong)]"
              style={{ background: "rgba(240,162,74,0.12)" }}
              title={tr(`已登录${sourceName}账号`, `Signed in to ${sourceName}`)}
            >
              <ShieldCheck size={13} />
              {nickname || tr("已登录", "Signed in")}
            </span>
            <div className="flex items-center gap-2">
              <button
                className="btn-secondary !py-1.5 !px-3 whitespace-nowrap"
                onClick={onOpenImport}
              >
                {tr("导入歌单", "Import Playlists")}
              </button>
              <button
                className="btn-secondary !py-1.5 !px-3 whitespace-nowrap"
                onClick={onLogout}
              >
                {tr("退出", "Sign Out")}
              </button>
            </div>
          </>
        ) : (
          <button
            className="btn-secondary !py-1.5 !px-3 whitespace-nowrap"
            onClick={onOpenQr}
          >
            {tr("扫码登录", "QR Sign In")}
          </button>
        )}
      </div>
    </div>
  );
}
