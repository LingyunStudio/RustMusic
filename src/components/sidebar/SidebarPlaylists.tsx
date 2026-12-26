import {
  Check,
  Download,
  Folder,
  FolderOpen,
  ListChecks,
  ListMusic,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MenuSurface } from "../MenuSurface";
import { createPortal } from "react-dom";
import { api } from "../../api";
import { useDragList } from "../../hooks/useDragList";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import type { OnlineDownloadRow } from "../../types";
import { clampMenuPos } from "../../utils";
import { countTracksInFolder } from "../../utils/libraryFolders";
import { ConfirmModal, InputModal, PlaylistDownloadConfirmModal } from "../Dialogs";
import { SheepRuyiDivider } from "../sheep/SheepArt";

export function SidebarPlaylists({
  sidebarCollapsed,
  isSkeuo,
  isLiquid,
  isSheep = false,
}: {
  sidebarCollapsed: boolean;
  isSkeuo: boolean;
  isLiquid: boolean;
  isSheep?: boolean;
}) {
  const { tr } = useI18n();
  const view = useStore((s) => s.view);
  const viewParam = useStore((s) => s.viewParam);
  const activeFolderKey = useStore((s) => s.activeFolderKey);
  const setView = useStore((s) => s.setView);
  const openFolderView = useStore((s) => s.openFolderView);
  const playlists = useStore((s) => s.playlists);
  const ensurePlaylistEntries = useStore((s) => s.ensurePlaylistEntries);
  const pinnedFolders = useStore((s) => s.pinnedFolders);
  const unpinFolderFromPlaylists = useStore((s) => s.unpinFolderFromPlaylists);
  const renamePinnedFolder = useStore((s) => s.renamePinnedFolder);
  const convertFolderToPlaylist = useStore((s) => s.convertFolderToPlaylist);
  const tracks = useStore((s) => s.tracks);
  const reorderPlaylists = useStore((s) => s.reorderPlaylists);
  const renamePlaylist = useStore((s) => s.renamePlaylist);
  const deletePlaylist = useStore((s) => s.deletePlaylist);
  const deletePlaylists = useStore((s) => s.deletePlaylists);
  const downloadPlaylistBatch = useStore((s) => s.downloadPlaylistBatch);
  const batchDownload = useStore((s) => s.batchDownload);
  const toast = useStore((s) => s.toast);

  const [plModalOpen, setPlModalOpen] = useState(false);
  const [dlPlaylistTarget, setDlPlaylistTarget] = useState<{
    name: string;
    rows: OnlineDownloadRow[];
    localCount: number;
  } | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batchSel, setBatchSel] = useState<Set<number>>(new Set());
  const [confirmBatchDel, setConfirmBatchDel] = useState(false);
  useEffect(() => {
    if (!sidebarCollapsed) return;
    setBatchMode(false);
    setBatchSel(new Set());
    setConfirmBatchDel(false);
  }, [sidebarCollapsed]);
  const [menu, setMenu] = useState<{ x: number; y: number; id: number } | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; key: string } | null>(null);
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<{ key: string; name: string } | null>(null);
  const [confirmDel, setConfirmDel] = useState<number | null>(null);

  const { rowProps } = useDragList((from, to) => {
    const ids = playlists.map((p) => p.id);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    void reorderPlaylists(ids);
  });

  const pinnedCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of pinnedFolders) {
      m.set(f.key, countTracksInFolder(tracks, f.path));
    }
    return m;
  }, [pinnedFolders, tracks]);

  return (
    <>
      {sidebarCollapsed ? (
        <div className="my-3 mx-2 border-t border-[var(--line)] flex flex-col items-center pt-2.5 gap-1">
          <button
            type="button"
            onClick={() => setPlModalOpen(true)}
            className="btn-ghost w-9 h-8 rounded-xl text-[var(--ink-3)] hover:text-[var(--ink)]"
            title={tr("新建播放列表", "New Playlist")}
          >
            <Plus size={15} />
          </button>
        </div>
      ) : (
        <>
          {isSheep && <SheepRuyiDivider className="mt-5 mb-2.5" />}
          <div
            className={
              isSkeuo
                ? "mt-6 mb-2 px-2 flex items-center justify-between"
                : isLiquid
                  ? "mt-6 mb-2 px-3 flex items-center justify-between"
                  : isSheep
                    ? "mt-1 mb-2 px-2.5 flex items-center justify-between"
                    : "mt-7 mb-2 px-3 flex items-center justify-between"
            }
          >
            <span
              className={`text-[10.5px] font-semibold text-[var(--ink-3)] tracking-[0.18em] ${
                isSheep ? "sheep-serif !text-[12px] !text-[var(--sheep-cloud-ink)]" : ""
              }`}
            >
              {batchMode
                ? tr(`已选 ${batchSel.size} 个`, `${batchSel.size} Selected`)
                : isSheep
                  ? tr("我的歌单", "Playlists")
                  : tr("播放列表", "PLAYLISTS")}
            </span>
          <div className="flex items-center gap-1">
            {batchMode ? (
              <>
                <button
                  className="btn-ghost text-[10.5px] px-1.5 h-6 rounded"
                  onClick={() => {
                    if (batchSel.size === playlists.length) setBatchSel(new Set());
                    else setBatchSel(new Set(playlists.map((p) => p.id)));
                  }}
                  title={
                    batchSel.size === playlists.length
                      ? tr("取消全选", "Deselect All")
                      : tr("全选", "Select All")
                  }
                >
                  {batchSel.size === playlists.length ? tr("取消", "None") : tr("全选", "All")}
                </button>
                <button
                  className="btn-ghost w-6 h-6 rounded text-[#e0533f] hover:bg-[#e0533f]/10 disabled:opacity-30"
                  title={tr("删除所选歌单", "Delete Selected Playlists")}
                  disabled={batchSel.size === 0}
                  onClick={() => setConfirmBatchDel(true)}
                >
                  <Trash2 size={13} />
                </button>
                <button
                  className="btn-ghost w-6 h-6 rounded text-[var(--ink-3)]"
                  title={tr("退出批量模式", "Exit Batch Mode")}
                  onClick={() => {
                    setBatchMode(false);
                    setBatchSel(new Set());
                  }}
                >
                  <X size={13} />
                </button>
              </>
            ) : (
              <>
                <button
                  className={
                    isSkeuo
                      ? "btn-ghost w-6 h-6 rounded-lg text-[var(--ink-3)] hover:text-[var(--ink)] disabled:opacity-40"
                      : isLiquid
                        ? "btn-ghost w-7 h-7 rounded-xl text-[var(--ink-3)] hover:text-[var(--ink)] disabled:opacity-40"
                        : "btn-ghost w-7 h-7 rounded-lg text-[var(--ink-3)] hover:text-[var(--ink)] disabled:opacity-40"
                  }
                  title={tr("批量删除歌单", "Batch Delete Playlists")}
                  disabled={playlists.length === 0}
                  onClick={() => {
                    setBatchMode(true);
                    setBatchSel(new Set());
                  }}
                >
                  <ListChecks size={isSkeuo ? 13 : 14} />
                </button>
                <button
                  className={
                    isSkeuo
                      ? "btn-ghost w-6 h-6 rounded-lg"
                      : isLiquid
                        ? "btn-ghost w-7 h-7 rounded-xl text-[var(--ink-3)] hover:text-[var(--ink)]"
                        : "btn-ghost w-7 h-7 rounded-lg"
                  }
                  title={tr("新建播放列表", "New Playlist")}
                  onClick={() => setPlModalOpen(true)}
                >
                  <Plus size={isSkeuo ? 14 : 15} />
                </button>
              </>
            )}
          </div>
        </div>
        </>
      )}

      <div className="flex flex-col gap-1">
        {playlists.length > 0 && (
          <div className="flex flex-col gap-1">
            {playlists.map((p, i) => {
              const active = view === "playlist" && viewParam === p.id;
              const checked = batchMode && batchSel.has(p.id);
              const originTip =
                p.originName && p.originName !== p.name
                  ? tr(
                      `原名：${p.originName}（长按可拖动排序）`,
                      `Original: ${p.originName} (hold & drag to reorder)`,
                    )
                  : tr("长按可拖动排序", "Hold & drag to reorder");
              return (
                <div key={p.id} {...(batchMode ? {} : rowProps(i))}>
                  <div
                    role="button"
                    aria-current={active ? "page" : undefined}
                    tabIndex={-1}
                    title={
                      sidebarCollapsed
                        ? `${p.name} (${p.entryCount ?? p.entries.length})`
                        : batchMode
                          ? undefined
                          : originTip
                    }
                    onClick={() => {
                      if (batchMode && !sidebarCollapsed) {
                        setBatchSel((prev) => {
                          const next = new Set(prev);
                          if (next.has(p.id)) next.delete(p.id);
                          else next.add(p.id);
                          return next;
                        });
                      } else {
                        setView("playlist", p.id);
                      }
                    }}
                    onContextMenu={(ev) => {
                      if (batchMode && !sidebarCollapsed) return;
                      ev.preventDefault();
                      setMenu({ x: ev.clientX, y: ev.clientY, id: p.id });
                    }}
                    className={
                      sidebarCollapsed
                        ? `nav-item h-9 w-full rounded-xl flex items-center justify-center transition-all cursor-pointer ${
                            active
                              ? "bg-[var(--accent-weak)] text-[var(--accent-strong)]"
                              : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                          }`
                        : isSkeuo
                          ? `nav-item h-9 pl-2.5 pr-2 rounded-lg flex items-center gap-2 text-[12.5px] transition-all cursor-pointer ${
                              checked
                                ? "bg-[var(--accent-weak)] text-[var(--accent-strong)]"
                                : active
                                  ? "text-[var(--ink)] font-semibold"
                                  : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                            }`
                          : isLiquid
                            ? `nav-item h-9 pl-3 pr-2.5 rounded-xl flex items-center gap-2.5 text-[13px] transition-all cursor-pointer ${
                                checked
                                  ? "bg-[var(--accent-weak)] text-[var(--accent-strong)]"
                                  : active
                                    ? "bg-[var(--shade-strong)] text-[var(--ink)] font-medium"
                                    : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                              }`
                            : `nav-item h-10 pl-3 pr-3 rounded-xl flex items-center gap-2.5 text-[13px] transition-all cursor-pointer ${
                                checked
                                  ? "bg-[var(--accent-weak)] text-[var(--accent-strong)]"
                                  : active
                                    ? "bg-[var(--shade-strong)] text-[var(--ink)]"
                                    : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                              }`
                    }
                    style={
                      isSkeuo && active
                        ? {
                            background: "var(--sk-pressed-bg)",
                            border: "1px solid var(--sk-pressed-border)",
                            boxShadow: "var(--sk-pressed-shadow)",
                          }
                        : isSheep && active
                          ? {
                              background: "var(--sheep-nav-active-bg)",
                              border: "1px solid var(--sheep-nav-active-border)",
                            }
                          : undefined
                    }
                  >
                    {batchMode ? (
                      <span
                        className={`selection-box w-[17px] h-[17px] rounded-[5px] border flex items-center justify-center shrink-0 transition-colors ${
                          checked
                            ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-on)]"
                            : "border-[var(--line)]"
                        }`}
                      >
                        {checked && <Check size={12} strokeWidth={3} />}
                      </span>
                    ) : (
                      <ListMusic
                        size={isSkeuo ? 14 : 15}
                        className={
                          active
                            ? isSkeuo || isLiquid
                              ? "text-[var(--accent-strong)]"
                              : "text-[var(--accent)]"
                            : "text-[var(--ink-3)]"
                        }
                      />
                    )}
                    {!sidebarCollapsed && <span className="truncate">{p.name}</span>}
                    {!sidebarCollapsed && (
                      <span
                        className={`ml-auto ${
                          isSkeuo || isLiquid ? "text-[11px]" : "text-[11.5px]"
                        } text-[var(--ink-3)] tabular-nums`}
                      >
                        {p.entryCount ?? p.entries.length}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!sidebarCollapsed && !playlists.length && !pinnedFolders.length && (
          <button
            onClick={() => setPlModalOpen(true)}
            className={
              isSkeuo
                ? "mx-1 h-9 rounded-lg border border-dashed border-[var(--sk-divider)] text-[11.5px] text-[var(--ink-3)] hover:text-[var(--ink-2)] hover:border-[var(--accent)] transition-colors flex items-center justify-center"
                : isLiquid
                  ? "mx-1 h-10 rounded-xl border border-dashed border-[var(--line)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink-2)] hover:border-[var(--accent-soft)] transition-colors"
                  : "mx-1 h-10 rounded-xl border border-dashed border-[rgba(243,233,216,0.14)] text-[12px] text-[var(--ink-3)] hover:text-[var(--ink-2)] hover:border-[rgba(243,233,216,0.26)] transition-colors"
            }
          >
            {tr("+ 创建播放列表", "+ New Playlist")}
          </button>
        )}

        {pinnedFolders.length > 0 && (
          <>
            {playlists.length > 0 && (
              <div
                className={
                  isSkeuo
                    ? "my-1.5 mx-2 border-t border-[var(--sk-divider)] shadow-[0_1px_0_var(--sk-divider-hi)]"
                    : "my-1.5 mx-2.5 border-t border-[var(--line)]"
                }
              />
            )}
            {pinnedFolders.map((f) => {
              const active = view === "folder" && activeFolderKey === f.key;
              const count = pinnedCounts.get(f.key) ?? 0;
              return (
                <div
                  key={f.key}
                  role="button"
                  aria-current={active ? "page" : undefined}
                  tabIndex={-1}
                  title={tr(
                    `本地目录：${f.path}（右键可重命名/打开/移出）`,
                    `Local folder: ${f.path} (right-click for options)`,
                  )}
                  onClick={() => {
                    if (!batchMode) openFolderView(f.key);
                  }}
                  onContextMenu={(ev) => {
                    if (batchMode) return;
                    ev.preventDefault();
                    setFolderMenu({ x: ev.clientX, y: ev.clientY, key: f.key });
                  }}
                  className={
                    sidebarCollapsed
                      ? `nav-item relative h-9 w-full rounded-xl flex items-center justify-center transition-all cursor-pointer ${
                          active
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)]"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                      : isSkeuo
                        ? `nav-item relative h-9 pl-2.5 pr-2 rounded-lg flex items-center gap-2 text-[12.5px] transition-all cursor-pointer ${
                            batchMode ? "opacity-45 pointer-events-none" : ""
                          } ${
                            active
                              ? "text-[var(--ink)] font-semibold"
                              : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                          }`
                        : isLiquid
                          ? `nav-item relative h-9 pl-3 pr-2.5 rounded-xl flex items-center gap-2.5 text-[13px] transition-all cursor-pointer ${
                              batchMode ? "opacity-45 pointer-events-none" : ""
                            } ${
                              active
                                ? "bg-[var(--shade-strong)] text-[var(--ink)] font-medium"
                                : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                            }`
                          : `nav-item relative h-10 pl-3 pr-3 rounded-xl flex items-center gap-2.5 text-[13px] transition-all cursor-pointer ${
                              batchMode ? "opacity-45 pointer-events-none" : ""
                            } ${
                              active
                                ? "bg-[var(--shade-strong)] text-[var(--ink)]"
                                : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                            }`
                  }
                  style={
                    isSkeuo && active
                      ? {
                          background: "var(--sk-pressed-bg)",
                          border: "1px solid var(--sk-pressed-border)",
                          boxShadow: "var(--sk-pressed-shadow)",
                        }
                      : isSheep && active
                        ? {
                            background: "var(--sheep-nav-active-bg)",
                            border: "1px solid var(--sheep-nav-active-border)",
                          }
                        : undefined
                  }
                >
                  {active ? (
                    <FolderOpen
                      size={isSkeuo ? 14 : 15}
                      className={
                        isSkeuo || isLiquid
                          ? "text-[var(--accent-strong)] shrink-0"
                          : "text-[var(--accent)] shrink-0"
                      }
                    />
                  ) : (
                    <Folder size={isSkeuo ? 14 : 15} className="text-[var(--ink-3)] shrink-0" />
                  )}
                  {!sidebarCollapsed && <span className="truncate">{f.name}</span>}
                  {!sidebarCollapsed && (
                    <span
                      className={`ml-auto ${
                        isSkeuo || isLiquid ? "text-[11px]" : "text-[11.5px]"
                      } text-[var(--ink-3)] tabular-nums`}
                    >
                      {count}
                    </span>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* 弹窗与右键菜单 */}
      <InputModal
        open={plModalOpen}
        title={tr("新建播放列表", "New Playlist")}
        placeholder={tr("播放列表名称", "Playlist name")}
        confirmText={tr("创建", "Create")}
        onClose={() => setPlModalOpen(false)}
        onConfirm={(name) => useStore.getState().createPlaylist(name)}
      />

      <InputModal
        open={renaming != null}
        title={tr("重命名播放列表", "Rename Playlist")}
        initialValue={renaming?.name}
        confirmText={tr("重命名", "Rename")}
        onClose={() => setRenaming(null)}
        onConfirm={(name) => {
          if (renaming) void renamePlaylist(renaming.id, name);
        }}
      />

      {menu &&
        createPortal(
          <MenuSurface
            region="menu"
            className={`fixed z-[75] w-[150px] glass-strong ${isLiquid ? "!rounded-2xl" : "rounded-xl"} p-1.5 shadow-2xl anim-menu`}
            style={(() => {
              const p = clampMenuPos(menu.x, menu.y, 160, 145);
              return { left: p.x, top: p.y };
            })()}
            onMouseDown={(ev) => ev.stopPropagation()}
            onDismiss={() => {
              setMenu(null);
              setConfirmDel(null);
            }}
          >
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left disabled:opacity-40"
              disabled={batchDownload != null}
              onClick={async () => {
                const pl = playlists.find((p) => p.id === menu.id);
                setMenu(null);
                if (!pl) return;
                const entries = await ensurePlaylistEntries(pl.id);
                const online = entries
                  .filter((e) => e.kind !== "local")
                  .map((e) => ({
                    kind: e.kind,
                    id: e.kind === "netease" ? Number(e.onlineId ?? 0) : (e.onlineId ?? ""),
                    name: e.title,
                    artist: e.artist,
                    album: e.album,
                    cover: e.cover,
                    durationMs: Math.round(e.duration * 1000),
                    mediaMid: e.mediaMid,
                  }));
                if (!online.length) {
                  toast(
                    tr("该歌单全部为本地歌曲，无需下载", "All tracks in this playlist are local files"),
                    "info",
                  );
                  return;
                }
                setDlPlaylistTarget({
                  name: pl.name,
                  rows: online,
                  localCount: entries.length - online.length,
                });
              }}
            >
              <Download size={13} className="text-[var(--ink-3)]" />
              {tr("下载歌单", "Download Playlist")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                const pl = playlists.find((p) => p.id === menu.id);
                if (pl) setRenaming({ id: pl.id, name: pl.name });
                setMenu(null);
              }}
            >
              <Pencil size={13} className="text-[var(--ink-3)]" />
              {tr("重命名", "Rename")}
            </button>
            {confirmDel === menu.id ? (
              <button
                className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[#e0533f] hover:bg-[var(--shade-strong)] text-left"
                onClick={() => {
                  void deletePlaylist(menu.id);
                  setMenu(null);
                  setConfirmDel(null);
                }}
                title={tr(
                  "再次确认删除（歌单内条目一并移除）",
                  "Click again to confirm deletion (removes entries)",
                )}
              >
                <Trash2 size={13} />
                {tr("确认删除？", "Confirm Delete?")}
              </button>
            ) : (
              <button
                className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
                onClick={() => setConfirmDel(menu.id)}
              >
                <Trash2 size={13} className="text-[var(--ink-3)]" />
                {tr("删除", "Delete")}
              </button>
            )}
          </MenuSurface>,
          document.body,
        )}

      <ConfirmModal
        open={confirmBatchDel}
        title={tr("批量删除播放列表", "Delete Playlists")}
        danger
        confirmText={tr(`确认删除 (${batchSel.size} 个)`, `Delete (${batchSel.size})`)}
        onClose={() => setConfirmBatchDel(false)}
        onConfirm={async () => {
          const ids = Array.from(batchSel);
          if (ids.length) {
            await deletePlaylists(ids);
            if (view === "playlist" && viewParam != null && batchSel.has(viewParam)) {
              setView("library");
            }
            setBatchSel(new Set());
            setBatchMode(false);
          }
          setConfirmBatchDel(false);
        }}
      >
        <p className="text-[13px] text-[var(--ink)] font-medium mb-1.5">
          {tr(
            `确定删除选中的 ${batchSel.size} 个播放列表？`,
            `Delete the ${batchSel.size} selected playlist(s)?`,
          )}
        </p>
        <p className="text-[12px] text-[var(--ink-3)]">
          {tr(
            "注意：列表中的条目引用将被移除，但本地歌曲源文件不会受任何影响。",
            "Note: Playlist entries will be removed, but local audio files on disk will not be affected.",
          )}
        </p>
      </ConfirmModal>

      <InputModal
        open={renamingFolder != null}
        title={tr("重命名目录显示名", "Rename Folder Label")}
        initialValue={renamingFolder?.name}
        confirmText={tr("保存", "Save")}
        onClose={() => setRenamingFolder(null)}
        onConfirm={(name) => {
          if (renamingFolder) renamePinnedFolder(renamingFolder.key, name);
        }}
      />

      {folderMenu &&
        createPortal(
          <MenuSurface
            region="menu"
            className={`fixed z-[75] w-[176px] glass-strong ${
              isLiquid ? "!rounded-2xl" : "rounded-xl"
            } p-1.5 shadow-2xl anim-menu border border-[var(--line)]`}
            style={(() => {
              const p = clampMenuPos(folderMenu.x, folderMenu.y, 176, 165);
              return { left: p.x, top: p.y };
            })()}
            onMouseDown={(ev) => ev.stopPropagation()}
            onDismiss={() => setFolderMenu(null)}
          >
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                const f = pinnedFolders.find((x) => x.key === folderMenu.key);
                if (f) setRenamingFolder({ key: f.key, name: f.name });
                setFolderMenu(null);
              }}
            >
              <Pencil size={13} className="text-[var(--ink-3)]" />
              {tr("重命名显示名", "Rename Label")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                const f = pinnedFolders.find((x) => x.key === folderMenu.key);
                if (f) void convertFolderToPlaylist(f.path, f.name);
                setFolderMenu(null);
              }}
            >
              <ListMusic size={13} className="text-[var(--ink-3)]" />
              {tr("另存为普通歌单", "Save as Playlist")}
            </button>
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[var(--ink)] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                const f = pinnedFolders.find((x) => x.key === folderMenu.key);
                if (f) api.openFolder(f.path).catch((e) => toast(String(e), "error"));
                setFolderMenu(null);
              }}
            >
              <FolderOpen size={13} className="text-[var(--ink-3)]" />
              {tr("打开所在目录", "Open Folder")}
            </button>
            <div className="my-1 border-t border-[var(--line)]" />
            <button
              className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] text-[#e0533f] hover:bg-[var(--shade-strong)] text-left"
              onClick={() => {
                unpinFolderFromPlaylists(folderMenu.key);
                setFolderMenu(null);
              }}
            >
              <Trash2 size={13} />
              {tr("移出播放列表区", "Remove from Playlists")}
            </button>
          </MenuSurface>,
          document.body,
        )}

      <PlaylistDownloadConfirmModal
        open={dlPlaylistTarget != null}
        playlistName={dlPlaylistTarget?.name ?? ""}
        onlineCount={dlPlaylistTarget?.rows.length ?? 0}
        localCount={dlPlaylistTarget?.localCount ?? 0}
        onClose={() => setDlPlaylistTarget(null)}
        onConfirm={() => {
          if (!dlPlaylistTarget) return;
          void downloadPlaylistBatch(dlPlaylistTarget.name, dlPlaylistTarget.rows, {
            skippedLocal: dlPlaylistTarget.localCount,
          });
        }}
      />
    </>
  );
}
