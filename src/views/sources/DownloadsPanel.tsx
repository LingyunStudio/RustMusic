import { useEffect, useState } from "react";
import { api } from "../../api";
import { useVirtualWindow } from "../../hooks/useVirtualWindow";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import type { PlaylistEntryMeta } from "../../types";
import { fmtTime } from "../../utils";

/** 下载历史：已下载到本地的在线曲目（后端 downloaded 标记） */
export function DownloadsPanel() {
  const { tr } = useI18n();
  const [rows, setRows] = useState<PlaylistEntryMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const playEntries = useStore((s) => s.playEntries);
  const refresh = () => {
    setLoading(true);
    api
      .downloadedOnlineList()
      .then(setRows)
      .catch(() => {})
      .finally(() => setLoading(false));
  };
  useEffect(refresh, []);
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const DL_ROW_H = 56;
  const win = useVirtualWindow(rows.length, DL_ROW_H);
  const kindLabel: Record<string, string> = {
    netease: tr("网易云", "NetEase"),
    qq: tr("QQ音乐", "QQ Music"),
    kugou: tr("酷狗", "Kugou"),
    bilibili: tr("B站", "Bilibili"),
    navidrome: "Navidrome",
  };
  return (
    <div
      className={`${isLiquid ? "" : "glass rounded-3xl "}flex-1 min-h-0 flex flex-col overflow-hidden anim-fade`}
    >
      <div
        className={`${isLiquid ? "px-5 pt-4" : "px-6 pt-5"} pb-3 flex items-center justify-between shrink-0`}
      >
        <div>
          <div className="text-[15px] font-semibold">{tr("下载历史", "Download History")}</div>
          <div className="text-[11.5px] text-[var(--ink-3)] mt-1">
            {tr(
              `已下载到保存目录并入库的在线曲目（${rows.length} 首）`,
              `Online tracks saved to your download folder and added to library (${rows.length})`,
            )}
          </div>
        </div>
        <button className="btn-secondary" onClick={refresh}>
          {tr("刷新", "Refresh")}
        </button>
      </div>
      <div
        ref={win.containerRef}
        onScroll={win.onScroll}
        className={`flex-1 min-h-0 overflow-y-auto ${isLiquid ? "px-5 pb-4" : "px-3 pb-4"}`}
      >
        {loading && (
          <div className="text-[12.5px] text-[var(--ink-3)] text-center pt-10">
            {tr("加载中…", "Loading…")}
          </div>
        )}
        {!loading && !rows.length && (
          <div className="text-[12.5px] text-[var(--ink-3)] text-center pt-10">
            {tr(
              "还没有下载过在线曲目（列表右键 → 下载到本地）",
              "No downloaded online tracks yet (Right-click a track → Download to Library)",
            )}
          </div>
        )}
        {rows.length > 0 && <div style={{ height: win.start * DL_ROW_H }} aria-hidden />}
        {rows.slice(win.start, win.end).map((r, k) => {
          const i = win.start + k;
          return (
            <div
              key={`${r.kind}-${r.onlineId}-${i}`}
              className="group grid grid-cols-[36px_minmax(0,1fr)_140px_76px_135px] items-center gap-4 h-[56px] px-3 rounded-[13px] hover:bg-[var(--shade-hover)] transition-colors"
              onDoubleClick={() => playEntries(rows.map((entry) =>
                entry.trackId ? { ...entry, kind: "local" as const } : entry
              ), i)}
            >
              <span className="text-[12px] text-[var(--ink-3)] tabular-nums text-center">
                {String(i + 1).padStart(2, "0")}
              </span>
              <div className="min-w-0">
                <div className="text-[13px] text-[var(--ink)] truncate">
                  {r.title || tr("未知曲目", "Unknown Track")}
                </div>
                <div className="text-[11.5px] text-[var(--ink-3)] truncate">{r.artist}</div>
              </div>
              <div className="text-[11px] px-2 py-0.5 rounded bg-[var(--shade)] text-[var(--ink-2)] w-fit">
                {kindLabel[r.kind] ?? r.kind}
              </div>
              <div className="text-[12px] text-[var(--ink-2)] tabular-nums text-right">
                {fmtTime(r.duration * 1000)}
              </div>
              <div className="text-right pr-1 text-[11px] text-[var(--ink-3)]">
                {tr("双击播放", "Double-click to play")}
              </div>
            </div>
          );
        })}
        {rows.length > 0 && (
          <div style={{ height: Math.max(0, rows.length - win.end) * DL_ROW_H }} aria-hidden />
        )}
      </div>
    </div>
  );
}
