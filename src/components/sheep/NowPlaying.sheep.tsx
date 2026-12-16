import { lazy, Suspense, useEffect, useRef } from "react";
import { ChevronDown, Heart, Maximize2, Mic2, Minimize2 } from "lucide-react";
import { formatLyricSource } from "../../i18n";
import CoverImg from "../CoverImg";
import { getFxFrame, onFxFrame, setFxWanted } from "../../fx";
import { useNowPlayingController } from "../../hooks/useNowPlayingController";
import { lyricAdaptiveColors } from "../../utils";
import { SHEEP_ASSETS, SheepNowPlayingStageArt, SheepRuyiDivider, SheepSealStamp } from "./SheepArt";
import SheepBackdrop from "./SheepBackdrop";

const LyricMatchModal = lazy(() => import("../LyricMatchModal"));

const BRANCHES = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"];

/**
 * 实时音频律动星仪日冕环（外圈 60 道流金/青玉音韵光束）：
 * 接入 Rust 后端 30Hz FFT（fx.ts），围绕十二地支星仪外缘实时起伏；
 * 暂停或无实时音频帧时呈现优雅的缓动谐波星芒。
 */
function CelestialAudioHalo({
  playing,
  isLight,
}: {
  playing: boolean;
  isLight: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const size = 410;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bars = 60;
    const smoothed = new Float32Array(bars);
    let raf = 0;
    let last = 0;

    const render = (now: number) => {
      ctx.clearRect(0, 0, size, size);
      const cx = size / 2;
      const cy = size / 2;
      const innerR = 165;

      const { frame, age } = getFxFrame();
      const live = playing && age < 600 && frame.bands.length > 0;
      const t = now * 0.0014;

      for (let i = 0; i < bars; i++) {
        let target = 0.1;
        if (live) {
          const bIdx = Math.floor((i / bars) * frame.bands.length);
          const raw = frame.bands[bIdx] ?? 0;
          target = Math.min(1, 0.12 + raw * 1.18 + (frame.beat ? 0.14 : 0));
        } else if (playing && !reduceMotion) {
          const wave =
            0.5 +
            0.32 * Math.sin(t * 2.1 + i * 0.42) +
            0.18 * Math.cos(t * 1.4 - i * 0.28);
          target = 0.16 + wave * 0.36;
        }
        smoothed[i] += (target - smoothed[i]) * (live ? 0.32 : 0.15);

        const angle = (i / bars) * Math.PI * 2 - Math.PI / 2;
        const len = 6 + smoothed[i] * 28;
        const x1 = cx + Math.cos(angle) * innerR;
        const y1 = cy + Math.sin(angle) * innerR;
        const x2 = cx + Math.cos(angle) * (innerR + len);
        const y2 = cy + Math.sin(angle) * (innerR + len);

        const mix = (Math.sin(angle * 2 + t * 0.45) + 1) * 0.5;
        const alpha = (0.34 + smoothed[i] * 0.58).toFixed(3);
        const color = isLight
          ? mix > 0.46
            ? `rgba(196, 134, 42, ${alpha})`
            : `rgba(184, 48, 38, ${alpha})`
          : mix > 0.46
            ? `rgba(238, 202, 128, ${alpha})`
            : `rgba(88, 208, 182, ${alpha})`;

        ctx.strokeStyle = color;
        ctx.lineWidth = i % 5 === 0 ? 2.5 : 1.75;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();

        // 主刻度星尘光点
        if (i % 5 === 0) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(
            cx + Math.cos(angle) * (innerR + len + 4),
            cy + Math.sin(angle) * (innerR + len + 4),
            1.4,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }
      }
    };

    if (!playing || reduceMotion) {
      render(performance.now());
      return;
    }

    const loop = (now: number) => {
      if (!document.hidden && now - last >= 30) {
        last = now;
        render(now);
      }
      raf = requestAnimationFrame(loop);
    };
    const unsub = onFxFrame(() => {
      if (!raf) raf = requestAnimationFrame(loop);
    });
    raf = requestAnimationFrame(loop);

    return () => {
      unsub();
      cancelAnimationFrame(raf);
    };
  }, [playing, isLight]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute -inset-[35px] w-[calc(100%+70px)] h-[calc(100%+70px)]"
      aria-hidden="true"
    />
  );
}

