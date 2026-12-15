import { useEffect } from "react";
import { ChevronDown, Heart, Maximize2, Mic2, Minimize2 } from "lucide-react";
import { formatLyricSource } from "../i18n";
import CoverImg from "./CoverImg";
import VUMeter from "./VUMeter";
import Tonearm from "./Tonearm";
import LyricMatchModal from "./LyricMatchModal";
import { setFxWanted } from "../fx";
import { useNowPlayingController } from "../hooks/useNowPlayingController";

export default function NowPlaying() {
  const {
    tr,
    current,
    setNowPlayingOpen,
    fullscreen,
    toggleFullscreen,
    togglePlay,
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
    palette,
    isLiked,
    handleToggleLike,
    platformBadge,
  } = useNowPlayingController({
    farOpacity: 0.42,
    farScale: 0.92,
    nearOpacityStep: 0.08,
    nearScaleStep: 0.018,
    fallbackMinPalette: 2,
    clearPaletteOnError: true,
  });

  // 仅在播放态开启后端音频频谱分析（驱动 VU 表和电平指示），暂停或卸载时关闭省电省 CPU
  useEffect(() => {
    setFxWanted(playing, "skeuo-vu");
    return () => {
      setFxWanted(false, "skeuo-vu");
    };
  }, [playing]);

  if (!current) return null;

  return (
    <div
      className="absolute inset-0 z-40 anim-np overflow-hidden select-none flex flex-col"
      style={{ background: "var(--bg)" }}
    >
      {/* 拟物底板：默认拉丝阳极底板；启用皮肤时无缝透出当前皮肤氛围 */}
      {skinUrl ? (
        <>
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              backgroundImage: "var(--skin-url)",
              backgroundSize: "var(--skin-fill, cover)",
              backgroundPosition: "center",
              backgroundRepeat: "var(--skin-repeat, no-repeat)",
              opacity: "var(--skin-img-opacity, 0.85)",
            }}
          />
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              background: "var(--skin-scrim)",
              opacity: "var(--skin-scrim-opacity, 1)",
            }}
          />
        </>
      ) : (
        <div className="absolute inset-0 skeuo-chassis-bg pointer-events-none" />
      )}

      {/* 胆机/仪表发光氛围衬底：由封面主色温润晕染 */}
      {palette.length >= 2 && (
        <div
          className="absolute inset-0 pointer-events-none transition-opacity duration-1000"
          style={{
            background: `radial-gradient(ellipse 80% 65% at 32% 45%, ${palette[0].replace(/^hsl\((.+)\)$/, "hsla($1, 0.14)")} 0%, ${palette[1].replace(/^hsl\((.+)\)$/, "hsla($1, 0.07)")} 48%, transparent 78%)`,
            opacity: theme === "light" ? 0.25 : 0.58,
          }}
        />
      )}

      {/* 顶栏 */}
      <div className="relative flex items-center justify-between max-w-[1440px] mx-auto w-full px-6 pt-10 pb-3 shrink-0 z-20">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-[var(--sk-groove-bg)] border border-[var(--sk-groove-border)] shadow-[var(--sk-groove-shadow)]">
            <div className={playing ? "skeuo-led-on" : "skeuo-led-off"} />
            <span className="text-[10px] font-semibold tracking-[0.18em] text-[var(--ink-2)] uppercase">
              {playing ? "PHONO · 33⅓ RPM" : "STANDBY"}
            </span>
          </div>
          <span className="text-[10px] font-mono text-[var(--ink-3)] hidden md:inline-block tracking-[0.2em]">
            DIRECT DRIVE STUDIO
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            className="btn-ghost !w-8 !h-8 !rounded-lg"
            onClick={() => toggleFullscreen()}
            title={
              fullscreen
                ? tr("退出全屏", "Exit Fullscreen")
                : tr("全屏播放（无边框）", "Fullscreen (Borderless)")
            }
          >
            {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            className="btn-ghost !w-8 !h-8 !rounded-lg"
            onClick={() => {
              if (fullscreen) toggleFullscreen(false);
              setNowPlayingOpen(false);
            }}
            title={tr("收起播放页", "Collapse Now Playing")}
          >
            <ChevronDown size={18} />
          </button>
        </div>
      </div>

      {/* 主体机台 */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center gap-6 xl:gap-8 px-6 pt-1 pb-[106px] z-10 max-w-[1440px] mx-auto w-full">
        {/* 左舱：直驱黑胶唱机工作台 */}
        <div className="w-[43%] min-w-[350px] max-w-[490px] h-full max-h-[600px] flex flex-col shrink-0">
          <div className="skeuo-turntable-deck rounded-2xl p-5 sm:p-6 relative w-full h-full flex flex-col items-center justify-between">
            <div className="relative flex-1 min-h-0 w-full flex items-center justify-center">
              <div className="relative w-full max-w-[420px] aspect-[1.22/1] max-h-full flex items-center justify-start pl-2 sm:pl-4">
                <div className="relative h-[94%] aspect-square rounded-full skeuo-turntable-well flex items-center justify-center shrink-0">
                  <div className="relative w-[calc(100%-10px)] h-[calc(100%-10px)] rounded-full skeuo-platter-rim flex items-center justify-center">
                    <div className="absolute inset-[2px] rounded-full skeuo-strobe-rim pointer-events-none opacity-65" />

                    <div
                      className={`relative w-[calc(100%-14px)] h-[calc(100%-14px)] rounded-full skeuo-vinyl-disc skeuo-vinyl-spin flex items-center justify-center ${
                        playing ? "is-playing" : ""
                      }`}
                    >
                      <div
                        className="absolute inset-0 rounded-full pointer-events-none"
                        style={{
                          background:
                            "conic-gradient(from 38deg at 50% 50%, rgba(255,244,224,0.2) 0deg, rgba(255,255,255,0.03) 26deg, transparent 48deg, transparent 148deg, rgba(210,230,255,0.04) 168deg, rgba(255,250,240,0.2) 182deg, rgba(255,255,255,0.03) 208deg, transparent 230deg, transparent 330deg, rgba(255,255,255,0.03) 348deg, rgba(255,244,224,0.2) 360deg)",
                        }}
                      />

                      <div className="relative w-[43%] h-[43%] rounded-full overflow-hidden border-2 border-white/20 shadow-[0_0_0_2px_rgba(0,0,0,0.78),inset_0_2px_6px_rgba(0,0,0,0.85)]">
                        <CoverImg
                          src={current.cover}
                          seed={current.title}
                          className="w-full h-full object-cover"
                          iconSize={28}
                        />
                        <div className="absolute inset-0 bg-gradient-to-br from-white/10 via-transparent to-black/25 pointer-events-none" />
                      </div>

                      <div className="absolute w-3.5 h-3.5 rounded-full skeuo-record-clamp flex items-center justify-center z-10 pointer-events-none">
                        <div className="w-1 h-1 rounded-full bg-[#111]" />
                      </div>
                    </div>
                  </div>
                </div>

                <Tonearm
                  playing={playing}
                  className="absolute top-[1%] right-[0%] w-[29%] h-[86%] z-20"
                />

                <button
                  type="button"
                  onClick={() => togglePlay()}
                  title={playing ? tr("暂停", "Pause") : tr("播放", "Play")}
                  className="btn-ghost absolute bottom-1 right-1 z-20 !px-2.5 !py-1 !rounded-md flex items-center gap-1.5 text-[9px] font-mono font-bold tracking-[0.14em]"
                >
                  <span
                    className={
                      playing ? "skeuo-led-on !w-1.5 !h-1.5" : "skeuo-led-off !w-1.5 !h-1.5"
                    }
                  />
                  {playing ? "STOP" : "START"}
                </button>
              </div>
            </div>

            <div className="w-full text-center mt-3 pt-3.5 border-t border-[var(--sk-divider)] px-1 flex flex-col items-center shrink-0">
              <h1 className="text-[19px] xl:text-[21px] font-black text-[var(--ink)] tracking-tight truncate max-w-full leading-tight">
                {current.title}
              </h1>
              <div className="text-[12.5px] text-[var(--ink-2)] font-semibold mt-1 truncate max-w-full">
                {current.artist}
              </div>

              <div className="flex items-center gap-1.5 mt-3 px-2.5 py-1.5 rounded-xl skeuo-well">
                <button
                  className="btn-ghost !w-7 !h-7 !rounded-lg relative flex items-center justify-center shrink-0"
                  onClick={handleToggleLike}
                  title={
                    isLiked
                      ? tr("取消收藏", "Unlike")
                      : tr("收藏至“我喜欢”", "Add to Liked Songs")
                  }
                >
                  <Heart
                    size={14}
                    className={
                      isLiked ? "fill-[#e0533f] text-[#e0533f]" : "text-[var(--ink-3)]"
                    }
                  />
                </button>

                <span className="text-[10.5px] font-medium text-[var(--ink-2)] px-2 py-0.5 rounded-md bg-[var(--shade)] border border-[var(--sk-edge)] max-w-[155px] truncate">
                  {current.album ? `${platformBadge} · ${current.album}` : platformBadge}
                </span>

                <div className="w-px h-3.5 bg-[var(--sk-divider)]" />

                <button
                  disabled={!hasTrans}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-semibold transition-all flex items-center gap-1 ${
                    !hasTrans
                      ? "opacity-50 cursor-not-allowed text-[var(--ink-3)]"
                      : lyricsShowTrans
                        ? "bg-[var(--accent)] text-white shadow-sm"
                        : "btn-ghost"
                  }`}
                  onClick={() => setLyricsShowTrans(!lyricsShowTrans)}
                  title={
                    hasTrans
                      ? tr("显示 / 隐藏歌词翻译", "Show / Hide Lyrics Translation")
                      : tr("当前曲目无翻译", "No translation available")
                  }
                >
                  {hasTrans && (
                    <span
                      className={`!w-1.5 !h-1.5 ${
                        lyricsShowTrans ? "skeuo-led-on" : "skeuo-led-off"
                      }`}
                    />
                  )}
                  {tr("译", "TR")}
                </button>

                <div className="w-px h-3.5 bg-[var(--sk-divider)]" />

                <div className="flex items-center gap-1">
                  <button
                    className="btn-ghost !w-6 !h-6 !rounded-md text-[10.5px] font-black"
                    onClick={() => setLyricsFontScale(Math.max(0.8, lyricsFontScale - 0.1))}
                    title={tr("减小歌词字号", "Decrease lyrics font size")}
                  >
                    A-
                  </button>
                  <button
                    className="btn-ghost !w-6 !h-6 !rounded-md text-[10.5px] font-black"
                    onClick={() => setLyricsFontScale(Math.min(1.5, lyricsFontScale + 0.1))}
                    title={tr("增大歌词字号", "Increase lyrics font size")}
                  >
                    A+
                  </button>
                </div>
                {current.kind === "track" && current.id != null && (
                  <>
                    <div className="w-px h-3.5 bg-[var(--sk-divider)]" />
                    <button
                      className="btn-ghost !px-2 !h-6 !rounded-md text-[10.5px] font-bold shrink-0"
                      onClick={() => setMatchOpen(true)}
                      title={tr("手动匹配、更换或导出本地歌词", "Match, replace, or export local lyrics")}
                    >
                      {tr("匹配", "Match")}
                    </button>
                  </>
                )}
              </div>

              {lyricSource && (
                <div className="text-[9.5px] font-mono text-[var(--ink-3)] tracking-wider mt-2 opacity-70">
                  {tr("歌词来源：", "LYRICS SOURCE: ")}
                  {formatLyricSource(lyricSource)}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 右舱：精密声学监听歌词舱 */}
        <div className="flex-1 min-w-0 h-full max-h-[600px] flex flex-col skeuo-acoustic-bay rounded-2xl p-4 sm:p-5 relative">
          <div className="shrink-0 mb-4 z-10">
            <VUMeter playing={playing} />
          </div>

          <div className="relative flex-1 min-h-0 w-full rounded-xl overflow-hidden skeuo-lyric-viewport p-1">
            <div
              ref={scrollRef}
              className="relative h-full overflow-y-auto py-[22%] lyrics-mask px-4 text-center"
              style={{
                scrollbarWidth: "none",
                msOverflowStyle: "none",
                zoom: lyricsFontScale,
              }}
            >
              {lyricsLoading && (
                <div className="text-[var(--ink-3)] text-[13px] text-center pt-24 tracking-wider flex flex-col items-center gap-3">
                  <div className="w-6 h-6 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin" />
                  {tr("正在校准声学歌词母带…", "Calibrating acoustic lyric stream…")}
                </div>
              )}

              {!lyricsLoading && syncedLines.length === 0 && (
                <div className="flex flex-col items-center gap-3.5 text-[var(--ink-3)] pt-[24%] select-none">
                  <div className="w-12 h-12 rounded-full bg-[var(--shade-strong)] border border-[var(--sk-groove-border)] flex items-center justify-center shadow-[var(--sk-groove-shadow)]">
                    <Mic2 size={22} className="text-[var(--ink-2)]" />
                  </div>
                  <div className="text-[13.5px] font-medium tracking-wide">
                    {lyrics && lyrics.lines.length
                      ? lyrics.lines.map((l, i) => (
                          <p
                            key={i}
                            className="text-[14px] text-[var(--ink-2)] text-center leading-relaxed"
                          >
                            {l.text}
                          </p>
                        ))
                      : tr("暂无同步歌词", "No synced lyrics")}
                  </div>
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
                    className="lyric-line lyric-fill px-4 py-[9px] text-center cursor-pointer select-none"
                  >
                    <span className="inline-block transition-transform duration-300">{text}</span>
                    {lyricsShowTrans && l.trans && (
                      <div className="text-[12.5px] leading-snug mt-1 opacity-70 font-normal tracking-normal">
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
      </div>
      {current.kind === "track" && current.id != null && (
        <LyricMatchModal
          open={matchOpen}
          onClose={() => setMatchOpen(false)}
          trackId={current.id}
          title={current.title}
          artist={current.artist}
          durationMs={current.durationMs}
        />
      )}
    </div>
  );
}
