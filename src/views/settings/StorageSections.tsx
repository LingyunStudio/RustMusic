import { useEffect, useState } from "react";
import { Folder, FolderOpen, FolderPlus, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../../api";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import { clearRemoteCoverCache } from "../../utils";
import { CACHE_LIMITS, fmtCache } from "./SettingsControls";

export function StorageSections({
  sectionClass,
  labelClass,
}: {
  sectionClass: string;
  labelClass: string;
}) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isSkeuo = uiTheme === "skeuo";
  const isLiquid = uiTheme === "liquid";
  const folders = useStore((s) => s.folders);
  const scan = useStore((s) => s.scan);
  const addFolderByDialog = useStore((s) => s.addFolderByDialog);
  const removeFolder = useStore((s) => s.removeFolder);
  const rescan = useStore((s) => s.rescan);
  const clearCache = useStore((s) => s.clearCache);
  const cacheLimit = useStore((s) => s.cacheLimit);
  const setCacheLimit = useStore((s) => s.setCacheLimit);
  const cacheBytes = useStore((s) => s.cacheBytes);

  const [saveDir, setSaveDir] = useState("");
  const [saveDirDefault, setSaveDirDefault] = useState("");
  const [cacheDir, setCacheDir] = useState("");
  const [cacheDirIsCustom, setCacheDirIsCustom] = useState(false);
  const [cacheMigrating, setCacheMigrating] = useState(false);

  useEffect(() => {
    api
      .saveDirGet()
      .then((d) => {
        setSaveDir(d.dir);
        setSaveDirDefault(d.default);
      })
      .catch(() => {});
    api
      .getCacheDir()
      .then((c) => {
        setCacheDir(c.dir);
        setCacheDirIsCustom(c.isCustom);
      })
      .catch(() => {});
    useStore.getState().refreshCacheBytes();
  }, []);

  const pickSaveDir = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: true,
        multiple: false,
        title: tr("选择下载保存目录", "Select Download Folder"),
      });
      if (!selected || typeof selected !== "string") return;
      await api.saveDirSet(selected);
      setSaveDir(selected);
      useStore.getState().toast(tr("下载目录已更新", "Download folder updated"), "success");
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    }
  };

  const applyCacheDir = async (nextDir: string | null) => {
    if (cacheMigrating) return;
    setCacheMigrating(true);
    try {
      const res = await api.setCacheDir(nextDir);
      setCacheDir(res.dir);
      setCacheDirIsCustom(res.isCustom);
      clearRemoteCoverCache();
      useStore.getState().refreshCacheBytes();
      const baseMsg =
        res.moved > 0
          ? tr(
              `缓存目录已更新，已迁移 ${res.moved} 个缓存文件`,
              `Cache folder updated; migrated ${res.moved} ${res.moved === 1 ? "file" : "files"}`
            )
          : tr("缓存目录已更新", "Cache folder updated");
      const fullMsg =
        res.skipped > 0
          ? `${baseMsg}${tr(
              `（${res.skipped} 个正在使用的文件保留在原处）`,
              ` (${res.skipped} in-use ${res.skipped === 1 ? "file" : "files"} kept at old path)`
            )}`
          : baseMsg;
      useStore.getState().toast(fullMsg, "success");
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      setCacheMigrating(false);
    }
  };

  const pickCacheDir = async () => {
    if (cacheMigrating) return;
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: true,
        multiple: false,
        title: tr("选择缓存目录（旧缓存将自动迁移）", "Select Cache Folder (Existing cache will be migrated)"),
      });
      if (!selected || typeof selected !== "string") return;
      await applyCacheDir(selected);
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    }
  };

  return (
    <>
        {/* 第三行左：音乐文件夹 + 下载保存目录（纵向组合撑满行高，与右侧缓存精确齐底，绝无 L 型缺口） */}
        <div className="flex flex-col gap-4 h-full min-w-0">
        {/* 音乐文件夹 */}
        <section style={{ ["--row-idx" as string]: 5 }} className={`${sectionClass} flex-1 flex flex-col`}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-[14.5px] font-semibold whitespace-nowrap">{tr("音乐文件夹", "Music Folders")}</h2>
            <div className="flex items-center gap-2 flex-wrap">
              {scan.active && (
                <span className="text-[12px] text-[var(--accent)] flex items-center gap-1.5 whitespace-nowrap">
                  <Loader2 size={12} className="animate-spin shrink-0" />
                  {scan.total ? `${scan.done}/${scan.total}` : tr("扫描中…", "Scanning…")}
                </span>
              )}
              <button className="btn-secondary !py-1.5 !px-3 whitespace-nowrap shrink-0" onClick={rescan}>
                <RefreshCw size={12.5} />
                {tr("重新扫描", "Rescan")}
              </button>
              <button className="btn-primary !py-1.5 !px-3 whitespace-nowrap shrink-0" onClick={addFolderByDialog}>
                <FolderPlus size={13} />
                {tr("添加文件夹", "Add Folder")}
              </button>
            </div>
          </div>
          {folders.length ? (
            <div className="flex flex-col gap-1.5">
              {folders.map((f) => (
                <div
                  key={f.id}
                  className={`flex flex-wrap items-center gap-2 py-2 px-3 rounded-lg transition-colors ${
                    isLiquid
                      ? "bg-[var(--shade)] hover:bg-[var(--shade-hover)]"
                      : "bg-white/[0.03] hover:bg-[var(--shade)]"
                  }`}
                >
                  <div className="flex items-center gap-2 flex-1 min-w-[180px]">
                    <Folder size={14} className="text-[var(--ink-2)] shrink-0" />
                    <span
                      className="text-[12.5px] text-[var(--ink)] truncate flex-1 min-w-0"
                      title={f.path}
                    >
                      {f.path}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      className="btn-secondary !py-1 !px-2.5 text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      onClick={() =>
                        api.openFolder(f.path).catch((e) => useStore.getState().toast(String(e), "error"))
                      }
                      title={tr("在文件管理器中打开", "Open in File Manager")}
                    >
                      <FolderOpen size={13} />
                      {tr("打开目录", "Open")}
                    </button>
                    <button
                      className="btn-secondary !py-1 !px-2.5 text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:!text-[#d9463e]"
                      onClick={() => removeFolder(f.id)}
                      title={tr("移除（不会删除文件）", "Remove folder (files stay on disk)")}
                    >
                      <Trash2 size={13} />
                      {tr("移除", "Remove")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[12.5px] text-[var(--ink-2)] py-2 leading-relaxed">
              {tr(
                "还没有添加文件夹。也可以直接把文件 / 文件夹拖进窗口。",
                "No folders added yet. You can also drag and drop files or folders here."
              )}
            </div>
          )}
        </section>

        {/* 下载目录 */}
        <section style={{ ["--row-idx" as string]: 6 }} className={sectionClass}>
          <h2 className="text-[14.5px] font-semibold mb-3">{tr("下载保存目录", "Download Folder")}</h2>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 flex-1 min-w-[180px]">
              <Folder size={14} className="text-[var(--ink-2)] shrink-0" />
              <span
                className="text-[12.5px] text-[var(--ink)] truncate flex-1 min-w-0"
                title={saveDir || saveDirDefault}
              >
                {saveDir || saveDirDefault}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                className="btn-secondary !py-1.5 !px-3 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                onClick={() => {
                  const target = saveDir || saveDirDefault;
                  if (target) {
                    api.openFolder(target).catch((e) => useStore.getState().toast(String(e), "error"));
                  }
                }}
                title={tr("在资源管理器中显示", "Open in File Manager")}
              >
                <FolderOpen size={13} />
                {tr("打开目录", "Open Folder")}
              </button>
              <button className="btn-secondary !py-1.5 !px-3 whitespace-nowrap shrink-0" onClick={pickSaveDir}>
                {tr("更改目录", "Change Folder")}
              </button>
            </div>
          </div>
          <p className="text-[11.5px] text-[var(--ink-3)] mt-2 leading-relaxed">
            {tr(
              "在线歌曲“下载到本地”及歌单批量下载将保存到此目录（歌单自动建同名子目录），并自动加入资料库。",
              'Online tracks and batch playlist downloads are saved here (playlists auto-create subfolders) and added to your library.'
            )}
          </p>
        </section>
        </div>

        {/* 第三行右：缓存 */}
        <section style={{ ["--row-idx" as string]: 7 }} className={`${sectionClass} h-full flex flex-col`}>
          <h2 className="text-[14.5px] font-semibold mb-3">{tr("缓存", "Cache")}</h2>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3.5">
            <span className={labelClass}>
              {tr("缓存目录", "Cache Folder")}
            </span>
            <div className="flex items-center gap-2 flex-1 min-w-[160px]">
              <Folder size={14} className="text-[var(--ink-2)] shrink-0" />
              <span
                className="text-[12.5px] text-[var(--ink)] truncate flex-1 min-w-0"
                title={cacheDir}
              >
                {cacheDir || "…"}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                className="btn-secondary !py-1.5 !px-3 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                disabled={!cacheDir || cacheMigrating}
                onClick={() => {
                  if (cacheDir) {
                    api.openFolder(cacheDir).catch((e) => useStore.getState().toast(String(e), "error"));
                  }
                }}
                title={tr("在文件管理器中打开缓存目录", "Open cache folder in file manager")}
              >
                <FolderOpen size={13} />
                {tr("打开目录", "Open Folder")}
              </button>
              <button
                className="btn-secondary !py-1.5 !px-3 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                disabled={cacheMigrating}
                onClick={pickCacheDir}
              >
                {cacheMigrating && <Loader2 size={12.5} className="animate-spin" />}
                {cacheMigrating ? tr("迁移中…", "Migrating…") : tr("更改目录", "Change Folder")}
              </button>
              {cacheDirIsCustom && (
                <button
                  className="btn-ghost !py-1.5 !px-2.5 text-[12px] whitespace-nowrap shrink-0"
                  disabled={cacheMigrating}
                  onClick={() => applyCacheDir(null)}
                  title={tr("恢复默认应用数据目录并迁回缓存", "Restore default folder and migrate cache back")}
                >
                  {tr("恢复默认", "Reset Default")}
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
            <span className={labelClass}>
              {tr("当前占用", "Cache Size")}
            </span>
            <span className="text-[12.5px] text-[var(--ink)] tabular-nums whitespace-nowrap">
              {cacheBytes == null ? tr("查询中…", "Calculating…") : fmtCache(cacheBytes)}
            </span>
            <button
              className="btn-ghost !py-1 !px-2 shrink-0"
              onClick={() => useStore.getState().refreshCacheBytes()}
              title={tr("刷新占用", "Refresh size")}
            >
              <RefreshCw size={12} />
            </button>
          </div>
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <span className={`${labelClass} pt-1.5`}>
              {tr("自动清理", "Size Limit")}
            </span>
            <div className="flex items-center gap-1.5 flex-wrap flex-1 min-w-[200px]">
              {CACHE_LIMITS.map((o) => (
                <button
                  key={o.bytes}
                  onClick={() => setCacheLimit(o.bytes)}
                  className={
                    isSkeuo
                      ? `skeuo-pill ${cacheLimit === o.bytes ? "active" : ""}`
                      : `px-3 py-1.5 rounded-full text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                          cacheLimit === o.bytes
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-medium"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {o.label ?? tr("不限制", "Unlimited")}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-auto pt-4">
            <button
              className="btn-secondary !text-[#d9463e] hover:!bg-[#d9463e]/12 whitespace-nowrap"
              disabled={cacheMigrating}
              onClick={clearCache}
            >
              <Trash2 size={13} />
              {tr("立即清理全部缓存", "Clear All Cache")}
            </button>
          </div>
        </section>
    </>
  );
}