/** 丁未祥羊专属全屏播放页：未宫星仪玉盘 + 实时音频日冕环 + 流金逐字歌词 */
export default function NowPlayingSheep() {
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
    canLike,
    isLiked,
    handleToggleLike,
    platformBadge,
  } = useNowPlayingController();

  useEffect(() => {
    setFxWanted(playing, "sheep-np");
    return () => setFxWanted(false, "sheep-np");
  }, [playing]);

  const isLight = theme === "light";
  const adaptive = palette.length >= 1 ? lyricAdaptiveColors(palette, theme) : null;
  const lyricVars = (adaptive?.vars ?? {}) as React.CSSProperties;
  const meshColors = adaptive?.mesh ?? [];
  const hasDynamicBg = meshColors.length >= 2 && !!adaptive?.baseBg;

  if (!current) return null;

  const hasLeftLyricMeta = Boolean(lyricSource || lyrics?.synced);

  return (
    <div
      className="absolute inset-0 z-40 anim-np overflow-hidden select-none flex flex-col transition-colors duration-700"
      style={{
        background: hasDynamicBg ? adaptive.baseBg : "var(--bg)",
        ...(lyricVars as React.CSSProperties),
      }}
    >
      {/* 背景层：封面取色流体 + 丁未祥羊动态星屑/落梅氛围 + 天际淡水印 */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        {!hasDynamicBg && skinUrl ? (
          <>
            <div
              className="absolute inset-0 scale-105"
              style={{
                backgroundImage: "var(--skin-url)",
                backgroundSize: "var(--skin-fill, cover)",
                backgroundPosition: "center",
                backgroundRepeat: "var(--skin-repeat, no-repeat)",
                filter: "blur(18px) saturate(1.18)",
                opacity: "var(--skin-img-opacity, 0.85)",
              }}
            />
            <div className="absolute inset-0" style={{ background: "var(--np-skin-veil)" }} />
          </>
        ) : (
          <SheepBackdrop subtle={hasDynamicBg} />
        )}

        {hasDynamicBg && (
          <>
            <div
              className="absolute -inset-[20%] dynamic-gradient-layer transition-opacity duration-700"
              style={{
                background: `radial-gradient(circle at 26% 36%, ${meshColors[0]} 0%, transparent 56%), radial-gradient(circle at 74% 28%, ${meshColors[1]} 0%, transparent 58%), radial-gradient(circle at 56% 78%, ${meshColors[2] ?? meshColors[0]} 0%, transparent 60%)`,
                opacity: isLight ? 0.56 : 0.68,
                animation: "slowSpin 52s linear infinite",
                animationPlayState: playing ? "running" : "paused",
                willChange: playing ? "transform" : "auto",
              }}
            />
            <div
              className="absolute inset-0"
              style={{
                background: isLight
                  ? "radial-gradient(ellipse 130% 110% at 50% 45%, rgba(250,244,233,0.22) 20%, rgba(244,232,212,0.52) 100%)"
                  : "radial-gradient(ellipse 130% 110% at 50% 45%, rgba(8,14,22,0.18) 25%, rgba(6,10,16,0.62) 100%)",
              }}
            />
          </>
        )}

        <SheepNowPlayingStageArt theme={theme} />
      </div>

      {/* 顶栏 */}
      <div className="relative flex items-center justify-between px-8 pt-11 h-24 z-20 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="sheep-seal !px-3 !py-1 !text-[11px]">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                playing
                  ? isLight
                    ? "bg-[#ffe2a0] shadow-[0_0_8px_#ffe2a0]"
                    : "bg-[#6be3c8] shadow-[0_0_8px_#6be3c8]"
                  : "bg-current opacity-45"
              }`}
            />
            <span className="sheep-serif tracking-[0.18em]">
              {isLight
                ? tr("丁未岁 · 云宣雅乐", "DING-WEI · IMPERIAL SILK")
                : tr("丁未岁 · 玄夜星仪", "DING-WEI · CELESTIAL RAM")}
            </span>
          </div>
          <SheepSealStamp char="未" size="sm" />
          {platformBadge && (
            <span className="text-[10.5px] px-2.5 py-0.5 rounded-full glass text-[var(--ink-2)]">
              {platformBadge}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            className="btn-ghost w-9 h-9 !rounded-full glass"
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
            className="btn-ghost w-9 h-9 !rounded-full glass"
            onClick={() => {
              if (fullscreen) toggleFullscreen(false);
              setNowPlayingOpen(false);
            }}
            title={tr("收起播放页", "Collapse Now Playing")}
          >
            <ChevronDown size={19} />
          </button>
        </div>
      </div>

      {/* 主体：左星仪玉盘 + 右流金歌词 */}
      <div className="relative flex gap-12 px-12 pb-[100px] items-stretch flex-1 min-h-0 z-10 max-w-[1440px] mx-auto w-full">
        {/* 左：十二地支星仪 + 旋转玉盘封面 */}
        <div className="w-[43%] max-w-[470px] flex flex-col items-center justify-center gap-6 shrink-0">
          <div className="relative w-[min(42vh,340px)] h-[min(42vh,340px)] flex items-center justify-center">
            {/* 实时音频 FFT 60 道流金/青玉外环日冕 */}
            <CelestialAudioHalo playing={playing} isLight={isLight} />

            {/* 顶部 12 点静态星仪金针（悬于星环外缘上方，绝不与「未」字重叠） */}
            <svg
              width="18"
              height="14"
              viewBox="0 0 18 14"
              fill="none"
              className="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]"
              aria-hidden="true"
            >
              <path
                d="M9 13 L4 4.5 L9 1 L14 4.5 Z"
                fill={isLight ? "#b82d25" : "#fae6b5"}
                stroke={isLight ? "#f4cf86" : "#56cbb1"}
                strokeWidth="0.9"
              />
            </svg>

            {/* 外环：十二地支浑天星仪（「未」字鎏金点亮，播放时缓转） */}
            <svg
              viewBox="0 0 340 340"
              fill="none"
              className={`absolute inset-0 w-full h-full pointer-events-none sheep-orbit-spin ${
                playing ? "" : "paused"
              }`}
              aria-hidden="true"
            >
              <circle
                cx="170"
                cy="170"
                r="160"
                stroke="var(--sheep-gold)"
                strokeWidth="1"
                strokeOpacity={isLight ? "0.52" : "0.45"}
              />
              <circle
                cx="170"
                cy="170"
                r="153"
                stroke="var(--sheep-gold)"
                strokeWidth="0.65"
                strokeDasharray="2 5"
                strokeOpacity={isLight ? "0.45" : "0.38"}
              />
              <circle
                cx="170"
                cy="170"
                r="130"
                stroke="var(--sheep-gold)"
                strokeWidth="0.75"
                strokeOpacity={isLight ? "0.38" : "0.32"}
              />
              {BRANCHES.map((ch, idx) => {
                // 让「未」（index 7）位于 12 点正上方起转，寓意丁未羊年当值
                const angleDeg = (idx - 7) * 30;
                const rad = ((angleDeg - 90) * Math.PI) / 180;
                const r = 142;
                const x = 170 + Math.cos(rad) * r;
                const y = 170 + Math.sin(rad) * r;
                const isWei = ch === "未";
                return (
                  <g key={ch} transform={`translate(${x}, ${y}) rotate(${angleDeg})`}>
                    {isWei && (
                      <circle
                        cx="0"
                        cy="0"
                        r="10.5"
                        fill={isLight ? "rgba(184, 45, 37, 0.9)" : "rgba(230, 195, 122, 0.26)"}
                        stroke="var(--sheep-gold-bright)"
                        strokeWidth="1"
                      />
                    )}
                    <text
                      x="0"
                      y="3.8"
                      textAnchor="middle"
                      fontSize={isWei ? "11" : "9.5"}
                      fontWeight={isWei ? "700" : "500"}
                      fill={
                        isWei
                          ? isLight
                            ? "#fff5de"
                            : "#fff2ce"
                          : isLight
                            ? "rgba(110, 74, 34, 0.78)"
                            : "rgba(230, 195, 122, 0.62)"
                      }
                      style={{ fontFamily: "var(--sheep-font-serif)" }}
                    >
                      {ch}
                    </text>
                  </g>
                );
              })}
            </svg>

            {/* 居中旋转玉盘封面（点击可切换播放/暂停） */}
            <button
              type="button"
              onClick={togglePlay}
              title={playing ? tr("点击暂停", "Click to pause") : tr("点击播放", "Click to play")}
              className="group relative w-[216px] h-[216px] rounded-full p-[6px] cursor-pointer transition-transform duration-300 hover:scale-[1.02]"
              style={{
                background: isLight
                  ? "linear-gradient(135deg, #fbe8b8 0%, #c8913a 48%, #f5d896 100%)"
                  : "linear-gradient(135deg, #64d3ba 0%, #ebd089 52%, #9a7432 100%)",
                boxShadow: "var(--cover-shadow-lg)",
              }}
            >
              <div
                className={`relative w-full h-full rounded-full overflow-hidden sheep-disc-spin ${
                  playing ? "is-playing" : ""
                }`}
              >
                {current.cover ? (
                  <>
                    <CoverImg
                      src={current.cover}
                      seed={current.title}
                      className="w-full h-full rounded-full object-cover"
                      iconSize={48}
                    />
                    <div
                      className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-10 rounded-full flex items-center justify-center"
                      style={{
                        background: isLight
                          ? "radial-gradient(circle, #faf2e2 0%, #e6c684 100%)"
                          : "radial-gradient(circle, #182b3b 0%, #0b1620 100%)",
                        border: "1.5px solid var(--sheep-gold)",
                        boxShadow: "0 2px 10px rgba(0,0,0,0.45)",
                      }}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{
                          background: isLight ? "#b52b24" : "#56cbb1",
                          boxShadow: isLight
                            ? "0 0 8px rgba(181,43,36,0.55)"
                            : "0 0 8px rgba(86,203,177,0.7)",
                        }}
                      />
                    </div>
                  </>
                ) : (
                  /* 无封面时呈现典藏祥羊鎏金珐琅唱片玉盘，彻底告别单调占位音符 */
                  <div
                    className="w-full h-full rounded-full flex items-center justify-center relative"
                    style={{
                      background: isLight
                        ? "radial-gradient(circle at 38% 32%, #7f1b1d 0%, #560f13 62%, #3a090d 100%)"
                        : "radial-gradient(circle at 38% 32%, #172f40 0%, #0b1824 62%, #060d14 100%)",
                    }}
                  >
                    <img
                      src={isLight ? SHEEP_ASSETS.emblemLight : SHEEP_ASSETS.emblemDark}
                      alt=""
                      draggable={false}
                      className="w-[88%] h-[88%] object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.45)]"
                    />
                  </div>
                )}
                {/* 柔和玉盘光泽边环 */}
                <div
                  className="pointer-events-none absolute inset-0 rounded-full"
                  style={{
                    boxShadow: "inset 0 0 0 2px rgba(255, 245, 220, 0.3)",
                  }}
                />
              </div>
            </button>
          </div>

          {/* 曲目信息与歌词工具条 */}
          <div className="text-center max-w-full px-2 np-shadowed">
            <div className="text-[22px] font-bold text-[var(--ink)] truncate tracking-tight">
              {current.title}
            </div>
            <div className="text-[13.5px] text-[var(--ink-2)] mt-1 truncate">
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
                    size={15}
                    className={isLiked ? "fill-[#d8473c] text-[#d8473c]" : ""}
                  />
                </button>
              )}
              {current.album && (
                <span className="text-[12px] text-[var(--ink-3)] truncate max-w-[220px]">
                  {current.album}
                </span>
              )}
            </div>
            <div className="flex items-center justify-center gap-2 mt-3 text-[11px] text-[var(--ink-3)]">
              {lyricSource && (
                <span className="flex items-center gap-1 opacity-80">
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
                        ? "text-[var(--sheep-gold-bright)] font-semibold"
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
              {hasLeftLyricMeta && <span className="opacity-40">|</span>}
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

        {/* 右：流金逐字滚动歌词 */}
        <div className="flex-1 min-w-0 relative flex flex-col justify-center">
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
              <div className="flex flex-col items-center gap-3.5 text-[var(--ink-3)] pt-[28%] px-6">
                {lyrics && lyrics.lines.length ? (
                  <>
                    <Mic2 size={24} className="text-[var(--sheep-gold)] opacity-75" />
                    {lyrics.lines.map((l, i) => (
                      <p
                        key={i}
                        className="text-[15px] text-[var(--ink-2)] text-center leading-relaxed"
                      >
                        {l.text}
                      </p>
                    ))}
                  </>
                ) : (
                  <>
                    <SheepRuyiDivider className="w-40 opacity-85" />
                    <div className="sheep-serif text-[18px] tracking-[0.22em] text-[var(--ink-2)]">
                      {tr("纯乐清韵 · 静听天籁", "SERENE INSTRUMENTAL")}
                    </div>
                    <div className="text-[12px] text-[var(--ink-3)] tracking-wider">
                      {tr("暂未匹配到同步歌词，可于左侧点击「匹配歌词」寻词", "No synced lyrics yet · Click Match on the left")}
                    </div>
                    <SheepRuyiDivider className="w-28 opacity-60" />
                  </>
                )}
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
