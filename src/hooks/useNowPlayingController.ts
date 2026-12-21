//! 全屏播放页共享控制器：封装 `NowPlaying`（标准/液态玻璃）与 `NowPlaying.skeuo`（拟物黑胶）
//! 完全一致的歌词加载、60fps 逐字染色同步、封面缓存与取色、全源收藏切换与来源徽标逻辑，
//! 消除两套主题视图之间 ~350 行的重复实现。

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { api } from "../api";
import { usePlaybackCover } from "./usePlaybackCover";
import { useI18n } from "../i18n";
import { skinUri } from "../skins";
import { useStore } from "../store";
import { useCurrentTrackLike } from "./useCurrentTrackLike";
import {
  applyLyricFill,
  clearLyricFill,
  extractCoverPaletteCached,
  extractPalette,
  findActiveLyricIndex,
  lyricLineProgress,
} from "../utils";

export interface NowPlayingLyricFalloff {
  farOpacity: number;
  farScale: number;
  nearOpacityStep: number;
  nearScaleStep: number;
  fallbackMinPalette: number;
  clearPaletteOnError: boolean;
}

const DEFAULT_FALLOFF: NowPlayingLyricFalloff = {
  farOpacity: 0.5,
  farScale: 0.94,
  nearOpacityStep: 0.06,
  nearScaleStep: 0.015,
  fallbackMinPalette: 1,
  clearPaletteOnError: false,
};

