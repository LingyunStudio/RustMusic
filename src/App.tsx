import { getCurrentWebview } from "@tauri-apps/api/webview";
import { lazy, Suspense, useEffect, useState } from "react";
import { api } from "./api";
import { useStore } from "./store";
import Titlebar from "./components/Titlebar";
import Sidebar from "./components/Sidebar";
import PlayerBar from "./components/PlayerBar";
import Logo from "./components/Logo";
import ToastContainer from "./components/Toast";
import UpdateDialog from "./components/UpdateDialog";
import LibraryView from "./views/LibraryView";
import { Loader2, Music2 } from "lucide-react";

const MiniPlayer = lazy(() => import("./components/MiniPlayer"));
const QueuePanel = lazy(() => import("./components/QueuePanel"));
const NowPlaying = lazy(() => import("./components/NowPlaying"));
const PlaylistDetail = lazy(() => import("./views/PlaylistDetail"));
const SourcesView = lazy(() => import("./views/SourcesView"));
const SettingsView = lazy(() => import("./views/SettingsView"));
const OnlineLibraryView = lazy(() => import("./views/OnlineLibraryView"));
const RecognizeView = lazy(() => import("./views/RecognizeView"));
const ArtistAlbumView = lazy(() => import("./views/ArtistAlbumView"));
const QuickSearchModal = lazy(() => import("./components/QuickSearchModal"));
import { usePlaybackCover } from "./hooks/usePlaybackCover";
import { extractColor, extractCoverPaletteCached } from "./utils";
import { applySkin, skinSupportsFx, skinUri } from "./skins";
import { initFx, setFxWanted } from "./fx";
import { getShortcuts, isShortcutRecording, matchShortcut } from "./shortcuts";
import { tr, useI18n } from "./i18n";
import AudioFxLayer from "./components/AudioFxLayer";
import LiquidGlassFilters from "./components/LiquidGlassFilters";
import SheepBackdrop from "./components/sheep/SheepBackdrop";
import { SheepLogo } from "./components/sheep/SheepArt";

