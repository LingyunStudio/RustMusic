//! 极简独立小窗模式（Mini Player）
//! 窗口缩成桌面独立悬浮小窗（~360x118），带实时同步歌词、整窗拖拽、全置顶、还原、最小化与完整播控。
import {
  Heart,
  ListMusic,
  Volume2,
  VolumeX,
  Maximize2,
  Minus,
  Pause,
  Pin,
  PinOff,
  Play,
  SkipBack,
  SkipForward,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatQualityLabel, useI18n } from "../i18n";
import { useStore } from "../store";
import { api } from "../api";
import { waitForWindowTransition } from "../store/ui";
import { useCurrentTrackLike } from "../hooks/useCurrentTrackLike";
import CoverImg from "./CoverImg";
import {
  clamp,
  computeMiniLayout,
  loadMiniLyricScale,
  saveMiniLyricScale,
} from "./miniPlayer/layoutMetrics";
import { MiniLyricBar } from "./miniPlayer/MiniLyricBar";
import { MiniProgressBar } from "./miniPlayer/MiniProgressBar";
import { SheepLogo } from "./sheep/SheepArt";

export default function MiniPlayer() {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const theme = useStore((s) => s.theme);
  const isSheep = uiTheme === "sheep";
  const current = useStore((s) => s.current);
  const playing = useStore((s) => s.playing);
  const togglePlay = useStore((s) => s.togglePlay);
  const next = useStore((s) => s.next);
  const prev = useStore((s) => s.prev);
  const volume = useStore((s) => s.volume);
  const setVolume = useStore((s) => s.setVolume);
  const setMiniPlayer = useStore((s) => s.setMiniPlayer);

  const [miniLyricScale, setMiniLyricScale] = useState<number>(loadMiniLyricScale);

  const handleAdjustLyricScale = useCallback((delta: number) => {
    setMiniLyricScale((prevScale) => {
      const nextScale = Number(clamp(prevScale + delta, 0.8, 1.35).toFixed(2));
      saveMiniLyricScale(nextScale);
      return nextScale;
    });
  }, []);

  const handleResetLyricScale = useCallback(() => {
    setMiniLyricScale(1);
    saveMiniLyricScale(1);
  }, []);

  // 实时监测小窗尺寸，驱动文字、封面、按钮与歌词舞台连续自适应缩放
  const rootRef = useRef<HTMLDivElement>(null);
  const [winSize, setWinSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== "undefined" ? window.innerWidth || 360 : 360,
    height: typeof window !== "undefined" ? window.innerHeight || 118 : 118,
  }));

  useEffect(() => {
    const el = rootRef.current;
    const syncSize = () => {
      const rect = el?.getBoundingClientRect();
      const width = Math.round(rect?.width || window.innerWidth || 360);
      const height = Math.round(rect?.height || window.innerHeight || 118);
      if (width <= 0 || height <= 0) return;
      setWinSize((prevSize) =>
        prevSize.width === width && prevSize.height === height
          ? prevSize
          : { width, height }
      );
    };

    syncSize();
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(syncSize) : null;
    if (ro && el) ro.observe(el);
    window.addEventListener("resize", syncSize);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", syncSize);
    };
  }, []);

  const layout = useMemo(
    () => computeMiniLayout(winSize.width, winSize.height, miniLyricScale),
    [winSize.width, winSize.height, miniLyricScale]
  );

  // 置顶状态
  const pinGeneration = useRef(0);
  const [pinned, setPinned] = useState(true);

  useEffect(() => {
    let disposed = false;
    const generation = pinGeneration.current;
    import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        await waitForWindowTransition();
        const win = getCurrentWindow();
        const top = await win.isAlwaysOnTop().catch(() => true);
        if (!disposed && generation === pinGeneration.current) setPinned(top);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);

  const handleTogglePin = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const generation = ++pinGeneration.current;
    const nextPin = !pinned;
    setPinned(nextPin);
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await waitForWindowTransition();
      if (generation === pinGeneration.current && useStore.getState().miniPlayer) await getCurrentWindow().setAlwaysOnTop(nextPin);
    } catch {
      if (generation === pinGeneration.current) setPinned(!nextPin);
    }
  };

  const handleRestore = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (e?.type === "dblclick" && (e.target as Element).closest("button, input, a, [role=slider]")) return;
    setMiniPlayer(false);
  };

  const handleMinimize = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().minimize();
    } catch {}
  };

  const handleClose = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {}
  };


  // 收藏/喜欢状态（复用跨源统一 Hook）
  const { canLike, isLiked, handleToggleLike: toggleCurrentLike } = useCurrentTrackLike();
  const handleToggleLike = (e: React.MouseEvent) => {
    e.stopPropagation();
    toggleCurrentLike();
  };

  return (
    <div
      ref={rootRef}
      data-tauri-drag-region
      onDoubleClick={handleRestore}
      title={tr("双击还原主窗口 · 拖拽移动", "Double-click to restore · Drag to move")}
      className="mini-player w-full h-full relative select-none flex flex-col overflow-hidden cursor-move"
    >
      {isSheep && (
        <>
          <svg
            className="pointer-events-none absolute top-1.5 left-1.5 w-3.5 h-3.5 text-[var(--sheep-gold)] opacity-55 z-10"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
          >
            <path d="M1 11 V3.2 C1 2 2 1 3.2 1 H11" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
          </svg>
          <svg
            className="pointer-events-none absolute top-1.5 right-1.5 w-3.5 h-3.5 text-[var(--sheep-gold)] opacity-55 -scale-x-100 z-10"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
          >
            <path d="M1 11 V3.2 C1 2 2 1 3.2 1 H11" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
          </svg>
        </>
      )}
      {/* 上半部：封面 + 歌曲信息 + 播控/窗口按钮 */}
      <div
        className={`flex items-center pointer-events-none ${
          layout.lyric.multiLine ? "shrink-0" : "flex-1 min-h-0"
        }`}
        style={{
          gap: layout.headerGap,
          paddingLeft: layout.padX,
          paddingRight: layout.padX,
          paddingTop: layout.padTop,
          paddingBottom: layout.padBottom,
        }}
      >
        {/* 左侧封面 */}
        <div
          className="mini-cover relative shrink-0 overflow-hidden group cursor-pointer shadow-md pointer-events-auto"
          style={{
            width: layout.coverSize,
            height: layout.coverSize,
            borderRadius: layout.coverRadius,
          }}
          onClick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          onDoubleClick={handleRestore}
          title={
            playing
              ? tr("点击暂停 (双击还原主窗口)", "Click to pause (double-click to restore)")
              : tr("点击播放 (双击还原主窗口)", "Click to play (double-click to restore)")
          }
        >
          {isSheep && !current?.cover ? (
            <div className="w-full h-full flex items-center justify-center bg-[var(--shade)]">
              <SheepLogo size={Math.max(32, layout.coverSize - 6)} playing={playing} theme={theme} />
            </div>
          ) : (
            <CoverImg
              src={current?.cover}
              small
              seed={current?.title ?? ""}
              className="w-full h-full object-cover"
              iconSize={layout.coverPlaceholderIcon}
            />
          )}
          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            {playing ? (
              <Pause size={layout.coverIconSize} className="text-white fill-current" />
            ) : (
              <Play size={layout.coverIconSize} className="text-white fill-current ml-0.5" />
            )}
          </div>
        </div>

        {/* 中间曲目信息 */}
        <div
          className="flex-1 min-w-0 pr-1 flex flex-col justify-center pointer-events-auto cursor-default"
          onDoubleClick={handleRestore}
        >
          <div
            className="font-semibold text-[var(--ink)] truncate leading-tight select-text"
            style={{ fontSize: `${layout.titleFont}px` }}
            title={current?.title ?? "RustMusic"}
          >
            {current?.title ??
              (isSheep ? tr("静候佳音 · 丁未祥羊", "Awaiting Melody") : tr("暂无播放曲目", "No Track Playing"))}
          </div>

          <div
            className="flex items-center min-w-0"
            style={{ gap: layout.metaGap, marginTop: Math.max(3, Math.round(4 * layout.scale)) }}
          >
            <span
              className="text-[var(--ink-2)] truncate min-w-0 leading-snug select-text"
              style={{ fontSize: `${layout.artistFont}px` }}
              title={current?.artist ?? ""}
            >
              {current?.artist || tr("双击还原完整窗口", "Double-click to restore")}
            </span>
            {current?.quality && (
              <span
                className="mini-quality shrink-0 font-bold text-[var(--accent-strong)] rounded leading-none"
                style={{
                  fontSize: `${layout.qualityFont}px`,
                  paddingLeft: layout.qualityPadX,
                  paddingRight: layout.qualityPadX,
                  paddingTop: layout.qualityPadY,
                  paddingBottom: layout.qualityPadY,
                }}
              >
                {formatQualityLabel(current.quality)}
              </span>
            )}
          </div>
        </div>

        {/* 右侧：顶层窗口动作 + 底层播控 */}
        <div
          className="shrink-0 flex flex-col justify-between items-end pointer-events-auto"
          style={{ height: layout.rightStackHeight }}
        >
          {/* 顶排窗口控制按钮 */}
          <div className="flex items-center -mt-0.5" style={{ gap: layout.winGap }}
            onDoubleClick={(e) => e.stopPropagation()}>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="grid place-items-center rounded text-[var(--ink-2)] hover:bg-[var(--shade)] hover:text-[var(--accent)]"
              onClick={() => void api.dlyricsMediaControl("compact_volume")}
              onWheel={(e) => setVolume(volume - Math.sign(e.deltaY) * 0.05)}
              title={tr("音量", "Volume") + " " + Math.round(volume * 100) + "%"}
            >
              {volume === 0 ? <VolumeX size={layout.winIconSize + 1} /> : <Volume2 size={layout.winIconSize + 1} />}
            </button>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="grid place-items-center rounded text-[var(--ink-2)] hover:bg-[var(--shade)] hover:text-[var(--accent)]"
              onClick={() => void api.dlyricsMediaControl("compact_queue")}
              title={tr("播放队列", "Play queue")}
            >
              <ListMusic size={layout.winIconSize + 1} />
            </button>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] transition-colors"
              onClick={handleTogglePin}
              title={pinned ? tr("取消置顶", "Unpin") : tr("固定在最前", "Pin on Top")}
            >
              {pinned ? (
                <Pin size={layout.winIconSize} className="text-[var(--accent)] fill-current" />
              ) : (
                <PinOff size={layout.winIconSize} className="text-[var(--ink-3)]" />
              )}
            </button>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] text-[var(--ink-2)] hover:text-[var(--accent)] transition-colors"
              onClick={handleRestore}
              title={tr("还原完整主窗口", "Restore Main Window")}
            >
              <Maximize2 size={layout.winIconSize} />
            </button>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors"
              onClick={handleMinimize}
              title={tr("最小化", "Minimize")}
            >
              <Minus size={layout.winIconSize} />
            </button>
            <button
              style={{ width: layout.winBtnSize, height: layout.winBtnSize }}
              className="flex items-center justify-center rounded hover:bg-red-500 hover:text-white text-[var(--ink-3)] transition-colors"
              onClick={handleClose}
              title={tr("关闭", "Close")}
            >
              <X size={layout.winCloseIconSize} />
            </button>
          </div>

          {/* 底排播控按钮 */}
          <div className="flex items-center" style={{ gap: layout.ctrlGap }}>
            {canLike && <button
              style={{ width: layout.ctrlBtnSize, height: layout.ctrlBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] transition-colors"
              onClick={handleToggleLike}
              title={isLiked ? tr("取消喜欢", "Unlike") : tr("喜欢", "Like")}
            >
              <Heart
                size={layout.ctrlIconSize}
                className={
                  isLiked
                    ? "fill-[#e0533f] text-[#e0533f]"
                    : "text-[var(--ink-3)] hover:text-[var(--ink)]"
                }
              />
            </button>}
            <button
              style={{ width: layout.ctrlBtnSize, height: layout.ctrlBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] text-[var(--ink-2)] hover:text-[var(--ink)] transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                prev();
              }}
              title={tr("上一首", "Previous")}
            >
              <SkipBack size={layout.ctrlIconSize} className="fill-current" />
            </button>
            <button
              style={{ width: layout.playBtnSize, height: layout.playBtnSize }}
              className="mini-play rounded-full flex items-center justify-center shrink-0 cursor-pointer shadow-sm"
              onClick={(e) => {
                e.stopPropagation();
                togglePlay();
              }}
              title={tr("播放/暂停 (空格)", "Play/Pause (Space)")}
            >
              {playing ? (
                <Pause size={layout.playIconSize} className="fill-current" />
              ) : (
                <Play size={layout.playIconSize} className="fill-current ml-0.5" />
              )}
            </button>
            <button
              style={{ width: layout.ctrlBtnSize, height: layout.ctrlBtnSize }}
              className="flex items-center justify-center rounded hover:bg-[var(--shade)] text-[var(--ink-2)] hover:text-[var(--ink)] transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                next();
              }}
              title={tr("下一首", "Next")}
            >
              <SkipForward size={layout.ctrlIconSize} className="fill-current" />
            </button>
          </div>
        </div>
      </div>

      {/* 中部：实时滚动歌词栏（极矮窗口自动隐藏避免挤压，高窗口自动扩展为多行滚动歌词舞台） */}
      {!layout.isUltraCompact && (
        <MiniLyricBar
          onRestore={handleRestore}
          layout={layout.lyric}
          miniLyricScale={miniLyricScale}
          onAdjustScale={handleAdjustLyricScale}
          onResetScale={handleResetLyricScale}
        />
      )}

      {/* 底部交互式进度条 */}
      <MiniProgressBar
        height={layout.progressHeight}
        hoverHeight={layout.progressHoverHeight}
        thumbSize={layout.thumbSize}
      />
    </div>
  );
}
