import type { RefObject } from "react";
import {
  ArrowDown,
  ArrowUp,
  Clock3,
  Disc3,
  FolderOpen,
  FolderTree,
  Heart,
  Library,
  ListChecks,
  ListMusic,
  MoveVertical,
  Play,
  Search,
  Shuffle,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { api } from "../../api";
import type { SortKey } from "../../components/TrackList";
import { Select } from "../../components/Select";
import { SheepHeaderScenic } from "../../components/sheep/SheepArt";
import { useI18n } from "../../i18n";
import type { PinnedFolder } from "../../types";
import type { LibraryFolderNode } from "../../utils/libraryFolders";

export type LibraryMode = "library" | "liked" | "recent" | "folder";
export type LibraryTab = "tracks" | "albums" | "artists";

const SORTS: { key: SortKey; zh: string; en: string }[] = [
  { key: "manual", zh: "手动排序", en: "Manual" },
  { key: "added", zh: "添加时间", en: "Date Added" },
  { key: "title", zh: "标题", en: "Title" },
  { key: "artist", zh: "艺术家", en: "Artist" },
  { key: "album", zh: "专辑", en: "Album" },
  { key: "duration", zh: "时长", en: "Duration" },
];

const META: Record<
  LibraryMode,
  { zhTitle: string; enTitle: string; zhSub: string; enSub: string; icon: typeof Library }
> = {
  library: {
    zhTitle: "资料库",
    enTitle: "Library",
    zhSub: "你的全部音乐",
    enSub: "All your music",
    icon: Library,
  },
  liked: {
    zhTitle: "我喜欢",
    enTitle: "Liked",
    zhSub: "收藏的心动之歌",
    enSub: "Your favorite tracks",
    icon: Heart,
  },
  recent: {
    zhTitle: "最近播放",
    enTitle: "Recently Played",
    zhSub: "刚刚听过的旋律",
    enSub: "Music you heard lately",
    icon: Clock3,
  },
  folder: {
    zhTitle: "本地目录",
    enTitle: "Local Folder",
    zhSub: "本地目录歌单",
    enSub: "Local Folder Playlist",
    icon: FolderOpen,
  },
};

function LoaderSpin() {
  return (
    <svg
      className="animate-spin"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

export function LibraryHeader({
  mode,
  isLiquid,
  isSkeuo,
  isSheep = false,
  activePinnedFolder,
  scan,
  totalCount,
  totalSecs,
  totalDesc,
  hasFolders,
  libraryTab,
  switchLibraryTab,
  hasFolderRoots,
  showFolderRail,
  selectedFolder,
  onClearSelectedFolder,
  onToggleFolderRail,
  sortedTracksCount,
  hasPlayable,
  showGrid,
  batchMode,
  manualActive,
  sortKey,
  dir,
  search,
  setSearch,
  searchInputRef,
  onPlayAll,
  onToggleBatch,
  onSort,
  onConvertFolderToPlaylist,
  onUnpinFolder,
  onToastError,
}: {
  mode: LibraryMode;
  isLiquid: boolean;
  isSkeuo: boolean;
  isSheep?: boolean;
  activePinnedFolder: PinnedFolder | null;
  scan: { active: boolean; done: number; total: number };
  totalCount: number;
  totalSecs: number;
  totalDesc: string;
  hasFolders: boolean;
  libraryTab: LibraryTab;
  switchLibraryTab: (tab: LibraryTab) => void;
  hasFolderRoots: boolean;
  showFolderRail: boolean;
  selectedFolder: LibraryFolderNode | null;
  onClearSelectedFolder: () => void;
  onToggleFolderRail: () => void;
  sortedTracksCount: number;
  hasPlayable: boolean;
  showGrid: boolean;
  batchMode: boolean;
  manualActive: boolean;
  sortKey: SortKey;
  dir: 1 | -1;
  search: string;
  setSearch: (v: string) => void;
  searchInputRef: RefObject<HTMLInputElement>;
  onPlayAll: (random: boolean) => void;
  onToggleBatch: () => void;
  onSort: (k: SortKey) => void;
  onConvertFolderToPlaylist: (path: string, name: string) => void;
  onUnpinFolder: (key: string) => void;
  onToastError: (msg: string) => void;
}) {
  const { tr } = useI18n();
  const meta = META[mode];
  const title =
    mode === "folder"
      ? activePinnedFolder?.name ?? tr("本地目录", "Local Folder")
      : tr(meta.zhTitle, meta.enTitle);
  const sub =
    mode === "folder"
      ? activePinnedFolder?.path ?? tr(meta.zhSub, meta.enSub)
      : tr(meta.zhSub, meta.enSub);
  const Icon = meta.icon;
  const sorts = SORTS.filter(
    (s) =>
      (s.key !== "manual" || ((mode === "library" || mode === "liked") && !showGrid)) &&
      (!showGrid || s.key !== "album")
  ).map((s) => ({
    value: s.key,
    label: showGrid && s.key === "duration" ? tr("曲目数", "Tracks") : tr(s.zh, s.en),
  }));
  const SortArrow = dir === 1 ? ArrowUp : ArrowDown;

  return (
    <>
      <div className={`flex items-center justify-between gap-4 ${isSheep ? "sheep-library-heading" : ""}`}>
        <div className={isSheep ? "sheep-library-title min-w-0 anim-rise" : "min-w-0 anim-rise"}>
          {(!isSheep || mode === "folder" || (mode === "library" && scan.active)) && (
            <div
              className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-3)] tracking-widest uppercase mb-1 min-w-0"
              title={mode === "folder" ? activePinnedFolder?.path : undefined}
            >
              <Icon size={12} className="text-[var(--accent)] shrink-0" />
              <span
                className={
                  mode === "folder" ? "truncate normal-case tracking-normal font-medium" : ""
                }
              >
                {sub}
              </span>
              {mode === "library" && scan.active && (
                <span className="text-[var(--accent)] tracking-normal flex items-center gap-1.5 ml-1 shrink-0">
                  · <LoaderSpin /> {tr("扫描中", "Scanning")}{" "}
                  {scan.total ? `${scan.done}/${scan.total}` : ""}
                </span>
              )}
            </div>
          )}
          <div className={isSheep ? "sheep-heading-info" : "flex items-baseline gap-3"}>
            <h1
              className={`text-[28px] font-extrabold leading-none tracking-tight text-[var(--ink)] truncate ${
                isSheep ? "sheep-display-title" : ""
              }`}
            >
              {title}
            </h1>
            {isSheep && (
              <span className="sheep-year-stamp" aria-hidden="true">
                <span>丁</span>
                <span>未</span>
              </span>
            )}
            <div className="flex items-center gap-2 text-[12px] text-[var(--ink-2)] shrink-0">
              <span className="tabular-nums">
                {tr(
                  `${totalCount} 首`,
                  `${totalCount} ${totalCount === 1 ? "track" : "tracks"}`,
                )}
              </span>
              {totalSecs > 0 && (
                <>
                  <span className="w-1 h-1 rounded-full bg-[var(--ink-3)]" />
                  <span className="tabular-nums">{totalDesc}</span>
                </>
              )}
            </div>
          </div>
          {mode === "library" && !hasFolders && !scan.active && (
            <p className="text-[12px] text-[var(--ink-3)] mt-2">
              {tr(
                "添加音乐文件夹，或直接把文件 / 文件夹拖进窗口",
                "Add a music folder, or drag and drop audio files / folders here",
              )}
            </p>
          )}
        </div>

        {isSheep && <SheepHeaderScenic />}

        {/* 资料库右上角：歌曲/专辑/艺术家视图切换 + 目录分类折叠开关 */}
        {mode === "library" && (
          <div className="flex items-center gap-2 shrink-0">
            <div
              className={
                isSkeuo
                  ? "flex items-center p-0.5 rounded-xl bg-[var(--sk-groove-bg)] border border-[var(--sk-groove-border)] shadow-[var(--sk-groove-shadow)]"
                  : "flex items-center p-0.5 rounded-xl bg-[var(--shade)] border border-[var(--line)]"
              }
            >
              {(
                [
                  { key: "tracks", zh: "歌曲", en: "Tracks", icon: ListMusic },
                  { key: "albums", zh: "专辑", en: "Albums", icon: Disc3 },
                  { key: "artists", zh: "艺术家", en: "Artists", icon: Users },
                ] as const
              ).map(({ key, zh, en, icon: TabIcon }) => {
                const active = libraryTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => switchLibraryTab(key)}
                    className={`h-7 px-2.5 rounded-lg flex items-center gap-1.5 text-[11.5px] transition-all ${
                      active
                        ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold shadow-sm"
                        : "text-[var(--ink-3)] hover:text-[var(--ink)]"
                    }`}
                  >
                    <TabIcon size={12.5} />
                    {tr(zh, en)}
                  </button>
                );
              })}
            </div>
            {hasFolderRoots && !showFolderRail && selectedFolder && (
              <button
                type="button"
                onClick={onClearSelectedFolder}
                title={tr("点击清除目录筛选，回到全部歌曲", "Click to clear folder filter")}
                className={`chip !px-2.5 !py-1.5 !text-[11.5px] flex items-center gap-1.5 max-w-[180px] ${
                  isSkeuo
                    ? "active"
                    : "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                }`}
              >
                <FolderOpen size={12} className="shrink-0" />
                <span className="truncate">{selectedFolder.name}</span>
                <X size={11} className="shrink-0 opacity-80" />
              </button>
            )}
            {hasFolderRoots && (
              <button
                type="button"
                onClick={onToggleFolderRail}
                title={
                  showFolderRail
                    ? tr("收起左侧目录分类栏", "Hide folder tree")
                    : tr("展开左侧目录分类栏（按本地文件夹分类浏览）", "Show folder tree")
                }
                className={
                  isSkeuo
                    ? `btn-secondary !px-3 !py-1.5 !text-[12px] ${
                        showFolderRail ? "!text-[var(--accent-strong)]" : ""
                      }`
                    : `btn-secondary !px-3 !py-1.5 !text-[12px] ${
                        showFolderRail
                          ? "!text-[var(--accent-strong)] !border-[var(--accent)] !bg-[var(--accent-weak)]"
                          : ""
                      }`
                }
                style={
                  isSkeuo && showFolderRail
                    ? {
                        background: "var(--sk-pressed-bg)",
                        borderColor: "var(--sk-pressed-border)",
                        boxShadow: "var(--sk-pressed-shadow)",
                      }
                    : undefined
                }
              >
                <FolderTree size={13} />
                {tr("目录分类", "Folders")}
              </button>
            )}
          </div>
        )}

        {/* 固定目录页右上角：打开目录 / 另存为普通歌单 / 移出播放列表区 */}
        {mode === "folder" && activePinnedFolder && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              className="btn-secondary !px-2.5 !py-1.5 !text-[12px]"
              onClick={() =>
                api.openFolder(activePinnedFolder.path).catch((e) => onToastError(String(e)))
              }
              title={tr("在系统文件管理器中打开此目录", "Open in file manager")}
            >
              <FolderOpen size={13} />
              {tr("打开目录", "Open Folder")}
            </button>
            <button
              type="button"
              className="btn-secondary !px-2.5 !py-1.5 !text-[12px]"
              disabled={sortedTracksCount === 0}
              onClick={() =>
                onConvertFolderToPlaylist(activePinnedFolder.path, activePinnedFolder.name)
              }
              title={tr(
                "将本目录歌曲另存为一个可自由编辑的普通播放列表",
                "Save tracks in this folder as a regular editable playlist",
              )}
            >
              <ListMusic size={13} />
              {tr("另存为歌单", "Save as Playlist")}
            </button>
            <button
              type="button"
              className="btn-ghost !px-2.5 !py-1.5 !text-[12px] text-[var(--ink-3)] hover:!text-[#e0533f]"
              onClick={() => onUnpinFolder(activePinnedFolder.key)}
              title={tr(
                "从侧边栏播放列表区移出（不会删除本地音乐文件）",
                "Remove from Playlists sidebar (files on disk are untouched)",
              )}
            >
              <Trash2 size={13} />
              {tr("移出", "Remove")}
            </button>
          </div>
        )}
      </div>

      {/* 统一控制栏：窄窗自动优雅折行，宽屏单行排布 */}
      <div className="flex items-center gap-2 gap-y-2 mt-3.5 w-full flex-wrap min-w-0">
        {hasPlayable && (
          <>
            <button
              className="btn-primary shrink-0 !px-3 !py-1.5 !text-[12px]"
              onClick={() => onPlayAll(false)}
            >
              <Play size={13} className="fill-current" />
              {tr("播放全部", "Play All")}
            </button>
            <button
              className="btn-secondary shrink-0 !px-2.5 !py-1.5 !text-[12px]"
              onClick={() => onPlayAll(true)}
            >
              <Shuffle size={13} />
              {tr("随机", "Shuffle")}
            </button>
            {!showGrid && (
              <button
                className={`btn-secondary shrink-0 !px-2.5 !py-1.5 !text-[12px] ${
                  batchMode ? "!text-[var(--accent)] !border-[var(--accent)]" : ""
                }`}
                disabled={manualActive}
                title={
                  manualActive
                    ? tr("手动排序模式下不可多选", "Batch select disabled in Manual sort")
                    : tr(
                        "批量选择：加入播放列表 / 队列 / 下载",
                        "Batch select: add to playlist, queue, or download",
                      )
                }
                onClick={onToggleBatch}
              >
                <ListChecks size={13} />
                {batchMode ? tr("退出批量", "Exit Batch") : tr("批量管理", "Batch")}
              </button>
            )}

            <div className="w-px h-4 bg-[var(--line)] mx-0.5 shrink-0" />
          </>
        )}

        {/* 窄窗下与排序标签共用选项，给搜索框留出空间。 */}
        {isSheep && (
          <div className="sheep-sort-menu">
            <Select
              value={sorts.some((s) => s.value === sortKey) ? sortKey : "title"}
              options={sorts}
              onChange={onSort}
            />
            {sortKey !== "manual" && (
              <button
                type="button"
                className="btn-ghost w-7 h-8"
                title={dir === 1 ? tr("改为降序", "Sort descending") : tr("改为升序", "Sort ascending")}
                onClick={() => onSort(sortKey)}
              >
                <SortArrow size={14} />
              </button>
            )}
          </div>
        )}
        <div className={`flex items-center gap-1 flex-wrap ${isSheep ? "sheep-sort-chips" : ""}`}>
          <span className="text-[11px] text-[var(--ink-3)] mr-0.5 shrink-0">
            {tr("排序", "Sort")}
          </span>
          {sorts.map(({ value, label }) => (
            <button
              key={value}
              onClick={() => onSort(value)}
              className={`chip shrink-0 !px-2.5 !py-1 !text-[11.5px] ${
                isSkeuo
                  ? sortKey === value
                    ? "active"
                    : ""
                  : sortKey === value
                    ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                    : "text-[var(--ink-3)] hover:text-[var(--ink-2)] hover:bg-[var(--shade-hover)]"
              }`}
            >
              {value === "manual" && <MoveVertical size={11} className="mr-0.5 -ml-0.5 inline" />}
              {label}
              {sortKey === value && value !== "manual" && (
                <span className="ml-0.5">{dir === 1 ? "↑" : "↓"}</span>
              )}
            </button>
          ))}
          {manualActive && !showGrid && (
            <span className="text-[10px] text-[var(--ink-3)] ml-0.5 shrink-0">
              {tr("可拖动调序", "Drag to reorder")}
            </span>
          )}
        </div>

        {/* 右侧搜索框 */}
        <div className="relative ml-auto min-w-[150px] max-w-[240px] flex-1">
          <Search
            size={13}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ink-3)]"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              isSheep
                ? tr("搜索歌曲、专辑或歌手 (Ctrl+F)", "Tracks, albums, artists (Ctrl+F)")
                : tr("搜索歌曲、专辑… (Ctrl+F)", "Search tracks, albums… (Ctrl+F)")
            }
            className={
              isLiquid
                ? "w-full h-8 rounded-xl liquid-input pl-8 pr-7 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
                : isSheep
                  ? "w-full h-8 rounded-xl sheep-input pl-8 pr-7 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none"
                  : "w-full h-8 rounded-lg bg-[var(--shade)] border border-[var(--line)] pl-8 pr-7 text-[12px] text-[var(--ink)] placeholder:text-[var(--ink-3)] outline-none focus:border-[var(--accent)]"
            }
          />
          {search && (
            <button
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--ink-3)] hover:text-[var(--ink)]"
              onClick={() => setSearch("")}
              title={tr("清除搜索", "Clear search")}
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>
    </>
  );
}