function DynamicBackdrop() {
  const uiTheme = useStore((s) => s.uiTheme);
  const skin = useStore((s) => s.skin);
  const fxAudio = useStore((s) => s.fxAudio);
  const nowPlayingOpen = useStore((s) => s.nowPlayingOpen);
  const skinUrl = skinUri(skin);
  // 音频律动：仅对提供基座版的皮肤生效，且全屏播放页盖住背景时停掉后端 30Hz FFT 与前台 rAF
  const reactive = fxAudio && skinSupportsFx(skin);
  const reactiveVisible = reactive && !nowPlayingOpen;

  // 律动开关/皮肤切换时：支持律动的皮肤始终采用静态基座（关闭律动 = 静止不跳动；
  // 开启律动 = 挂载 AudioFxLayer 由真实音频 FFT 实时驱动频谱柱与涟漪），并同步后端分析开关
  useEffect(() => {
    if (skinUrl) applySkin(skin, skinSupportsFx(skin));
    setFxWanted(reactiveVisible, "backdrop");
    return () => setFxWanted(false, "backdrop");
  }, [skin, reactive, reactiveVisible, skinUrl]);
  const { cover, coverUrl: url, paletteSource } = usePlaybackCover();

  useEffect(() => {
    if (!cover) {
      // 无封面时用主题默认氛围色（CSS 变量按主题分支）
      document.documentElement.style.removeProperty("--glow");
      return;
    }
    let alive = true;
    if (!paletteSource) return;
    const pick = async () => {
      try {
        // 统一走后端取色（支持本地封面路径与远程 HTTP(S) 链接），彻底避开 Windows asset.localhost 跨域污染
        let c: string | null = null;
        const palette = await extractCoverPaletteCached(paletteSource, api.extractCoverPalette);
        c = palette[0] ?? null;
        if (alive && !c && url) {
          c = await extractColor(url);
        }
        if (alive && c) document.documentElement.style.setProperty("--glow", c);
      } catch {
        /* 取色失败保留默认氛围色 */
      }
    };
    pick();
    return () => {
      alive = false;
    };
  }, [cover, url, paletteSource]);

  return (
    <div className="behind-player absolute inset-0 overflow-hidden pointer-events-none">
      {/* 底层：皮肤背景图（启用时替代默认渐变底），或主题默认氛围 */}
      {skinUrl ? (
        <>
          <div
            className="absolute inset-0 transition-opacity duration-150"
            style={{
              // 直接引用 CSS 变量：自定义皮肤在两张图之间切换时
              // 皮肤名不变、组件不重渲染，var() 让切换即时生效
              backgroundImage: "var(--skin-url)",
              backgroundSize: "var(--skin-fill, cover)",
              backgroundPosition: "center",
              backgroundRepeat: "var(--skin-repeat, no-repeat)",
              opacity: "var(--skin-img-opacity, 1)",
            }}
          />
          {/* 音频律动层：与背景 SVG 同 slice 几何的实时频谱/涟漪/光晕；播放页遮挡时卸载停帧，透明度随皮肤联动 */}
          {reactiveVisible && (
            <div
              className="absolute inset-0 transition-opacity duration-150"
              style={{ opacity: "var(--skin-img-opacity, 1)" }}
            >
              <AudioFxLayer />
            </div>
          )}
          {/* 主题纱：暗色压暗 / 浅色洗成粉彩，透明度随滑杆 70%→100% 逐步退去 */}
          <div
            className="absolute inset-0 transition-opacity duration-150"
            style={{ background: "var(--skin-scrim)", opacity: "var(--skin-scrim-opacity, 1)" }}
          />
        </>
      ) : uiTheme === "skeuo" ? (
        // 拟物：物理机箱拉丝底（skeuo-chassis-bg 由拟物主题 CSS 定义）
        <div className="absolute inset-0 skeuo-chassis-bg" />
      ) : uiTheme === "sheep" ? (
        // 丁未祥羊：玄夜星屑 / 宣纸落梅动态氛围层
        <SheepBackdrop paused={nowPlayingOpen} />
      ) : (
        // 标准 / 液态玻璃：主题氛围渐变（两分支此层一致）
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 120% 100% at 50% -20%, var(--backdrop-1) 0%, var(--backdrop-2) 60%, var(--bg) 100%)",
          }}
        />
      )}
{/* 光池：默认无皮肤时提供柔和氛围与液态玻璃折射源；
    启用皮肤后，壁纸本身即是视觉与折射主体——液态玻璃关闭无关霓虹色块以免串色污染壁纸，
    丁未祥羊自带星屑/落梅与云纹氛围无需叠加通用光池，标准/拟物仅保留极微弱封面氛围光 */}
{uiTheme === "liquid" ? (
        !skinUrl && (
        <>
      <div
        className="anim-liquid-1 absolute -top-48 left-[2%] w-[860px] h-[680px] transition-colors duration-1000"
        style={{
          background:
            "radial-gradient(ellipse 52% 52% at 50% 50%, var(--glow) 0%, color-mix(in srgb, var(--glow) 42%, transparent) 38%, transparent 74%)",
          opacity: "var(--blob-o1)",
        }}
      />
      <div
        className="anim-liquid-2 absolute -bottom-56 -right-32 w-[820px] h-[660px] transition-colors duration-1000"
        style={{
          background:
            "radial-gradient(ellipse 52% 52% at 50% 50%, var(--blob-warm) 0%, var(--accent-soft) 36%, transparent 74%)",
          opacity: "var(--blob-o2)",
        }}
      />
      {/* 辅助色散液态光斑：增添色阶折射感 */}
      <div
        className="anim-liquid-3 absolute top-[18%] left-[38%] -translate-x-1/2 w-[660px] h-[560px] pointer-events-none"
        style={{
          background:
            "radial-gradient(circle at 50% 50%, var(--blob-cyan) 0%, rgba(60, 180, 230, 0.22) 38%, transparent 72%)",
          opacity: "var(--blob-o3)",
        }}
      />
      {/* 极简柔和氛围层（替代 -inset-[20%] + blur(70px) 的超大离屏缓存） */}
      <div
        className="anim-liquid-caustics absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(ellipse 55% 45% at 50% 50%, var(--blob-amber) 0%, color-mix(in srgb, var(--blob-amber) 30%, transparent) 38%, transparent 74%)",
          opacity: "var(--blob-o4)",
        }}
      />
        </>
        )
      ) : uiTheme === "sheep" ? (
        null
      ) : (
        <>
      {/* 封面主色微光（预柔化渐变，零 filter: blur 离屏纹理分配） */}
      <div
        className="absolute -top-64 left-[8%] w-[920px] h-[720px] transition-colors duration-1000"
        style={{
          background:
            "radial-gradient(ellipse 50% 50% at 50% 50%, var(--glow) 0%, color-mix(in srgb, var(--glow) 38%, transparent) 36%, transparent 72%)",
          opacity: skinUrl ? 0.045 : 0.16,
        }}
      />
      <div
        className="absolute -bottom-72 -right-48 w-[860px] h-[680px]"
        style={{
          background:
            "radial-gradient(ellipse 50% 50% at 50% 50%, var(--blob-warm) 0%, color-mix(in srgb, var(--blob-warm) 35%, transparent) 36%, transparent 72%)",
          opacity: skinUrl ? 0.045 : 0.18,
        }}
      />
        </>
      )}

      {/* 暗角 + 噪点 */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 135% 115% at 50% 42%, transparent 52%, var(--vignette) 100%)",
        }}
      />
      <div
        className="absolute inset-0 mix-blend-overlay"
        style={{
          opacity: "var(--noise-opacity)",
          backgroundImage:
            "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2'%3E%3C/filter%3E%3Crect width='140' height='140' filter='url(%23n)' opacity='0.4'/%3E%3C/svg%3E\")",
        }}
      />
    </div>
  );
}

