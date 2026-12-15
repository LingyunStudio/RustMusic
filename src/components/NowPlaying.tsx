import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Heart, Maximize2, Mic2, Minimize2, Music4 } from "lucide-react";
import { useStore } from "../store";
import { formatLyricSource, useI18n } from "../i18n";
import CoverImg from "./CoverImg";
import { api, coverSrc } from "../api";

const NowPlayingSkeuo = lazy(() => import("./NowPlaying.skeuo"));
const LyricMatchModal = lazy(() => import("./LyricMatchModal"));
import { skinUri } from "../skins";
import {
  applyLyricFill,
  clearLyricFill,
  extractCoverPaletteCached,
  extractPalette,
  fetchRemoteCover,
  getCachedRemoteCover,
  isRemoteCover,
  lyricAdaptiveColors,
  lyricLineProgress,
} from "../utils";

export default function NowPlaying() {
  const uiTheme = useStore((s) => s.uiTheme);
  if (uiTheme === "skeuo") {
    return (
      <Suspense fallback={null}>
        <NowPlayingSkeuo />
      </Suspense>
    );
  }
  return <NowPlayingStandardOrLiquid isLiquid={uiTheme === "liquid"} />;
}

function NowPlayingStandardOrLiquid({ isLiquid }: { isLiquid: boolean }) {
  const { tr } = useI18n();
  const current = useStore((s) => s.current);
  const setNowPlayingOpen = useStore((s) => s.setNowPlayingOpen);
  const fullscreen = useStore((s) => s.fullscreen);
  const toggleFullscreen = useStore((s) => s.toggleFullscreen);
  const toggleLike = useStore((s) => s.toggleLike);
  const lyrics = useStore((s) => s.lyrics);
  const lyricsLoading = useStore((s) => s.lyricsLoading);
  const lyricSource = useStore((s) => s.lyrics?.source);
  const loadLyricsByKey = useStore((s) => s.loadLyricsByKey);
  const seek = useStore((s) => s.seek);
  const neteaseLiked = useStore((s) => s.neteaseLiked);
  const neteaseToggleLike = useStore((s) => s.neteaseToggleLike);
  const savedOnline = useStore((s) => s.savedOnline);
  const likedOnline = useStore((s) => s.likedOnline);
  const recentOnline = useStore((s) => s.recentOnline);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const playing = useStore((s) => s.playing);
  const lyricsShowTrans = useStore((s) => s.lyricsShowTrans);
  const setLyricsShowTrans = useStore((s) => s.setLyricsShowTrans);
  const lyricsFontScale = useStore((s) => s.lyricsFontScale);
  const setLyricsFontScale = useStore((s) => s.setLyricsFontScale);
  const [matchOpen, setMatchOpen] = useState(false);

  const anchorRef = useRef({ pos: 0, at: performance.now() });
  useEffect(() => {
    const st0 = useStore.getState();
    anchorRef.current = { pos: st0.pos, at: performance.now() };
    let lastPos = st0.pos;
    let lastPlaying = st0.playing;
    let lastOffset = st0.lyricOffsetMs;
    return useStore.subscribe((s) => {
      if (s.pos !== lastPos || s.playing !== lastPlaying || s.lyricOffsetMs !== lastOffset) {
        anchorRef.current = { pos: s.pos, at: performance.now() };
        lastPos = s.pos;
        lastPlaying = s.playing;
        lastOffset = s.lyricOffsetMs;
        if (!s.playing) renderFrameRef.current();
      }
    });
  }, []);

  const scrollRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const lastActiveRef = useRef(-1);
  const renderFrameRef = useRef<() => void>(() => {});

  const lyricsKey =
    current?.kind === "track" && current.id != null
      ? `track-${current.id}`
      : current?.kind === "netease" && current.nid != null
        ? `net-${current.nid}`
        : current?.kind === "qq" && current.qid != null
          ? `qq-${current.qid}`
          : current?.kind === "kugou" && current.kgid != null
            ? `kug-${current.kgid}`
            : current?.kind === "bilibili" && current.qid != null
              ? `bili-${current.qid}`
              : current?.kind === "navidrome" && current.qid != null
                ? `nd-${current.qid}`
                : null;

  useEffect(() => {
    if (lyricsKey) {
      loadLyricsByKey(lyricsKey);
    } else {
      useStore.setState({ lyrics: null, lyricsFor: null, lyricsLoading: false });
    }
  }, [lyricsKey, loadLyricsByKey]);

  const hasTrans = useMemo(
    () => (lyrics?.lines ?? []).some((l) => l.trans != null && l.trans !== ""),
    [lyrics]
  );

  const syncedLines = useMemo(
    () =>
      lyrics?.synced
        ? lyrics.lines
            .filter((l) => l.timeMs != null)
            .sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
        : [],
    [lyrics]
  );

  // 先重置旧行样式，再由下方播放驱动 effect 立即高亮当前行（暂停态也不会被误擦除）
  useEffect(() => {
    lastActiveRef.current = -1;
    for (const r of lineRefs.current) {
      if (!r) continue;
      r.classList.remove("active");
      r.style.color = "";
      r.style.fontSize = "";
      r.style.fontWeight = "";
      r.style.opacity = "";
      r.style.filter = "";
      r.style.transform = "";
      clearLyricFill(r);
    }
  }, [syncedLines]);

  useEffect(() => {
    if (!syncedLines.length) return;
    const tick = () => {
      const a = anchorRef.current;
      const st = useStore.getState();
      const dur = st.dur;
      const speed = st.speed;
      const raw = a.pos + (st.playing ? (performance.now() - a.at) * speed : 0);
      const posNow = dur > 0 ? Math.min(raw, dur) : raw;
      const lyricPos = Math.max(0, posNow + (st.lyricOffsetMs ?? 0));

      let activeIdx = -1;
      let lo = 0;
      let hi = syncedLines.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if ((syncedLines[mid].timeMs ?? 0) <= lyricPos) {
          activeIdx = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      const prevActive = lastActiveRef.current;
      if (activeIdx !== prevActive) {
        // 先读后写：滚动位置在修改 DOM 样式前读取，避免写后即读触发同步回流
        const cur = lineRefs.current[activeIdx];
        const container = scrollRef.current;
        const targetTop =
          cur && container
            ? cur.offsetTop - container.clientHeight / 2 + cur.clientHeight / 2
            : null;

        const prevEl = lineRefs.current[prevActive];
        if (prevEl) {
          prevEl.classList.remove("active");
          prevEl.style.color = "";
          prevEl.style.fontWeight = "";
          prevEl.style.opacity = "";
          prevEl.style.filter = "";
          prevEl.style.transform = "";
          clearLyricFill(prevEl);
        }
        const el = lineRefs.current[activeIdx];
        if (el) {
          el.classList.add("active");
          el.style.color = "var(--lyric-unsung, var(--ink))";
          el.style.fontWeight = "800";
          el.style.opacity = "1";
          el.style.filter = "none";
          // 用 GPU 合成 transform: scale 替代修改 fontSize，避免 0.5s 过渡期 30 帧连续回流与逐字布局缓存失效
          el.style.transform = "scale(1.16)";
        }
        // 只更新当前行与旧当前行附近窗口（±9 行），避免百行歌词每次换行全量写 DOM
        const total = syncedLines.length;
        const winStart = Math.max(0, Math.min(activeIdx, prevActive >= 0 ? prevActive : activeIdx) - 9);
        const winEnd = Math.min(total - 1, Math.max(activeIdx, prevActive >= 0 ? prevActive : activeIdx) + 9);
        for (let i = winStart; i <= winEnd; i++) {
          const r = lineRefs.current[i];
          if (!r || i === activeIdx) continue;
          const dist = Math.abs(i - activeIdx);
          if (dist > 8) {
            r.style.opacity = "0.5";
            r.style.transform = "scale(0.94)";
            r.style.color = "";
          } else {
            r.style.opacity = String(Math.max(0.5, 0.78 - dist * 0.06));
            r.style.transform = `scale(${Math.max(0.94, 1 - dist * 0.015)})`;
            r.style.color =
              i === activeIdx + 1 ? "var(--lyric-next, var(--ink-2))" : "";
          }
        }
        if (container && targetTop != null) {
          container.scrollTo({ top: targetTop, behavior: "smooth" });
        }
        lastActiveRef.current = activeIdx;
      }

      const el = lineRefs.current[activeIdx];
      if (el) {
        const line = syncedLines[activeIdx];
        const start = line.timeMs ?? 0;
        const end =
          activeIdx + 1 < syncedLines.length
            ? (syncedLines[activeIdx + 1].timeMs ?? start + 5000)
            : start + 5000;
        const fill = lyricLineProgress(line, lyricPos, end);
        applyLyricFill(el, fill);
      }
    };
    renderFrameRef.current = tick;
    tick();
    if (!playing) return;
    let raf = 0;
    let lastTick = 0;
    const loop = (now: number) => {
      raf = 0;
      if (document.hidden) return;
      // 封顶 ~60fps：60Hz 屏不丢帧，120/144/240Hz 高刷屏避免 2~4 倍无效逐帧写样式
      if (now - lastTick >= 14) {
        lastTick = now;
        tick();
      }
      raf = requestAnimationFrame(loop);
    };
    const onVis = () => {
      if (!document.hidden && !raf) {
        lastTick = performance.now();
        tick();
        raf = requestAnimationFrame(loop);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    if (!document.hidden) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [syncedLines, playing]);

  const rawCover = current?.cover ?? "";
  const isRemote = isRemoteCover(rawCover);
  const [remoteLocal, setRemoteLocal] = useState<string | null>(() =>
    isRemote && rawCover ? getCachedRemoteCover(rawCover) : null
  );
  useEffect(() => {
    if (!isRemote || !rawCover) {
      setRemoteLocal(null);
      return;
    }
    const cached = getCachedRemoteCover(rawCover);
    if (cached) {
      setRemoteLocal(cached);
      return;
    }
    setRemoteLocal(null);
    let alive = true;
    fetchRemoteCover(rawCover, api.fetchCover).then((path) => {
      if (alive && path) setRemoteLocal(path);
    });
    return () => {
      alive = false;
    };
  }, [rawCover, isRemote]);

  const coverUrl = rawCover
    ? isRemote
      ? remoteLocal
        ? coverSrc(remoteLocal)
        : ""
      : coverSrc(rawCover)
    : "";
  const theme = useStore((s) => s.theme);
  const skin = useStore((s) => s.skin);
  const skinUrl = skinUri(skin);

  // 取色直接走 Rust 后端（支持本地封面路径与远程 HTTP(S) 链接），彻底避开 Windows WebView2
  // 下 http://asset.localhost 导致 canvas 跨域污染、调色板始终为空的问题
  const paletteSource = rawCover
    ? isRemote
      ? remoteLocal || rawCover
      : rawCover
    : "";

  const [palette, setPalette] = useState<string[]>([]);
  const adaptive = palette.length >= 1 ? lyricAdaptiveColors(palette, theme) : null;
  const lyricVars = (adaptive?.vars ?? {}) as React.CSSProperties;
  const meshColors = adaptive?.mesh ?? [];
  const hasDynamicBg = meshColors.length >= 2 && !!adaptive?.baseBg;

  useEffect(() => {
    if (!paletteSource) {
      setPalette([]);
      return;
    }
    let alive = true;
    const getPalette = async () => {
      try {
        let colors = await extractCoverPaletteCached(paletteSource, api.extractCoverPalette);
        if (colors.length < 1 && coverUrl) {
          colors = await extractPalette(coverUrl, 4);
        }
        if (alive && colors.length > 0) setPalette(colors);
      } catch {
        // 保留上一帧调色板或回退默认底，避免切歌闪烁
      }
    };
    getPalette();
    return () => {
      alive = false;
    };
  }, [paletteSource, coverUrl]);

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
            <div
              className="absolute inset-0"
              style={{
                background: "var(--np-skin-veil)",
              }}
            />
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
            {/* 用预柔化多层径向渐变 + 纯合成器 transform 替代 3 层全屏 blur(85~115px)，
                消除核显上 60fps 歌词渲染与全屏高斯模糊叠加的填充率瓶颈 */}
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
              title={fullscreen ? tr("退出全屏", "Exit Fullscreen") : tr("全屏播放（无边框）", "Fullscreen (Borderless)")}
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
              title={fullscreen ? tr("退出全屏", "Exit Fullscreen") : tr("全屏播放（无边框）", "Fullscreen (Borderless)")}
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
              {current.kind === "track" && current.id != null && (
                <button
                  className="btn-ghost w-8 h-8 !rounded-full glass"
                  onClick={() => toggleLike(current.id!)}
                >
                  <Heart
                    size={16}
                    className={
                      current.liked ? "fill-[#e0533f] text-[#e0533f]" : ""
                    }
                  />
                </button>
              )}
              {current.kind === "netease" && current.nid != null && (
                <button
                  className="btn-ghost w-8 h-8 !rounded-full glass"
                  onClick={() => {
                    const nid = current.nid!;
                    if (!savedOnline[`netease-${nid}`] && neteaseLiked[nid]) {
                      neteaseToggleLike(nid);
                    } else {
                      toggleLikeOnline({
                        kind: "netease",
                        id: nid,
                        name: current.title,
                        artist: current.artist,
                        album: current.album,
                        cover: current.cover,
                        durationMs: current.durationMs,
                        mediaMid: "",
                        vip: false,
                      });
                    }
                  }}
                >
                  <Heart
                    size={16}
                    className={
                      savedOnline[`netease-${current.nid}`] || neteaseLiked[current.nid]
                        ? "fill-[#e0533f] text-[#e0533f]"
                        : ""
                    }
                  />
                </button>
              )}
              {current.kind === "qq" && current.qid != null && (
                <button
                  className="btn-ghost w-8 h-8 !rounded-full glass"
                  onClick={() => {
                    const entry = [ ...likedOnline, ...recentOnline ].find(
                      (e) => e.kind === "qq" && e.onlineId === current.qid
                    );
                    toggleLikeOnline({
                      kind: "qq",
                      id: current.qid!,
                      name: current.title,
                      artist: current.artist,
                      album: current.album,
                      cover: current.cover,
                      durationMs: current.durationMs,
                      mediaMid: entry?.mediaMid ?? "",
                      vip: entry?.vip ?? false,
                    });
                  }}
                  title={
                    savedOnline[`qq-${current.qid}`]
                      ? tr("取消喜欢", "Unlike")
                      : tr("收藏到“我喜欢”", "Add to Liked Songs")
                  }
                >
                  <Heart
                    size={16}
                    className={
                      savedOnline[`qq-${current.qid}`]
                        ? "fill-[#e0533f] text-[#e0533f]"
                        : ""
                    }
                  />
                </button>
              )}
              {current.kind === "bilibili" && current.qid != null && (
                <button
                  className="btn-ghost w-8 h-8 !rounded-full glass"
                  onClick={() => {
                    toggleLikeOnline({
                      kind: "bilibili",
                      id: current.qid!,
                      name: current.title,
                      artist: current.artist,
                      album: current.album,
                      cover: current.cover,
                      durationMs: current.durationMs,
                    });
                  }}
                  title={
                    savedOnline[`bilibili-${current.qid}`]
                      ? tr("取消喜欢", "Unlike")
                      : tr("收藏到“我喜欢”", "Add to Liked Songs")
                  }
                >
                  <Heart
                    size={16}
                    className={
                      savedOnline[`bilibili-${current.qid}`]
                        ? "fill-[#e0533f] text-[#e0533f]"
                        : ""
                    }
                  />
                </button>
              )}
              {current.kind === "navidrome" && current.qid != null && (
                <button
                  className="btn-ghost w-8 h-8 !rounded-full glass"
                  onClick={() => {
                    toggleLikeOnline({
                      kind: "navidrome",
                      id: current.qid!,
                      name: current.title,
                      artist: current.artist,
                      album: current.album,
                      cover: current.cover,
                      durationMs: current.durationMs,
                    });
                  }}
                  title={
                    savedOnline[`navidrome-${current.qid}`]
                      ? tr("取消喜欢", "Unlike")
                      : tr("收藏到“我喜欢”", "Add to Liked Songs")
                  }
                >
                  <Heart
                    size={16}
                    className={
                      savedOnline[`navidrome-${current.qid}`]
                        ? "fill-[#e0533f] text-[#e0533f]"
                        : ""
                    }
                  />
                </button>
              )}
              {current.kind === "kugou" && current.kgid != null && (
                <button
                  className="btn-ghost w-8 h-8 !rounded-full glass"
                  onClick={() => {
                    const entry = [...likedOnline, ...recentOnline].find(
                      (e) => e.kind === "kugou" && e.onlineId === current.kgid
                    );
                    toggleLikeOnline({
                      kind: "kugou",
                      id: current.kgid!,
                      name: current.title,
                      artist: current.artist,
                      album: current.album,
                      cover: current.cover,
                      durationMs: current.durationMs,
                      mediaMid: "",
                      vip: entry?.vip ?? false,
                    });
                  }}
                  title={
                    savedOnline[`kugou-${current.kgid}`]
                      ? tr("取消喜欢", "Unlike")
                      : tr("收藏到“我喜欢”", "Add to Liked Songs")
                  }
                >
                  <Heart
                    size={16}
                    className={
                      savedOnline[`kugou-${current.kgid}`]
                        ? "fill-[#e0533f] text-[#e0533f]"
                        : ""
                    }
                  />
                </button>
              )}
              {current.album && (
                <span className="text-[12px] text-[var(--ink-3)] truncate max-w-[200px]">
                  {current.album}
                </span>
              )}
            </div>
            {/* 歌词来源 + 字体调缩放 / 译文开关 */}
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
