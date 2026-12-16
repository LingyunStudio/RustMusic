import {
  AudioLines,
  Clock3,
  Cloud,
  DiscAlbum,
  Heart,
  Library,
  Loader2,
  Music2,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Search,
  Settings,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import type { ViewName } from "../types";
import Logo from "./Logo";
import SkinPicker from "./SkinPicker";
import { SidebarPlaylists } from "./sidebar/SidebarPlaylists";
import { SheepLogo, SheepSealStamp, SheepSidebarOrnament } from "./sheep/SheepArt";

const NAV: { key: ViewName; zh: string; en: string; icon: typeof Library }[] = [
  { key: "library", zh: "资料库", en: "Library", icon: Library },
  { key: "liked", zh: "我喜欢", en: "Liked", icon: Heart },
  { key: "recent", zh: "最近播放", en: "Recently Played", icon: Clock3 },
  { key: "netease", zh: "网易云", en: "NetEase", icon: Cloud },
  { key: "qq", zh: "QQ音乐", en: "QQ Music", icon: DiscAlbum },
  { key: "kugou", zh: "酷狗", en: "KuGou", icon: Music2 },
  { key: "recognize", zh: "听歌识曲", en: "Identify", icon: AudioLines },
  { key: "sources", zh: "在线音源", en: "Online Sources", icon: Radio },
];

export default function Sidebar() {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const theme = useStore((s) => s.theme);
  const playing = useStore((s) => s.playing);
  const isSkeuo = uiTheme === "skeuo";
  const isLiquid = uiTheme === "liquid";
  const isSheep = uiTheme === "sheep";

  const view = useStore((s) => s.view);
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useStore((s) => s.setSidebarCollapsed);
  const setView = useStore((s) => s.setView);
  const scan = useStore((s) => s.scan);
  const tracks = useStore((s) => s.tracks);
  const likedOnline = useStore((s) => s.likedOnline);
  const [skinOpen, setSkinOpen] = useState(false);

  const likedCount = useMemo(
    () => tracks.filter((t) => t.liked).length + likedOnline.length,
    [tracks, likedOnline],
  );

  return (
    <aside
      className={
        sidebarCollapsed
          ? isSkeuo
            ? "skeuo-sidebar w-[68px] shrink-0 flex flex-col px-2 pt-3 relative z-20 border-r border-[var(--sk-divider)] shadow-[inset_-1px_0_0_var(--sk-divider-hi)] transition-[width] duration-200"
            : isLiquid
              ? "w-[74px] shrink-0 mt-2 ml-2 mb-2 rounded-2xl glass flex flex-col px-2 pt-3 pb-3 relative z-20 transition-[width] duration-200"
              : isSheep
                ? "sheep-sidebar w-[68px] shrink-0 flex flex-col px-2 pt-4 pb-2 relative z-20 transition-[width] duration-200"
                : "w-[68px] shrink-0 flex flex-col px-2 pt-3 relative z-20 transition-[width] duration-200"
          : isSkeuo
            ? "skeuo-sidebar w-[236px] shrink-0 flex flex-col px-3.5 pt-3 relative z-20 border-r border-[var(--sk-divider)] shadow-[inset_-1px_0_0_var(--sk-divider-hi)] transition-[width] duration-200"
            : isLiquid
              ? "w-[242px] shrink-0 mt-2 ml-2 mb-2 rounded-2xl glass flex flex-col px-3.5 pt-3 pb-3 relative z-20 transition-[width] duration-200"
              : isSheep
                ? "sheep-sidebar w-[236px] shrink-0 flex flex-col px-3.5 pt-4 pb-2 relative z-20 transition-[width] duration-200"
                : "w-[236px] shrink-0 flex flex-col px-4 pt-3 relative z-20 transition-[width] duration-200"
      }
    >
      {isSheep && <SheepSidebarOrnament collapsed={sidebarCollapsed} theme={theme} />}
      {/* 品牌区 */}
      {sidebarCollapsed ? (
        <div className="flex flex-col items-center gap-2 pt-1 pb-4 relative z-10">
          <button
            type="button"
            onClick={() => setSidebarCollapsed(false)}
            className="group relative flex items-center justify-center rounded-xl p-1 hover:bg-[var(--shade-hover)] transition-colors"
            title={tr("展开侧边栏", "Expand sidebar")}
          >
            {isSheep ? <SheepLogo size={36} playing={playing} theme={theme} /> : <Logo size={34} />}
          </button>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(false)}
            className="btn-ghost w-8 h-7 rounded-lg text-[var(--ink-3)] hover:text-[var(--ink)]"
            title={tr("展开侧边栏", "Expand sidebar")}
          >
            <PanelLeftOpen size={15} />
          </button>
        </div>
      ) : isSheep ? (
        <div className="sheep-brand-plaque relative z-10 flex items-center gap-2 px-2.5 py-2.5 mb-3.5 rounded-2xl">
          <SheepLogo size={38} playing={playing} theme={theme} />
          <div className="min-w-0 flex-1">
            <div className="text-[14.5px] font-bold tracking-wide leading-tight text-[var(--ink)] whitespace-nowrap">
              RustMusic
            </div>
            <div className="text-[10px] text-[var(--accent-strong)] tracking-[0.12em] mt-1 font-medium flex items-center gap-1.5 opacity-95 whitespace-nowrap">
              <SheepSealStamp char="未" size="xs" />
              <span className="sheep-serif">{tr("丁未 · 雅乐集", "LUNAR RAM")}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            className="btn-ghost w-6 h-6 rounded-lg text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0"
            title={tr("折叠侧边栏", "Collapse sidebar")}
          >
            <PanelLeftClose size={13.5} />
          </button>
        </div>
      ) : isSkeuo ? (
        <div className="skeuo-nameplate relative mt-1.5 mb-4 px-3 py-2.5 rounded-xl flex items-center gap-2.5">
          <Logo size={34} />
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-bold tracking-wide leading-tight text-[var(--ink)]">
              RustMusic
            </div>
            <div className="text-[9px] font-semibold text-[var(--ink-3)] tracking-[0.22em] mt-0.5 flex items-center gap-1.5">
              <span className="skeuo-led-on !w-[5px] !h-[5px]" />
              HI-FI STUDIO
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            className="btn-ghost w-7 h-7 rounded-lg text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0"
            title={tr("折叠侧边栏", "Collapse sidebar")}
          >
            <PanelLeftClose size={14} />
          </button>
        </div>
      ) : isLiquid ? (
        <div className="flex items-center gap-3 px-2.5 pt-2 pb-5">
          <div className="relative group shrink-0">
            <Logo size={40} />
            <div className="absolute inset-0 rounded-full bg-[var(--accent)]/20 blur-md opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-bold tracking-wide leading-tight text-[var(--ink)]">
              RustMusic
            </div>
            <div className="text-[10px] text-[var(--ink-3)] tracking-[0.22em] mt-0.5 font-medium">
              LIQUID HI-FI
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            className="btn-ghost w-7 h-7 rounded-xl text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0"
            title={tr("折叠侧边栏", "Collapse sidebar")}
          >
            <PanelLeftClose size={14} />
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-3 px-2.5 pt-2 pb-6">
          <Logo size={42} />
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-bold tracking-wide leading-tight text-[var(--ink)]">
              RustMusic
            </div>
            <div className="text-[10px] text-[var(--ink-3)] tracking-[0.22em] mt-0.5">
              HI-FI PLAYER
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            className="btn-ghost w-7 h-7 rounded-lg text-[var(--ink-3)] hover:text-[var(--ink)] shrink-0"
            title={tr("折叠侧边栏", "Collapse sidebar")}
          >
            <PanelLeftClose size={14} />
          </button>
        </div>
      )}

      {/* 导航 + 播放列表（可滚动区） */}
      <div
        className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden pb-3 ${isLiquid ? "pr-0.5" : ""}`}
      >
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent("rm:open-quick-search"))}
          title={tr("跨源聚合快搜 (Ctrl+K)", "Quick Search All Sources (Ctrl+K)")}
          className={
            sidebarCollapsed
              ? "w-full h-9 mb-2.5 rounded-xl flex items-center justify-center text-[var(--ink-2)] hover:text-[var(--ink)] bg-[var(--shade)] hover:bg-[var(--shade-hover)] border border-[var(--line)] transition-colors"
              : isSkeuo
                ? "skeuo-well w-full h-9 mb-3 px-3 rounded-xl flex items-center gap-2 text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
                : "w-full h-9 mb-3 px-3 rounded-xl flex items-center gap-2 text-[12px] text-[var(--ink-3)] hover:text-[var(--ink)] bg-[var(--shade)] hover:bg-[var(--shade-hover)] border border-[var(--line)] transition-colors"
          }
        >
          <Search size={14} className="shrink-0 text-[var(--accent)]" />
          {!sidebarCollapsed && (
            <>
              <span className="truncate">
                {isSheep
                  ? tr("寻曲 · 跨源快搜", "Seek melodies…")
                  : tr("全库 / 在线快搜…", "Quick search…")}
              </span>
              <kbd className="ml-auto text-[10px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-mono shrink-0">
                Ctrl+K
              </kbd>
            </>
          )}
        </button>

        <nav className="flex flex-col gap-1.5">
          {NAV.map(({ key, zh, en, icon: Icon }) => {
            const label = tr(zh, en);
            const active = view === key;
            return (
              <button
                key={key}
                title={
                  sidebarCollapsed
                    ? key === "liked" && likedCount > 0
                      ? `${label} (${likedCount})`
                      : label
                    : undefined
                }
                onClick={() => {
                  if (active && (key === "netease" || key === "qq" || key === "kugou")) {
                    useStore.getState().resetOnlineView(key);
                  } else {
                    setView(key);
                  }
                }}
                className={
                  sidebarCollapsed
                    ? `nav-item relative h-10 w-full rounded-xl flex items-center justify-center transition-all duration-150 ${
                        active
                          ? "text-[var(--ink)] font-semibold"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                      }`
                    : isSkeuo
                      ? `nav-item relative h-10 pl-3.5 pr-3 rounded-xl flex items-center gap-2.5 text-[13px] transition-all duration-150 ${
                          active
                            ? "text-[var(--ink)] font-semibold"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                        }`
                      : isLiquid
                        ? `nav-item relative h-11 pl-4 pr-3 rounded-2xl flex items-center gap-3 text-[13.5px] transition-all duration-200 ${
                            active
                              ? "text-[var(--ink)] font-semibold"
                              : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                          }`
                        : `nav-item relative h-11 pl-4 pr-3 rounded-xl flex items-center gap-3.5 text-[13.5px] transition-all duration-200 ${
                            active
                              ? "text-[var(--ink)] font-semibold"
                              : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                          }`
                }
                style={
                  isSkeuo
                    ? active
                      ? {
                          background: "var(--sk-pressed-bg)",
                          border: "1px solid var(--sk-pressed-border)",
                          boxShadow: "var(--sk-pressed-shadow)",
                        }
                      : { border: "1px solid transparent" }
                      : isLiquid
                        ? active
                          ? { background: "var(--accent-weak)" }
                          : undefined
                        : isSheep
                          ? active
                            ? {
                                background: "var(--sheep-nav-active-bg)",
                                border: "1px solid var(--sheep-nav-active-border)",
                                boxShadow: "inset 0 1px 0 rgba(255, 245, 218, 0.14)",
                              }
                            : { border: "1px solid transparent" }
                          : active
                            ? { background: "var(--accent-weak)", border: "1px solid transparent" }
                            : { border: "1px solid transparent" }
                }
              >
                {isSkeuo && active && (
                  <span
                    className="absolute left-1.5 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full"
                    style={{
                      background: "var(--accent)",
                      boxShadow: "0 0 8px var(--accent-soft)",
                    }}
                  />
                )}
                {active && !isSkeuo && (
                  <span
                    className={
                      isLiquid
                        ? "absolute left-1.5 top-1/2 -translate-y-1/2 w-1.5 h-4 rounded-full"
                        : isSheep
                          ? "absolute left-1.5 top-1/2 -translate-y-1/2 w-[3.5px] h-5 rounded-full"
                          : "absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-full"
                    }
                    style={
                      isSheep
                        ? {
                            background: "var(--sheep-eq-grad)",
                            boxShadow: "0 0 10px var(--sheep-gold-soft)",
                          }
                        : { background: "var(--accent)" }
                    }
                  />
                )}
                <Icon
                  size={isSkeuo ? 16 : 17}
                  strokeWidth={isSkeuo || isLiquid ? 2 : 1.9}
                  className={
                    active
                      ? isSkeuo || isLiquid
                        ? "text-[var(--accent-strong)]"
                        : "text-[var(--accent)]"
                      : isLiquid
                        ? "text-[var(--ink-3)]"
                        : ""
                  }
                />
                {!sidebarCollapsed && (
                  <span
                    className={isSkeuo ? "truncate" : isLiquid && active ? "text-[var(--ink)]" : ""}
                  >
                    {label}
                  </span>
                )}
                {!sidebarCollapsed && isSheep && active && key !== "liked" && (
                  <svg
                    width="14"
                    height="10"
                    viewBox="0 0 14 10"
                    fill="none"
                    className="ml-auto text-[var(--accent-strong)] opacity-80 shrink-0"
                    aria-hidden="true"
                  >
                    <path
                      d="M1 7.5 C3.5 7.5, 4.5 3, 7.5 3 C9.8 3, 11 4.8, 10.6 6.4 C10.2 7.8, 8.6 8, 7.8 7"
                      stroke="currentColor"
                      strokeWidth="1.15"
                      strokeLinecap="round"
                    />
                    <circle cx="12.5" cy="5.5" r="1" fill="currentColor" />
                  </svg>
                )}
                {!sidebarCollapsed &&
                  key === "liked" &&
                  likedCount > 0 &&
                  (isSkeuo ? (
                    <span className="ml-auto text-[11px] px-1.5 py-0.5 rounded-full bg-[var(--sk-groove-bg)] border border-[var(--sk-groove-border)] text-[var(--ink-2)] tabular-nums shadow-[var(--sk-groove-shadow)]">
                      {likedCount}
                    </span>
                  ) : isLiquid ? (
                    <span
                      className={`ml-auto text-[11px] px-2 py-0.5 rounded-full font-medium tabular-nums ${
                        active
                          ? "bg-[var(--accent)] text-[var(--accent-on)]"
                          : "bg-[var(--shade-strong)] text-[var(--ink-3)]"
                      }`}
                    >
                      {likedCount}
                    </span>
                  ) : (
                    <span className="ml-auto text-[11.5px] text-[var(--ink-3)] tabular-nums">
                      {likedCount}
                    </span>
                  ))}
              </button>
            );
          })}
        </nav>

        <SidebarPlaylists
          sidebarCollapsed={sidebarCollapsed}
          isSkeuo={isSkeuo}
          isLiquid={isLiquid}
          isSheep={isSheep}
        />
      </div>

      {/* 底部固定区：设置 + 皮肤 */}
      <div
        className={
          isSkeuo
            ? "shrink-0 flex flex-col justify-end pb-[10px] gap-2 pt-2 border-t border-[var(--sk-divider)] shadow-[0_-1px_0_var(--sk-divider-hi)]"
            : isLiquid
              ? "shrink-0 flex flex-col justify-end pt-2 gap-2 border-t border-[var(--line)]"
              : isSheep
                ? "shrink-0 relative z-10 flex flex-col justify-end pt-2.5 pb-[10px] gap-2 border-t border-[var(--line)]"
                : "shrink-0 flex flex-col justify-end pb-[10px] gap-2"
        }
      >
        {scan.active && (
          <div
            title={tr("扫描中", "Scanning")}
            className={
              sidebarCollapsed
                ? "flex items-center justify-center py-1 text-[var(--accent)]"
                : isSkeuo
                  ? "flex items-center gap-2 px-3 text-[11.5px] text-[var(--accent)]"
                  : isLiquid
                    ? "flex items-center gap-2 px-3 py-1 rounded-lg bg-[var(--accent-weak)] text-[12px] text-[var(--accent)]"
                    : "flex items-center gap-2 px-4 text-[12px] text-[var(--accent)]"
            }
          >
            <Loader2 size={isSkeuo ? 12 : 13} className="animate-spin shrink-0" />
            {!sidebarCollapsed && (
              <span className="truncate">
                {tr("扫描中 ", "Scanning ")}
                {scan.total ? `${scan.done}/${scan.total}` : "…"}
              </span>
            )}
          </div>
        )}

        <div className={sidebarCollapsed ? "flex flex-col items-center gap-1.5" : "flex gap-2"}>
          <button
            onClick={() => setView("settings")}
            title={sidebarCollapsed ? tr("设置", "Settings") : undefined}
            className={
              sidebarCollapsed
                ? `nav-item w-full h-10 rounded-xl flex items-center justify-center transition-all ${
                    view === "settings"
                      ? "bg-[var(--shade-strong)] text-[var(--accent-strong)]"
                      : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                  }`
                : isSkeuo
                  ? `btn-ghost flex-1 min-w-0 h-10 px-3 rounded-xl flex items-center justify-center gap-2.5 text-[13px] ${
                      view === "settings" ? "!text-[var(--accent-strong)] font-semibold" : ""
                    }`
                  : isLiquid
                    ? `nav-item flex-1 min-w-0 h-10 px-3.5 rounded-xl flex items-center gap-3 text-[13px] transition-all ${
                        view === "settings"
                          ? "bg-[var(--shade-strong)] text-[var(--ink)] font-medium"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                      }`
                    : `nav-item flex-1 min-w-0 h-11 px-4 rounded-xl flex items-center gap-3.5 text-[13.5px] transition-all ${
                        view === "settings"
                          ? "bg-[var(--shade-strong)] text-[var(--ink)]"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                      }`
            }
            style={
              isSkeuo && view === "settings"
                ? {
                    background: "var(--sk-pressed-bg)",
                    borderColor: "var(--sk-pressed-border)",
                    boxShadow: "var(--sk-pressed-shadow)",
                  }
                : undefined
            }
          >
            <Settings
              size={isSkeuo || isLiquid ? 16 : 17}
              strokeWidth={isSkeuo || isLiquid ? 2 : 1.9}
            />
            {!sidebarCollapsed && tr("设置", "Settings")}
          </button>
          <button
            onClick={() => setSkinOpen(true)}
            title={tr("皮肤", "Skins")}
            className={
              sidebarCollapsed
                ? `nav-item w-full h-10 rounded-xl flex items-center justify-center transition-all ${
                    skinOpen
                      ? "bg-[var(--shade-strong)] text-[var(--accent-strong)]"
                      : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                  }`
                : isSkeuo
                  ? `btn-ghost h-10 px-3 rounded-xl flex items-center justify-center gap-1.5 text-[13px] shrink-0 ${
                      skinOpen ? "!text-[var(--accent-strong)] font-semibold" : ""
                    }`
                  : isLiquid
                    ? `nav-item h-10 px-3 rounded-xl flex items-center gap-2 text-[13px] shrink-0 transition-all ${
                        skinOpen
                          ? "bg-[var(--shade-strong)] text-[var(--ink)] font-medium"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                      }`
                    : `nav-item h-11 px-3.5 rounded-xl flex items-center gap-2 text-[13.5px] shrink-0 transition-all ${
                        skinOpen
                          ? "bg-[var(--shade-strong)] text-[var(--ink)]"
                          : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                      }`
            }
            style={
              isSkeuo && skinOpen
                ? {
                    background: "var(--sk-pressed-bg)",
                    borderColor: "var(--sk-pressed-border)",
                    boxShadow: "var(--sk-pressed-shadow)",
                  }
                : undefined
            }
          >
            <Palette
              size={isSkeuo || isLiquid ? 16 : 17}
              strokeWidth={isSkeuo || isLiquid ? 2 : 1.9}
            />
            {!sidebarCollapsed && tr("皮肤", "Skins")}
          </button>
        </div>
      </div>

      <SkinPicker open={skinOpen} onClose={() => setSkinOpen(false)} />
    </aside>
  );
}