export default function App() {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const theme = useStore((s) => s.theme);
  const miniPlayer = useStore((s) => s.miniPlayer);
  const ready = useStore((s) => s.ready);
  const view = useStore((s) => s.view);
  const viewParam = useStore((s) => s.viewParam);
  const activeFolderKey = useStore((s) => s.activeFolderKey);
  const queueOpen = useStore((s) => s.queueOpen);
  const nowPlayingOpen = useStore((s) => s.nowPlayingOpen);
  const fullscreen = useStore((s) => s.fullscreen);
  const [isDragging, setIsDragging] = useState(false);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);

  useEffect(() => {
    useStore.getState().init();
    // 音频律动桥：频谱事件订阅 + 窗口可见性门控（一次）
    initFx();
    // 窄窗响应式侧边栏：<1040px 自动折叠为图标轨，拉宽后自动恢复用户偏好
    const mq = window.matchMedia("(max-width: 1039px)");
    const syncNarrow = (narrow: boolean) => {
      const st = useStore.getState();
      if (narrow) {
        if (!st.sidebarCollapsed) st.setSidebarCollapsed(true, false);
      } else {
        let saved = false;
        try {
          saved = localStorage.getItem("rustmusic.sidebarCollapsed") === "1";
        } catch {}
        if (st.sidebarCollapsed !== saved) st.setSidebarCollapsed(saved, false);
      }
    };
    const onMqChange = (e: MediaQueryListEvent) => syncNarrow(e.matches);
    mq.addEventListener("change", onMqChange);
    return () => mq.removeEventListener("change", onMqChange);
  }, []);

  // 同步全屏播放页开关到根节点，供 CSS 暂停底层被遮挡的列表动画与播放页内冗余折射滤镜（零列表 React 重渲染）
  useEffect(() => {
    document.documentElement.dataset.npOpen = nowPlayingOpen ? "on" : "off";
    return () => {
      delete document.documentElement.dataset.npOpen;
    };
  }, [nowPlayingOpen]);

  // 全局应用内快捷键（支持设置页自定义与恢复默认）
  useEffect(() => {
    let lastNonZeroVol = 0.8;
    const handler = (e: KeyboardEvent) => {
      // 正在设置页录制快捷键时让路，不触发播放控制
      if (isShortcutRecording()) return;

      const sc = getShortcuts();
      // 跨源聚合快搜（默认 Ctrl+K）：即使焦点位于输入框也可直接呼出/关闭
      if (!e.repeat && matchShortcut(e, sc.quickSearch)) {
        e.preventDefault();
        setQuickSearchOpen((v) => !v);
        return;
      }

      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) return;
      // 避免焦点停在按钮/下拉/链接上时按空格或回车同时触发按钮 click 与全局播放暂停
      if (
        (tag === "BUTTON" || tag === "SELECT" || tag === "A") &&
        (e.key === " " || e.key === "Enter")
      ) {
        return;
      }
      if (
        tag === "SELECT" &&
        (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight")
      ) {
        return;
      }

      if (e.defaultPrevented || document.querySelector("[data-modal-layer], [data-popup-menu]")) return;
      if (e.key === "Escape" && useStore.getState().fullscreen) {
        useStore.getState().toggleFullscreen(false);
        return;
      }

      // 支持长按连续步进的快捷键（快退/快进/音量调节）
      if (matchShortcut(e, sc.seekBackward)) {
        e.preventDefault();
        useStore.getState().seekBackward(5000);
        return;
      }
      if (matchShortcut(e, sc.seekForward)) {
        e.preventDefault();
        useStore.getState().seekForward(5000);
        return;
      }
      if (matchShortcut(e, sc.volumeUp)) {
        e.preventDefault();
        const st = useStore.getState();
        const next = Math.min(1, Math.round((st.volume + 0.05) * 100) / 100);
        if (next > 0) lastNonZeroVol = next;
        st.setVolume(next);
        return;
      }
      if (matchShortcut(e, sc.volumeDown)) {
        e.preventDefault();
        const st = useStore.getState();
        const next = Math.max(0, Math.round((st.volume - 0.05) * 100) / 100);
        if (next > 0) lastNonZeroVol = next;
        st.setVolume(next);
        return;
      }

      // 非连发快捷键：忽略长按重复事件
      if (e.repeat) return;

      if (matchShortcut(e, sc.focusSearch)) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("rm:focus-search"));
        return;
      }
      if (matchShortcut(e, sc.playPause)) {
        e.preventDefault();
        useStore.getState().togglePlay();
        return;
      }
      if (matchShortcut(e, sc.prevTrack)) {
        e.preventDefault();
        useStore.getState().prev();
        return;
      }
      if (matchShortcut(e, sc.nextTrack)) {
        e.preventDefault();
        useStore.getState().next();
        return;
      }
      if (matchShortcut(e, sc.toggleMute)) {
        e.preventDefault();
        const st = useStore.getState();
        if (st.volume > 0) {
          lastNonZeroVol = st.volume;
          st.setVolume(0);
        } else {
          st.setVolume(lastNonZeroVol || 0.8);
        }
        return;
      }
      if (matchShortcut(e, sc.toggleDesktopLyrics)) {
        e.preventDefault();
        const s = useStore.getState();
        if (!s.desktopLyricsOn) s.openDesktopLyrics();
        else if (s.desktopLyricsLock) s.unlockDesktopLyrics();
        else s.closeDesktopLyrics();
      }
    };
    const openQuickSearch = () => setQuickSearchOpen(true);
    window.addEventListener("keydown", handler);
    window.addEventListener("rm:open-quick-search", openQuickSearch);
    return () => {
      window.removeEventListener("keydown", handler);
      window.removeEventListener("rm:open-quick-search", openQuickSearch);
    };
  }, []);

  // 拖拽文件 / 文件夹导入
  useEffect(() => {
    let unbind: (() => void) | undefined;
    let disposed = false;
    (async () => {
      try {
        const u = await getCurrentWebview().onDragDropEvent((ev) => {
          if (ev.payload.type === "enter" || ev.payload.type === "over") {
            setIsDragging(true);
          } else if (ev.payload.type === "leave") {
            setIsDragging(false);
          } else if (ev.payload.type === "drop") {
            setIsDragging(false);
            const paths = ev.payload.paths ?? [];
            if (!paths.length) return;
            api
              .dropPaths(paths)
              .then((res) => {
                if (res.foldersAdded > 0) {
                  useStore.getState().refreshFolders();
                }
                if (res.tracksAdded.length > 0) {
                  useStore.getState().enqueueAndPlay(res.tracksAdded);
                }

                if (res.foldersAdded > 0 && res.tracksAdded.length > 0) {
                  useStore
                    .getState()
                    .toast(
                      tr(
                        `已添加 ${res.foldersAdded} 个音乐文件夹并开始扫描，已添加 ${res.tracksAdded.length} 首歌曲并开始播放`,
                        `Added ${res.foldersAdded} music folder(s) (scanning) and queued ${res.tracksAdded.length} track(s)`
                      ),
                      "success"
                    );
                } else if (res.foldersAdded > 0) {
                  useStore
                    .getState()
                    .toast(
                      tr(
                        `已添加 ${res.foldersAdded} 个音乐文件夹，正在扫描…`,
                        `Added ${res.foldersAdded} music folder(s), scanning…`
                      ),
                      "success"
                    );
                } else if (res.tracksAdded.length > 0) {
                  useStore
                    .getState()
                    .toast(
                      res.tracksAdded.length === 1
                        ? tr(
                            `已添加「${res.tracksAdded[0].title}」并开始播放`,
                            `Added "${res.tracksAdded[0].title}" and started playback`
                          )
                        : tr(
                            `已添加 ${res.tracksAdded.length} 首歌曲并开始播放`,
                            `Added ${res.tracksAdded.length} tracks and started playback`
                          ),
                      "success"
                    );
                } else {
                  useStore
                    .getState()
                    .toast(tr("未检测到有效音频文件或文件夹", "No valid audio files or folders detected"), "info");
                }
              })
              .catch((err) => useStore.getState().toast(String(err), "error"));
          }
        });
        if (disposed) u();
        else unbind = u;
      } catch {
        /* 拖拽不可用时忽略 */
      }
    })();
    return () => {
      disposed = true;
      unbind?.();
    };
  }, []);

  if (!ready) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-4 bg-[var(--bg)]">
        <div className="animate-pulse">
          {uiTheme === "sheep" ? <SheepLogo size={64} theme={theme} /> : <Logo size={64} />}
        </div>
        <div className={`text-[13px] text-[var(--ink-2)] ${uiTheme === "sheep" ? "sheep-serif tracking-[0.18em]" : ""}`}>
          {uiTheme === "sheep"
            ? tr("丁未祥羊 · 雅乐启韵中…", "Starting RustMusic · Year of the Ram…")
            : tr("RustMusic 正在启动…", "Starting RustMusic…")}
        </div>
      </div>
    );
  }

  // 迷你独立小窗模式：窗口缩成独立紧凑悬浮窗，不渲染主界面边栏/视图/大背景
  if (miniPlayer) {
    return (
      <div className="w-screen h-screen overflow-hidden select-none bg-[var(--bg)]">
        <Suspense fallback={null}>
          <MiniPlayer />
        </Suspense>
        <ToastContainer />
      </div>
    );
  }

  return (
    <div className="app-shell h-full relative overflow-hidden bg-[var(--bg)]">
      {uiTheme === "liquid" && <LiquidGlassFilters />}
      <DynamicBackdrop />

      <div className="relative h-full flex flex-col">
        {/* 全屏播放时隐藏标题栏（窗口按钮随 setFullscreen 一并由系统隐藏）。
            占位 h-3：Titlebar 的拖拽热区已改为绝对覆盖层（不占布局），
            这里保留 12px 占位使内容区位置与原先完全一致 */}
        {!fullscreen && (
          <>
            <Titlebar />
            {uiTheme !== "liquid" && uiTheme !== "sheep" && <div className="h-3 shrink-0" />}
          </>
        )}

        <div className="behind-player relative flex flex-1 min-h-0">
          <Sidebar />

          <main className="flex-1 min-w-0 min-h-0 flex flex-col relative overflow-hidden">
            <div
              key={view === "folder" ? `folder:${activeFolderKey}` : `${view}:${viewParam}`}
              className="flex-1 min-h-0 flex flex-col anim-view"
            >
              <Suspense
                fallback={
                  <div className="flex-1 flex items-center justify-center text-[var(--ink-3)]">
                    <Loader2 size={20} className="animate-spin opacity-60" />
                  </div>
                }
              >
                {view === "library" && <LibraryView mode="library" />}
                {view === "folder" && <LibraryView mode="folder" folderKey={activeFolderKey} />}
                {view === "liked" && <LibraryView mode="liked" />}
                {view === "recent" && <LibraryView mode="recent" />}
                {view === "playlist" && <PlaylistDetail id={viewParam} />}
                {(view === "artist" || view === "album") && (
                  <ArtistAlbumView kind={view === "artist" ? "artist" : "album"} />
                )}
                {view === "sources" && <SourcesView />}
                {view === "netease" && <OnlineLibraryView key="netease" source="netease" />}
                {view === "qq" && <OnlineLibraryView key="qq" source="qq" />}
                {view === "kugou" && <OnlineLibraryView key="kugou" source="kugou" />}
                {view === "recognize" && <RecognizeView />}
                {view === "settings" && <SettingsView />}
              </Suspense>
            </div>
          </main>
        </div>

        {/* 播放条：播放页打开时居中（不再贴右侧内容区），全屏时隐藏由 hover 唤起 */}
        {!fullscreen && <PlayerBar centered={nowPlayingOpen} />}
      </div>

      {/* 播放队列：窗口级浮层（播放条上方右侧，z-[61] 盖在播放页 z-40 /
          播放条 z-50 之上，播放页/全屏下也能弹出） */}
      {queueOpen && (
        <Suspense fallback={null}>
          <QueuePanel />
        </Suspense>
      )}

      {/* 播放页：窗口级覆盖（背景与标题栏连为一体） */}
      {nowPlayingOpen && (
        <Suspense fallback={null}>
          <NowPlaying />
        </Suspense>
      )}

      {/* 全屏播放：无边框，顶部热区支持双击退出全屏，播放条隐藏、鼠标移至底部唤起 */}
      {fullscreen && (
        <>
          <div
            className="absolute top-0 left-0 right-0 h-9 z-[54] select-none"
            onDoubleClick={() => useStore.getState().toggleFullscreen(false)}
          />
          <FullscreenPlayerBar />
        </>
      )}

      <ToastContainer />

      {/* 自动更新弹窗：启动检查到新版本时自动弹出，设置页也可手动触发 */}
      <UpdateDialog />

      {/* Ctrl+K 跨源聚合快搜面板（按需懒加载） */}
      {quickSearchOpen && (
        <Suspense fallback={null}>
          <QuickSearchModal open={quickSearchOpen} onClose={() => setQuickSearchOpen(false)} />
        </Suspense>
      )}

      {/* 拖拽文件/文件夹悬停视觉提示 */}
      {isDragging && (
        <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-black/45 transition-all">
          <div
            className="glass-strong rounded-2xl border-2 border-dashed border-[var(--accent)] px-8 py-6 shadow-2xl flex flex-col items-center gap-3"
          >
            <Music2 className="w-10 h-10 text-[var(--accent)] animate-bounce" />
            <div className="text-[15px] font-medium text-[var(--ink)]">
              {tr("释放以导入歌曲或文件夹", "Drop to import tracks or folders")}
            </div>
            <div className="text-[12px] text-[var(--ink-2)]">
              {tr("单曲即刻播放 · 文件夹自动添加扫描", "Tracks play immediately · Folders are added & scanned")}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** 全屏播放时的唤起式播放条：贴底热区 hover 浮现，移开收回 */
function FullscreenPlayerBar() {
  const [show, setShow] = useState(false);
  return (
    <div
      className="absolute bottom-0 left-0 right-0 z-50"
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
    >
      {/* 贴底唤起热区（常驻可交互，24px 高） */}
      <div className="h-6" />
      <div
        className="px-6 pb-4 pt-1 transition-all duration-300 ease-out"
        style={{
          opacity: show ? 1 : 0,
          transform: show ? "translateY(0)" : "translateY(24px)",
          pointerEvents: show ? "auto" : "none",
        }}
      >
        <PlayerBar centered />
      </div>
    </div>
  );
}
