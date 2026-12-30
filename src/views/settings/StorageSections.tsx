import { useEffect, useState } from "react";
import { Folder, FolderOpen, FolderPlus, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../../api";
import { ChoiceGroup, SettingRow, SettingsSection } from "../../components/SettingsSection";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import { clearRemoteCoverCache } from "../../utils";
import { CACHE_LIMITS, fmtCache } from "./SettingsControls";

function FolderPath({ path }: { path: string }) {
  return (
    <span className="flex flex-1 items-center gap-2 min-w-[160px]">
      <Folder size={15} className="text-[var(--ink-2)] shrink-0" />
      <span className="truncate" title={path}>
        {path || "…"}
      </span>
    </span>
  );
}

export function StorageSections() {
  const { tr } = useI18n();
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
        title: tr(
          "选择缓存目录（旧缓存将自动迁移）",
          "Select Cache Folder (Existing cache will be migrated)"
        ),
      });
      if (!selected || typeof selected !== "string") return;
      await applyCacheDir(selected);
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    }
  };

  const downloadDir = saveDir || saveDirDefault;
  const openFolder = (path: string) =>
    api.openFolder(path).catch((err) => useStore.getState().toast(String(err), "error"));

  return (
    <>
      <SettingsSection
        id="storage"
        title={tr("音乐文件夹", "Music folders")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {scan.active && (
              <span className="flex items-center gap-1.5 text-[var(--accent-strong)]">
                <Loader2 size={13} className="animate-spin" />
                {scan.total ? `${scan.done}/${scan.total}` : tr("扫描中…", "Scanning…")}
              </span>
            )}
            <button className="btn-secondary" onClick={rescan}>
              <RefreshCw size={13} />
              {tr("重新扫描", "Rescan")}
            </button>
            <button className="btn-primary" onClick={addFolderByDialog}>
              <FolderPlus size={14} />
              {tr("添加文件夹", "Add folder")}
            </button>
          </div>
        }
      >
        {folders.length ? (
          <div className="flex flex-col gap-1.5">
            {folders.map((f) => (
              <div
                key={f.id}
                className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-xl bg-[var(--shade)]"
              >
                <FolderPath path={f.path} />
                <button className="btn-secondary" onClick={() => openFolder(f.path)}>
                  <FolderOpen size={14} />
                  {tr("打开目录", "Open folder")}
                </button>
                <button
                  className="btn-secondary hover:!text-[#d9463e]"
                  onClick={() => removeFolder(f.id)}
                  title={tr("移除文件夹，保留磁盘上的文件", "Remove folder and keep files on disk")}
                >
                  <Trash2 size={13} />
                  {tr("移除", "Remove")}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="setting-hint">
            {tr(
              "还没有添加文件夹。也可以直接把文件或文件夹拖进窗口。",
              "No folders added yet. You can also drag and drop files or folders here."
            )}
          </p>
        )}
      </SettingsSection>

      <SettingsSection title={tr("下载与缓存", "Downloads & cache")}>
        <SettingRow
          label={tr("下载保存目录", "Downloads")}
          hint={tr(
            "下载的歌曲会自动加入资料库。批量下载歌单时，会在这里创建同名子目录。",
            "Downloads are added to your library. Each playlist is saved in a subfolder with its name."
          )}
        >
          <FolderPath path={downloadDir} />
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" disabled={!downloadDir} onClick={() => openFolder(downloadDir)}>
              <FolderOpen size={14} />
              {tr("打开目录", "Open folder")}
            </button>
            <button className="btn-secondary" onClick={pickSaveDir}>
              {tr("更改目录", "Change folder")}
            </button>
          </div>
        </SettingRow>
        <SettingRow label={tr("缓存目录", "Cache folder")}>
          <FolderPath path={cacheDir} />
          <div className="flex flex-wrap gap-2">
            <button
              className="btn-secondary"
              disabled={!cacheDir || cacheMigrating}
              onClick={() => openFolder(cacheDir)}
            >
              <FolderOpen size={14} />
              {tr("打开目录", "Open folder")}
            </button>
            <button className="btn-secondary" disabled={cacheMigrating} onClick={pickCacheDir}>
              {cacheMigrating && <Loader2 size={13} className="animate-spin" />}
              {cacheMigrating ? tr("迁移中…", "Migrating…") : tr("更改目录", "Change folder")}
            </button>
            {cacheDirIsCustom && (
              <button
                className="btn-secondary"
                disabled={cacheMigrating}
                onClick={() => applyCacheDir(null)}
                title={tr("恢复默认应用数据目录并迁回缓存", "Restore default folder and migrate cache back")}
              >
                {tr("恢复默认", "Reset")}
              </button>
            )}
          </div>
        </SettingRow>
        <SettingRow label={tr("缓存上限", "Cache limit")}>
          <ChoiceGroup
            value={cacheLimit}
            onChange={setCacheLimit}
            options={CACHE_LIMITS.map((o) => ({
              value: o.bytes,
              label: o.label ?? tr("不限制", "Unlimited"),
            }))}
          />
        </SettingRow>
        <SettingRow label={tr("当前占用", "Cache size")}>
          <span className="tabular-nums">
            {cacheBytes == null ? tr("查询中…", "Calculating…") : fmtCache(cacheBytes)}
          </span>
          <button
            className="btn-ghost w-8 h-8"
            onClick={() => useStore.getState().refreshCacheBytes()}
            title={tr("刷新占用", "Refresh size")}
          >
            <RefreshCw size={13} />
          </button>
          <button
            className="btn-secondary !text-[#d9463e] hover:!bg-[#d9463e]/12"
            disabled={cacheMigrating}
            onClick={clearCache}
          >
            <Trash2 size={13} />
            {tr("清理全部缓存", "Clear all cache")}
          </button>
        </SettingRow>
      </SettingsSection>
    </>
  );
}
