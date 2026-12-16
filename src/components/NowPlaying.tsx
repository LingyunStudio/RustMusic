import { lazy, Suspense } from "react";
import { ChevronDown, Heart, Maximize2, Mic2, Minimize2, Music4 } from "lucide-react";
import { useStore } from "../store";
import { formatLyricSource } from "../i18n";
import CoverImg from "./CoverImg";
import { useNowPlayingController } from "../hooks/useNowPlayingController";
import { lyricAdaptiveColors } from "../utils";

const NowPlayingSkeuo = lazy(() => import("./NowPlaying.skeuo"));
const NowPlayingSheep = lazy(() => import("./sheep/NowPlaying.sheep"));
const LyricMatchModal = lazy(() => import("./LyricMatchModal"));

export default function NowPlaying() {
  const uiTheme = useStore((s) => s.uiTheme);
  if (uiTheme === "skeuo") {
    return (
      <Suspense fallback={null}>
        <NowPlayingSkeuo />
      </Suspense>
    );
  }
  if (uiTheme === "sheep") {
    return (
      <Suspense fallback={null}>
        <NowPlayingSheep />
      </Suspense>
    );
  }
  return <NowPlayingStandardOrLiquid isLiquid={uiTheme === "liquid"} />;
}

function NowPlayingStandardOrLiquid({ isLiquid }: { isLiquid: boolean }) {
  const {
    tr,
    current,
    setNowPlayingOpen,
    fullscreen,
    toggleFullscreen,
    lyrics,
    lyricsLoading,
    lyricSource,
    seek,
    playing,
    lyricsShowTrans,
    setLyricsShowTrans,
    lyricsFontScale,
    setLyricsFontScale,
    theme,
    skinUrl,
    matchOpen,
    setMatchOpen,
    scrollRef,
    lineRefs,
    renderFrameRef,
    hasTrans,
    syncedLines,
    coverUrl,
    palette,
    canLike,
    isLiked,
    handleToggleLike,
  } = useNowPlayingController();

  const adaptive = palette.length >= 1 ? lyricAdaptiveColors(palette, theme) : null;
  const lyricVars = (adaptive?.vars ?? {}) as React.CSSProperties;
  const meshColors = adaptive?.mesh ?? [];
  const hasDynamicBg = meshColors.length >= 2 && !!adaptive?.baseBg;

  if (!current) return null;

  return (
    <div
      className="absolute inset-0 z-40 anim-np overflow-hidden transition-colors duration-700"
      style={{
        background: hasDynamicBg ? adaptive.baseBg : "var(--bg)",
        ...(lyricVars as React.CSSProperties),
      }}
    >
      {/* 背景：优先封面取色动态渐变；无封面且启用皮肤时自然透出柔化皮肤氛围 */}
      <div className="absolute inset-0 overflow-hidden">
        {!hasDynamicBg && skinUrl && (
          <>
            <div
              className="absolute inset-0 scale-105"
              style={{
                backgroundImage: "var(--skin-url)",
                backgroundSize: "var(--skin-fill, cover)",
                backgroundPosition: "center",
                backgroundRepeat: "var(--skin-repeat, no-repeat)",
                filter: "blur(18px) saturate(1.2)",
                opacity: "var(--skin-img-opacity, 0.85)",
              }}
            />
            <div className="absolute inset-0" style={{ background: "var(--np-skin-veil)" }} />
          </>
        )}
        {!hasDynamicBg && !skinUrl && (
          <div
            className="absolute inset-0 transition-colors duration-1000"
            style={{
              background:
                "linear-gradient(180deg, var(--backdrop-1) 0%, var(--backdrop-2) 55%, var(--bg) 100%)",
            }}
          />
        )}
        {hasDynamicBg && (
          <>
            <div
              className="absolute -inset-[20%] dynamic-gradient-layer transition-opacity duration-700"
              style={{
                background: `radial-gradient(circle at 28% 34%, ${meshColors[0]} 0%, transparent 56%), radial-gradient(circle at 74% 30%, ${meshColors[1]} 0%, transparent 58%), radial-gradient(circle at 58% 76%, ${meshColors[2] ?? meshColors[0]} 0%, transparent 60%), radial-gradient(circle at 20% 78%, ${meshColors[3] ?? meshColors[1]} 0%, transparent 56%)`,
                opacity: theme === "light" ? 0.68 : 0.78,
                animation: "slowSpin 48s linear infinite",
                animationPlayState: playing ? "running" : "paused",
                willChange: playing ? "transform" : "auto",
              }}
            />
            <div
              className="absolute rounded-full np-ambient-blob"
              style={{
                background: `radial-gradient(circle at center, ${adaptive.blobs[0]} 0%, transparent 72%)`,
                width: "76%",
                height: "72%",
                left: "-6%",
                top: "-18%",
                animation: "blobDrift 17s ease-in-out infinite",
                animationPlayState: playing ? "running" : "paused",
                willChange: playing ? "transform, opacity" : "auto",
                ["--blob-a" as string]: theme === "light" ? 0.48 : 0.44,
              }}
            />
            <div
              className="absolute rounded-full np-ambient-blob"
              style={{
                background: `radial-gradient(circle at center, ${adaptive.blobs[1]} 0%, transparent 72%)`,
                width: "72%",
                height: "68%",
                left: "36%",
                top: "36%",
                animation: "blobDrift 21s ease-in-out infinite",
                animationDelay: "-7s",
                animationPlayState: playing ? "running" : "paused",
                willChange: playing ? "transform, opacity" : "auto",
                ["--blob-a" as string]: theme === "light" ? 0.44 : 0.38,
              }}
            />
          </>
        )}
        <div
          className="absolute inset-0"
          style={{
            background:
              theme === "light"
                ? "radial-gradient(ellipse 130% 110% at 50% 45%, transparent 52%, rgba(255,255,255,0.22) 100%)"
                : "radial-gradient(ellipse 130% 110% at 50% 45%, transparent 50%, rgba(4,6,10,0.48) 100%)",
          }}
        />
      </div>

      {/* 顶栏 */}
      <div className="relative flex items-center justify-between px-8 pt-12 h-24">
        <span className="text-[11px] text-[var(--ink-3)] tracking-[0.26em] flex items-center gap-2.5">
          <Music4 size={14} />
          {tr("正在播放", "NOW PLAYING")}
        </span>
        {isLiquid ? (
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-full liquid-card shadow-lg">
            <button
              className="btn-ghost w-9 h-9 !rounded-full"
              onClick={() => toggleFullscreen()}
              title={
                fullscreen
                  ? tr("退出全屏", "Exit Fullscreen")
                  : tr("全屏播放（无边框）", "Fullscreen (Borderless)")
              }
            >
              {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
            <button
              className="btn-ghost w-9 h-9 !rounded-full"
              onClick={() => {
                if (fullscreen) toggleFullscreen(false);
                setNowPlayingOpen(false);
              }}
              title={tr("收起播放页", "Collapse Now Playing")}
            >
              <ChevronDown size={19} />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              className="btn-ghost w-10 h-10 !rounded-full"
              onClick={() => toggleFullscreen()}
              title={
                fullscreen
                  ? tr("退出全屏", "Exit Fullscreen")
                  : tr("全屏播放（无边框）", "Fullscreen (Borderless)")
              }
            >
              {fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
            </button>
            <button
              className="btn-ghost w-10 h-10 !rounded-full"
              onClick={() => {
                if (fullscreen) toggleFullscreen(false);
                setNowPlayingOpen(false);
              }}
              title={tr("收起播放页", "Collapse Now Playing")}
            >
              <ChevronDown size={20} />
            </button>
          </div>
        )}
      </div>

      {/* 主体 */}
      <div className="relative flex gap-14 px-14 pb-8 items-stretch h-[calc(100%-96px)]">
        {/* 左：封面 */}
        <div className="w-[40%] max-w-[440px] flex flex-col items-center justify-center gap-5">
          <div className={`relative ${isLiquid ? "group" : ""}`}>
            <div
              className={`absolute -inset-10 rounded-[48px] ${
                isLiquid
                  ? "opacity-50 blur-3xl transition-all duration-1000"
                  : "opacity-40 blur-3xl transition-colors duration-1000"
              }`}
              style={{
                background: coverUrl
                  ? `url("${coverUrl.replace(/["\\]/g, "\\$&")}") center/cover`
                  : "linear-gradient(135deg, var(--accent), var(--accent-strong))",
              }}
            />
            <CoverImg
              src={current.cover}
              seed={current.title}
              className={
                isLiquid
                  ? "w-[min(38vh,360px)] h-[min(38vh,360px)] rounded-[32px] shadow-[var(--cover-shadow-lg)] relative ring-1 ring-white/30 transition-transform duration-500 group-hover:scale-[1.02]"
                  : "w-[min(36vh,340px)] h-[min(36vh,340px)] rounded-[28px] shadow-[var(--cover-shadow-lg)] relative"
              }
              iconSize={56}
            />
          </div>
          <div className="text-center max-w-full np-shadowed">
            <div className="text-[22px] font-bold text-[var(--ink)] truncate">
              {current.title}
            </div>
            <div className="text-[13px] text-[var(--ink-2)] mt-1 truncate">
              {current.artist}
            </div>
            <div className="flex items-center justify-center gap-2.5 mt-2.5">
              {canLike && (
                <button
                  className="btn-ghost w-8 h-8 !rounded-full glass"
                  onClick={handleToggleLike}
                  title={
                    isLiked
                      ? tr("取消喜欢", "Unlike")
                      : tr("收藏到“我喜欢”", "Add to Liked Songs")
                  }
                >
                  <Heart
                    size={16}
                    className={isLiked ? "fill-[#e0533f] text-[#e0533f]" : ""}
                  />
                </button>
              )}
              {current.album && (
                <span className="text-[12px] text-[var(--ink-3)] truncate max-w-[200px]">
                  {current.album}
                </span>
              )}
            </div>
            {/* 歌词来源 + 字体缩放 / 译文开关 */}
            <div className="flex items-center justify-center gap-2 mt-3 text-[11px] text-[var(--ink-3)]">
              {lyricSource && (
                <span className="flex items-center gap-1 opacity-75">
                  <Mic2 size={11} />
                  {formatLyricSource(lyricSource)}
                </span>
              )}
              {lyrics?.synced && (
                <button
                  className={`px-1.5 py-0.5 rounded transition-colors ${
                    !hasTrans
                      ? "opacity-30 cursor-not-allowed text-[var(--ink-3)]"
                      : lyricsShowTrans
                        ? "text-[var(--accent-strong)] font-semibold"
                        : "opacity-75 hover:opacity-100"
                  }`}
                  disabled={!hasTrans}
                  onClick={() => setLyricsShowTrans(!lyricsShowTrans)}
                  title={
                    !hasTrans
                      ? tr("当前歌词无翻译", "No translation available")
                      : lyricsShowTrans
                        ? tr("隐藏歌词翻译", "Hide translation")
                        : tr("显示歌词翻译", "Show translation")
                  }
                >
                  {tr("译", "TR")}
                </button>
              )}
              <span className="opacity-40">|</span>
              <button
                className="px-1 py-0.5 rounded hover:text-[var(--ink)] transition-colors font-semibold"
                onClick={() => setLyricsFontScale(lyricsFontScale - 0.1)}
                title={tr("减小歌词字号", "Decrease lyric font size")}
              >
                A-
              </button>
              <button
                className="px-1 py-0.5 rounded hover:text-[var(--ink)] transition-colors font-semibold"
                onClick={() => setLyricsFontScale(lyricsFontScale + 0.1)}
                title={tr("增大歌词字号", "Increase lyric font size")}
              >
                A+
              </button>
              {current.kind === "track" && current.id != null && (
                <>
                  <span className="opacity-40">|</span>
                  <button
                    className="px-1.5 py-0.5 rounded hover:text-[var(--ink)] transition-colors font-medium"
                    onClick={() => setMatchOpen(true)}
                    title={tr("手动匹配、更换或导出本地歌词", "Match, replace, or export local lyrics")}
                  >
                    {tr("匹配歌词", "Match")}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* 右：歌词 */}
        <div
          className={
            isLiquid
              ? "flex-1 min-w-0 relative h-full flex flex-col justify-center px-4 overflow-hidden"
              : "flex-1 min-w-0 relative"
          }
        >
          <div
            ref={scrollRef}
            className="relative h-full overflow-y-auto py-[28%] lyrics-mask pr-3"
            style={{ scrollbarWidth: "none", zoom: lyricsFontScale }}
          >
            {lyricsLoading && (
              <div className="text-[var(--ink-3)] text-[13px] text-center pt-20">
                {tr("正在加载歌词…", "Loading lyrics…")}
              </div>
            )}
            {!lyricsLoading && syncedLines.length === 0 && (
              <div className="flex flex-col items-center gap-4 text-[var(--ink-3)] pt-[30%]">
                <Mic2 size={28} />
                {lyrics && lyrics.lines.length
                  ? lyrics.lines.map((l, i) => (
                      <p
                        key={i}
                        className="text-[15px] text-[var(--ink-2)] text-center leading-relaxed"
                      >
                        {l.text}
                      </p>
                    ))
                  : tr("暂无歌词", "No lyrics")}
              </div>
            )}
            {syncedLines.map((l, i) => {
              const text = l.text || "···";
              return (
                <div
                  key={i}
                  ref={(el) => {
                    lineRefs.current[i] = el;
                  }}
                  onClick={() => {
                    if (l.timeMs == null) return;
                    seek(l.timeMs);
                    renderFrameRef.current();
                  }}
                  className="lyric-line lyric-fill px-4 py-[9px] text-center cursor-pointer"
                >
                  {text}
                  {lyricsShowTrans && l.trans && (
                    <div className="text-[12.5px] leading-snug mt-0.5 opacity-80">
                      {l.trans}
                    </div>
                  )}
                  <div className="lyric-fill-ov" aria-hidden>
                    <span>{text}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {matchOpen && current.kind === "track" && current.id != null && (
        <Suspense fallback={null}>
          <LyricMatchModal
            open={matchOpen}
            onClose={() => setMatchOpen(false)}
            trackId={current.id}
            title={current.title}
            artist={current.artist}
            durationMs={current.durationMs}
          />
        </Suspense>
      )}
    </div>
  );
}