export function useNowPlayingController(opts?: Partial<NowPlayingLyricFalloff>) {
  const cfg: NowPlayingLyricFalloff = { ...DEFAULT_FALLOFF, ...opts };
  const { tr } = useI18n();

  const current = useStore((s) => s.current);
  const setNowPlayingOpen = useStore((s) => s.setNowPlayingOpen);
  const fullscreen = useStore((s) => s.fullscreen);
  const toggleFullscreen = useStore((s) => s.toggleFullscreen);
  const togglePlay = useStore((s) => s.togglePlay);
  const lyrics = useStore((s) => s.lyrics);
  const lyricsLoading = useStore((s) => s.lyricsLoading);
  const lyricSource = useStore((s) => s.lyrics?.source);
  const loadLyricsByKey = useStore((s) => s.loadLyricsByKey);
  const seek = useStore((s) => s.seek);
  const playing = useStore((s) => s.playing);
  const { canLike, isLiked, handleToggleLike } = useCurrentTrackLike();
  const lyricsShowTrans = useStore((s) => s.lyricsShowTrans);
  const setLyricsShowTrans = useStore((s) => s.setLyricsShowTrans);
  const lyricsFontScale = useStore((s) => s.lyricsFontScale);
  const setLyricsFontScale = useStore((s) => s.setLyricsFontScale);
  const theme = useStore((s) => s.theme);
  const skin = useStore((s) => s.skin);
  const skinUrl = skinUri(skin);
  const [matchOpen, setMatchOpen] = useState(false);

  const anchorRef = useRef({ pos: 0, at: performance.now() });
  const scrollRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const lastActiveRef = useRef(-1);
  const fillTextRef = useRef<HTMLSpanElement | null>(null);
  const renderFrameRef = useRef<() => void>(() => {});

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

  // 先重置旧行样式，再由下方播放驱动 effect 立即高亮当前行
  useEffect(() => {
    lastActiveRef.current = -1;
    lineRefs.current.length = syncedLines.length;
    if (!syncedLines.length) return;
    const fillText = document.createElement("span");
    fillTextRef.current = fillText;
    for (const r of lineRefs.current) {
      if (!r?.hasAttribute("style")) continue;
      r.classList.remove("active");
      r.style.color = "";
      r.style.fontSize = "";
      r.style.fontWeight = "";
      r.style.opacity = "";
      r.style.filter = "";
      r.style.transform = "";
    }
    return () => {
      const owner = fillText.parentElement?.parentElement;
      if (owner) clearLyricFill(owner);
      fillText.remove();
      fillTextRef.current = null;
      renderFrameRef.current = () => {};
    };
  }, [syncedLines]);

  const { farOpacity, farScale, nearOpacityStep, nearScaleStep } = cfg;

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

      const activeIdx = findActiveLyricIndex(syncedLines, lyricPos);

      const prevActive = lastActiveRef.current;
      if (activeIdx !== prevActive) {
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
        const fillText = fillTextRef.current;
        if (fillText) {
          fillText.remove();
          if (el) {
            fillText.textContent = syncedLines[activeIdx].text || "···";
            el.querySelector(".lyric-fill-ov")?.appendChild(fillText);
          }
        }
        if (el) {
          el.classList.add("active");
          el.style.color = "var(--lyric-unsung, var(--ink))";
          el.style.fontWeight = "800";
          el.style.opacity = "1";
          el.style.filter = "none";
          el.style.transform = "scale(1.16)";
        }
        const total = syncedLines.length;
        // 进度条大跨度跳转时只处理新旧两组邻行，不给中间几百行同时触发过渡。
        const first = Math.max(0, activeIdx - 9);
        const last = Math.min(total - 1, activeIdx + 9);
        const oldEnd = prevActive < 0 ? -1 : Math.min(total - 1, prevActive + 8);
        for (let i = Math.max(0, prevActive - 8); i <= oldEnd; i++) {
          if (i >= first && i <= last) continue;
          const r = lineRefs.current[i];
          if (!r) continue;
          r.style.opacity = String(farOpacity);
          r.style.transform = `scale(${farScale})`;
          r.style.color = "";
        }
        for (let i = first; i <= last; i++) {
          const r = lineRefs.current[i];
          if (!r || i === activeIdx) continue;
          const dist = Math.abs(i - activeIdx);
          if (dist > 8) {
            r.style.opacity = String(farOpacity);
            r.style.transform = `scale(${farScale})`;
            r.style.color = "";
          } else {
            r.style.opacity = String(Math.max(farOpacity, 0.78 - dist * nearOpacityStep));
            r.style.transform = `scale(${Math.max(farScale, 1 - dist * nearScaleStep)})`;
            r.style.color = i === activeIdx + 1 ? "var(--lyric-next, var(--ink-2))" : "";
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
  }, [syncedLines, playing, farOpacity, farScale, nearOpacityStep, nearScaleStep]);

  const { cover, coverUrl, paletteSource } = usePlaybackCover();

  const [palette, setPalette] = useState<string[]>([]);
  const { fallbackMinPalette, clearPaletteOnError } = cfg;

  useEffect(() => {
    if (!paletteSource) {
      if (!cover) setPalette([]);
      return;
    }
    let alive = true;
    const getPalette = async () => {
      try {
        let colors = await extractCoverPaletteCached(paletteSource, api.extractCoverPalette);
        if (alive && colors.length < fallbackMinPalette && coverUrl) {
          colors = await extractPalette(coverUrl, 4);
        }
        if (alive && (clearPaletteOnError || colors.length > 0)) {
          setPalette(colors);
        }
      } catch {
        if (alive && clearPaletteOnError) setPalette([]);
      }
    };
    getPalette();
    return () => {
      alive = false;
    };
  }, [cover, paletteSource, coverUrl, fallbackMinPalette, clearPaletteOnError]);

  const platformBadge = !current
    ? ""
    : current.kind === "netease"
      ? tr("网易云音乐", "NetEase Cloud Music")
      : current.kind === "qq"
        ? tr("QQ音乐", "QQ Music")
        : current.kind === "kugou"
          ? tr("酷狗音乐", "KuGou Music")
          : current.kind === "bilibili"
            ? tr("B站音频", "Bilibili Audio")
            : current.kind === "navidrome"
              ? "Navidrome"
              : tr("本地音源", "Local Audio");

  const handleTopBarDoubleClick = (e: MouseEvent) => {
    if (!fullscreen) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, [role='button']")) return;
    toggleFullscreen(false);
  };

  return {
    tr,
    current,
    setNowPlayingOpen,
    fullscreen,
    toggleFullscreen,
    handleTopBarDoubleClick,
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
    coverUrl,
    palette,
    canLike,
    isLiked,
    handleToggleLike,
    platformBadge,
  };
}
