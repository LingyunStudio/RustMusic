import {
  PictureInPicture2,
  ChevronUp,
  Heart,
  ListMusic,
  Pause,
  Play,
  FastForward,
  Repeat,
  Repeat1,
  Rewind,
  Shuffle,
  SkipBack,
  SkipForward,
  Timer,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { formatQualityLabel, useI18n } from "../i18n";
import { useCurrentTrackLike } from "../hooks/useCurrentTrackLike";
import CoverImg from "./CoverImg";
import { DownloadStrip } from "./playerBar/DownloadStrip";
import { Playhead } from "./playerBar/Playhead";
import { SleepPopover } from "./playerBar/SleepPopover";
import { TrackTitleLyric } from "./playerBar/TrackTitleLyric";
import { VolumePopover } from "./playerBar/VolumePopover";
import { SheepPlayerFiligree } from "./sheep/SheepArt";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

export default function PlayerBar({ centered = false }: { centered?: boolean }) {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isSkeuo = uiTheme === "skeuo";
  const isLiquid = uiTheme === "liquid";
  const isSheep = uiTheme === "sheep";

  const current = useStore((s) => s.current);
  const playing = useStore((s) => s.playing);
  const volume = useStore((s) => s.volume);
  const sleepAt = useStore((s) => s.sleepAt);
  const setSleepTimer = useStore((s) => s.setSleepTimer);
  const sleepStopAfterTrack = useStore((s) => s.sleepStopAfterTrack);
  const sleepStopAfterQueue = useStore((s) => s.sleepStopAfterQueue);
  const setSleepMode = useStore((s) => s.setSleepMode);
  const speed = useStore((s) => s.speed);
  const repeat = useStore((s) => s.repeat);
  const shuffle = useStore((s) => s.shuffle);
  const queueLen = useStore((s) => s.queue.length);
  const queueOpen = useStore((s) => s.queueOpen);
  const nowPlayingOpen = useStore((s) => s.nowPlayingOpen);
  const desktopLyricsOn = useStore((s) => s.desktopLyricsOn);
  const desktopLyricsLock = useStore((s) => s.desktopLyricsLock);
  const { canLike, isLiked, handleToggleLike } = useCurrentTrackLike();
  const togglePlay = useStore((s) => s.togglePlay);
  const next = useStore((s) => s.next);
  const prev = useStore((s) => s.prev);
  const seekForward = useStore((s) => s.seekForward);
  const seekBackward = useStore((s) => s.seekBackward);
  const setVolume = useStore((s) => s.setVolume);
  const setSpeed = useStore((s) => s.setSpeed);
  const setRepeat = useStore((s) => s.setRepeat);
  const toggleShuffle = useStore((s) => s.toggleShuffle);
  const setNowPlayingOpen = useStore((s) => s.setNowPlayingOpen);
  const setQueueOpen = useStore((s) => s.setQueueOpen);
  const sidebarCollapsed = useStore((s) => s.sidebarCollapsed);
  const miniPlayer = useStore((s) => s.miniPlayer);
  const setMiniPlayer = useStore((s) => s.setMiniPlayer);

  const VolIcon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  const [volOpen, setVolOpen] = useState(false);
  const volWrapRef = useRef<HTMLDivElement>(null);
  const volLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const volDraggingRef = useRef(false);
  const lastVolRef = useRef(0.8);
  const [sleepOpen, setSleepOpen] = useState(false);
  const sleepWrapRef = useRef<HTMLDivElement>(null);
  const sleepLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (volLeaveTimerRef.current) clearTimeout(volLeaveTimerRef.current);
      if (sleepLeaveTimerRef.current) clearTimeout(sleepLeaveTimerRef.current);
    };
  }, []);

  const cancelVolLeave = () => {
    if (volLeaveTimerRef.current) {
      clearTimeout(volLeaveTimerRef.current);
      volLeaveTimerRef.current = null;
    }
  };
  const scheduleVolLeave = () => {
    cancelVolLeave();
    if (!volOpen || volDraggingRef.current) return;
    volLeaveTimerRef.current = setTimeout(() => {
      volLeaveTimerRef.current = null;
      if (!volDraggingRef.current) setVolOpen(false);
    }, 420);
  };

  const cancelSleepLeave = () => {
    if (sleepLeaveTimerRef.current) {
      clearTimeout(sleepLeaveTimerRef.current);
      sleepLeaveTimerRef.current = null;
    }
  };
  const scheduleSleepLeave = () => {
    cancelSleepLeave();
    if (!sleepOpen) return;
    sleepLeaveTimerRef.current = setTimeout(() => {
      sleepLeaveTimerRef.current = null;
      // 正在输入自定义分钟数时不自动收起
      const active = document.activeElement;
      if (active && sleepWrapRef.current?.contains(active) && active.tagName === "INPUT") {
        return;
      }
      setSleepOpen(false);
    }, 520);
  };

  return (
    <div
      className={`anim-bar absolute bottom-0 right-0 z-50 transition-[left] duration-200 ${
        isLiquid
          ? `pl-5 pr-4 pb-3 pt-1 ${
              centered ? "left-0" : sidebarCollapsed ? "left-[82px]" : "left-[250px]"
            }`
          : `px-6 pb-4 pt-1 ${
              centered ? "left-0" : sidebarCollapsed ? "left-[68px]" : "left-[236px]"
            }`
      }`}
    >
      <DownloadStrip />

      <div
        className={
          isSkeuo
            ? `skeuo-player-bar h-[72px] rounded-[16px] flex items-center px-3.5 gap-3 transition-opacity duration-300 ${
                nowPlayingOpen ? "opacity-85 hover:opacity-100" : ""
              }`
            : isLiquid
              ? `h-[68px] rounded-[26px] flex items-center pl-5 pr-5 gap-5 transition-all duration-300 liquid-dock relative z-10 ${
                  nowPlayingOpen ? "opacity-92 hover:opacity-100" : ""
                }`
              : isSheep
                ? `sheep-player-bar h-[68px] rounded-[20px] flex items-center pl-5 pr-5 gap-5 transition-all duration-300 relative z-10 ${
                    nowPlayingOpen ? "opacity-90 hover:opacity-100" : ""
                  }`
                : `std-player-bar h-[64px] rounded-[18px] flex items-center pl-5 pr-6 gap-5 transition-opacity duration-300 ${
                    nowPlayingOpen ? "opacity-80 hover:opacity-100" : ""
                  }`
        }
        style={
          isLiquid || isSheep
            ? undefined
            : isSkeuo
              ? {
                  background: "var(--bar-glass)",
                  border: "1px solid var(--bar-line)",
                  boxShadow: "var(--bar-shadow)",
                }
              : {
                  background: "var(--bar-glass)",
                  boxShadow: "var(--bar-shadow)",
                }
        }
      >
        {isSheep && <SheepPlayerFiligree />}
        {/* 曲目信息 */}
        {isSkeuo ? (
          <div className="skeuo-display rounded-[11px] p-1.5 pr-2.5 flex items-center gap-2.5 w-[clamp(160px,22vw,252px)] min-w-[148px] shrink">
            {current ? (
              <>
                <button
                  className="group relative shrink-0 rounded-[8px] overflow-hidden border border-[var(--sk-cover-border)] shadow-[var(--sk-cover-shadow)]"
                  onClick={() => setNowPlayingOpen(!nowPlayingOpen)}
                  title={
                    nowPlayingOpen
                      ? tr("收起播放页", "Collapse Now Playing")
                      : tr("展开播放页", "Expand Now Playing")
                  }
                >
                  <CoverImg
                    src={current.cover}
                    seed={current.title}
                    small
                    className="w-[42px] h-[42px] rounded-[6px]"
                    iconSize={20}
                  />
                  <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <ChevronUp
                      size={18}
                      className={`text-[var(--ink)] transition-transform ${nowPlayingOpen ? "rotate-180" : ""}`}
                    />
                  </div>
                </button>
                <div className="min-w-0 flex-1">
                  <TrackTitleLyric />
                  <div className="text-[11.5px] text-[var(--ink-2)] truncate mt-0.5 flex items-center gap-1.5">
                    <span className="truncate">{current.artist}</span>
                    {current.quality && (
                      <span
                        className="shrink-0 text-[9px] font-bold px-1.5 py-px rounded-full bg-[var(--sk-groove-bg)] border border-[var(--sk-groove-border)] text-[var(--accent-strong)]"
                        title={tr("当前播放音质", "Current audio quality")}
                      >
                        {formatQualityLabel(current.quality)}
                      </span>
                    )}
                  </div>
                </div>
                {canLike && (
                  <button
                    className="btn-ghost !w-7 !h-7 shrink-0"
                    onClick={handleToggleLike}
                    title={isLiked ? tr("取消喜欢", "Unlike") : tr("收藏到“我喜欢”", "Add to Liked")}
                  >
                    <Heart
                      size={15}
                      className={isLiked ? "fill-[#e0533f] text-[#e0533f]" : "text-[var(--ink-3)]"}
                    />
                  </button>
                )}
              </>
            ) : (
              <div className="skeuo-display-screen rounded-[8px] p-2 flex items-center gap-2.5 w-full">
                <div className="w-[32px] h-[32px] rounded-[6px] bg-[var(--sk-groove-bg)] border border-[var(--sk-groove-border)] flex items-center justify-center text-[var(--ink-3)] shadow-[var(--sk-groove-shadow)]">
                  <Play size={14} className="fill-current ml-0.5 opacity-40" />
                </div>
                <div className="text-[12px] font-bold tracking-wider text-[var(--ink-3)] uppercase">NO DISC</div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-3.5 w-[clamp(160px,23vw,260px)] min-w-[150px] shrink">
            {current ? (
              <>
                <button
                  className="group relative shrink-0"
                  onClick={() => setNowPlayingOpen(!nowPlayingOpen)}
                  title={
                    nowPlayingOpen
                      ? tr("收起播放页", "Collapse Now Playing")
                      : tr("展开播放页", "Expand Now Playing")
                  }
                >
                  <CoverImg
                    src={current.cover}
                    seed={current.title}
                    small
                    className={
                      isLiquid
                        ? "w-[46px] h-[46px] rounded-xl shadow-[var(--cover-shadow-sm)] transition-transform group-hover:scale-105"
                        : "w-[44px] h-[44px] rounded-[10px] shadow-[var(--cover-shadow-sm)]"
                    }
                    iconSize={20}
                  />
                  <div
                    className={`absolute inset-0 ${
                      isLiquid ? "rounded-[13px] bg-black/40" : "rounded-xl bg-black/45"
                    } opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center`}
                  >
                    <ChevronUp
                      size={18}
                      className={`text-[var(--ink)] transition-transform ${nowPlayingOpen ? "rotate-180" : ""}`}
                    />
                  </div>
                </button>
                <div className="min-w-0">
                  <TrackTitleLyric />
                  <div className="text-[12px] text-[var(--ink-3)] truncate mt-1 flex items-center gap-2">
                    <span className="truncate">{current.artist}</span>
                    {current.quality && (
                      <span
                        className={
                          isLiquid
                            ? "shrink-0 text-[9.5px] font-semibold px-2 py-0.5 rounded-full text-[var(--accent-strong)] border border-[var(--accent-soft)]"
                            : isSheep
                              ? "sheep-format-badge shrink-0 text-[9.5px] font-semibold px-1.5 py-px rounded-md"
                              : "shrink-0 text-[9.5px] font-semibold px-1.5 py-px rounded text-[var(--accent-strong)]"
                        }
                        style={isSheep ? undefined : { background: "var(--accent-weak)" }}
                        title={tr("当前播放音质", "Current audio quality")}
                      >
                        {formatQualityLabel(current.quality)}
                      </span>
                    )}
                  </div>
                </div>
                {canLike && (
                  <button
                    className="btn-ghost w-8 h-8 shrink-0"
                    onClick={handleToggleLike}
                    title={isLiked ? tr("取消喜欢", "Unlike") : tr("收藏到“我喜欢”", "Add to Liked")}
                  >
                    <Heart
                      size={16}
                      className={isLiked ? "fill-[#e0533f] text-[#e0533f]" : ""}
                    />
                  </button>
                )}
              </>
            ) : (
              <>
                <div
                  className={`w-[44px] h-[44px] ${isLiquid ? "rounded-xl" : "rounded-[10px]"} flex items-center justify-center`}
                  style={{
                    background: "rgba(243,233,216,0.05)",
                    border: "1px solid var(--line)",
                  }}
                >
                  <Play size={18} className="text-[var(--ink-3)]" />
                </div>
                <div className="text-[13px] text-[var(--ink-3)]">{tr("未在播放", "Not Playing")}</div>
              </>
            )}
          </div>
        )}

        {/* 中部控制 */}
        <div className="flex-1 flex flex-col items-center justify-center gap-1 min-w-0">
          <div className={`flex items-center ${isSkeuo ? "gap-1.5 xl:gap-2.5" : "gap-3"}`}>
            <button
              className={`btn-ghost ${isSkeuo ? "w-[30px] h-[30px]" : "w-[30px] h-[30px]"} ${shuffle ? "!text-[var(--accent)]" : ""}`}
              onClick={toggleShuffle}
              title={tr("随机播放", "Shuffle")}
            >
              <Shuffle size={14} />
            </button>
            <button
              className={`btn-ghost ${isSkeuo ? "w-[30px] h-[30px]" : "w-[30px] h-[30px]"}`}
              onClick={prev}
              title={tr("上一首", "Previous")}
            >
              <SkipBack size={15} className="fill-current" />
            </button>
            <button
              className={`btn-ghost ${isSkeuo ? "w-[30px] h-[30px]" : "w-[30px] h-[30px]"} disabled:opacity-40`}
              disabled={!current}
              onClick={() => seekBackward(5000)}
              title={tr("快退 5 秒（←）", "Rewind 5s (←)")}
            >
              <Rewind size={15} className="fill-current" />
            </button>
            {isSkeuo ? (
              <button
                className={`skeuo-play-btn shrink-0 ${playing ? "playing" : ""}`}
                onClick={togglePlay}
                title={tr("播放 / 暂停（空格）", "Play / Pause (Space)")}
              >
                {playing ? (
                  <Pause size={17} className="fill-current" />
                ) : (
                  <Play size={17} className="fill-current ml-0.5" />
                )}
              </button>
            ) : isLiquid ? (
              <button
                className="w-[42px] h-[42px] play-btn shrink-0"
                onClick={togglePlay}
                title={tr("播放 / 暂停（空格）", "Play / Pause (Space)")}
              >
                {playing ? (
                  <Pause size={18} className="fill-current" />
                ) : (
                  <Play size={18} className="fill-current ml-0.5" />
                )}
              </button>
            ) : isSheep ? (
              <div className="relative flex items-center justify-center mx-0.5 shrink-0">
                <svg
                  width="9"
                  height="9"
                  viewBox="0 0 12 12"
                  fill="none"
                  className={`pointer-events-none absolute -left-3.5 text-[var(--sheep-gold)] transition-opacity ${
                    playing ? "sheep-ambient-anim sheep-star-twinkle opacity-80" : "opacity-35"
                  }`}
                  aria-hidden="true"
                >
                  <path d="M6 0.6 L7.3 4.7 L11.4 6 L7.3 7.3 L6 11.4 L4.7 7.3 L0.6 6 L4.7 4.7 Z" fill="currentColor" />
                </svg>
                <button
                  className={`sheep-play-btn shrink-0 ${playing ? "playing" : ""}`}
                  onClick={togglePlay}
                  title={tr("播放 / 暂停（空格）", "Play / Pause (Space)")}
                >
                  {playing ? (
                    <Pause size={17} className="fill-current" />
                  ) : (
                    <Play size={17} className="fill-current ml-0.5" />
                  )}
                </button>
                <svg
                  width="9"
                  height="9"
                  viewBox="0 0 12 12"
                  fill="none"
                  className={`pointer-events-none absolute -right-3.5 text-[var(--sheep-gold)] transition-opacity ${
                    playing ? "sheep-ambient-anim sheep-star-twinkle opacity-80" : "opacity-35"
                  }`}
                  style={{ animationDelay: "-1.9s" }}
                  aria-hidden="true"
                >
                  <path d="M6 0.6 L7.3 4.7 L11.4 6 L7.3 7.3 L6 11.4 L4.7 7.3 L0.6 6 L4.7 4.7 Z" fill="currentColor" />
                </svg>
              </div>
            ) : (
              <button
                className="w-[38px] h-[38px] rounded-full flex items-center justify-center text-[var(--accent-on)] hover:scale-105 active:scale-95 transition-transform"
                style={{
                  background: "linear-gradient(135deg, var(--accent-strong) 0%, var(--accent) 60%, var(--accent) 120%)",
                  boxShadow: "0 6px 20px -4px var(--accent-soft)",
                }}
                onClick={togglePlay}
                title={tr("播放 / 暂停（空格）", "Play / Pause (Space)")}
              >
                {playing ? (
                  <Pause size={17} className="fill-current" />
                ) : (
                  <Play size={17} className="fill-current ml-0.5" />
                )}
              </button>
            )}
            <button
              className={`btn-ghost ${isSkeuo ? "w-[30px] h-[30px]" : "w-[30px] h-[30px]"} disabled:opacity-40`}
              disabled={!current}
              onClick={() => seekForward(5000)}
              title={tr("快进 5 秒（→）", "Forward 5s (→)")}
            >
              <FastForward size={15} className="fill-current" />
            </button>
            <button
              className={`btn-ghost ${isSkeuo ? "w-[30px] h-[30px]" : "w-[30px] h-[30px]"}`}
              onClick={() => next(false)}
              title={tr("下一首", "Next")}
            >
              <SkipForward size={15} className="fill-current" />
            </button>
            <button
              className={`btn-ghost relative ${isSkeuo ? "w-[30px] h-[30px]" : "w-[30px] h-[30px]"} ${
                repeat !== "off" ? (isSkeuo ? "!text-[var(--accent-strong)]" : "!text-[var(--accent)]") : ""
              }`}
              onClick={() =>
                setRepeat(repeat === "off" ? "all" : repeat === "all" ? "one" : "off")
              }
              title={
                repeat === "off"
                  ? tr("列表循环", "Repeat All")
                  : repeat === "all"
                    ? tr("单曲循环", "Repeat One")
                    : tr("关闭循环", "Repeat Off")
              }
            >
              {repeat === "one" ? <Repeat1 size={14} /> : <Repeat size={14} />}
              {isSkeuo && repeat !== "off" && (
                <span className="skeuo-led-on absolute top-1 right-1 !w-[4px] !h-[4px]" />
              )}
            </button>
          </div>
          <Playhead fallbackTotal={current?.durationMs ?? 0} />
        </div>

        {/* 右侧控制 */}
        <div
          className={`flex items-center justify-end ${
            isSkeuo
              ? "gap-1.5 w-[212px] xl:w-[238px] min-w-0 shrink-0"
              : "gap-2 w-[260px] min-w-[200px]"
          }`}
        >
          {/* 桌面歌词开关 */}
          <button
            className={`btn-ghost relative ${isSkeuo ? "w-[30px] h-[30px] text-[11.5px]" : "w-9 h-9 text-[13px]"} font-bold ${
              desktopLyricsOn
                ? isSkeuo
                  ? "!text-[var(--accent-strong)] shadow-[var(--sk-pressed-shadow)]"
                  : "!text-[var(--accent)]"
                : ""
            }`}
            style={!isSkeuo && desktopLyricsOn ? { background: "var(--accent-weak)" } : undefined}
            onClick={() => {
              const s = useStore.getState();
              if (!s.desktopLyricsOn) s.openDesktopLyrics();
              else if (s.desktopLyricsLock) s.unlockDesktopLyrics();
              else s.closeDesktopLyrics();
            }}
            title={
              desktopLyricsOn
                ? desktopLyricsLock
                  ? tr("桌面歌词：已锁定（点击解锁）", "Desktop Lyrics: Locked (click to unlock)")
                  : tr("桌面歌词：点击关闭（快捷键 L）", "Desktop Lyrics: Click to close (L)")
                : tr("打开桌面歌词（快捷键 L）", "Open Desktop Lyrics (L)")
            }
          >
            {tr("词", "Lyr")}
            {isSkeuo && desktopLyricsOn && (
              <span className="skeuo-led-on absolute top-1 right-1 !w-[4px] !h-[4px]" />
            )}
          </button>
          <button
            className={`btn-ghost relative ${isSkeuo ? "w-[30px] h-[30px] text-[10.5px]" : "w-9 h-9 text-[11.5px]"} font-bold tabular-nums`}
            onClick={() => {
              const i = SPEEDS.indexOf(speed);
              if (i >= 0) {
                setSpeed(SPEEDS[(i + 1) % SPEEDS.length]);
              } else {
                setSpeed(SPEEDS.find((s) => s > speed) ?? SPEEDS[0]);
              }
            }}
            title={tr("播放速度", "Playback speed")}
          >
            <span className={isSkeuo && speed !== 1 ? "text-[var(--accent-strong)]" : !isSkeuo && speed !== 1 ? "!text-[var(--accent)]" : ""}>
              {speed}x
            </span>
            {isSkeuo && speed !== 1 && (
              <span className="skeuo-led-on absolute top-1 right-1 !w-[4px] !h-[4px]" />
            )}
          </button>

          {/* 音量（悬停离开自动收起 + 点击外部/切其它按钮自动关闭） */}
          <div
            ref={volWrapRef}
            className="relative flex items-center"
            onMouseEnter={cancelVolLeave}
            onMouseLeave={scheduleVolLeave}
          >
            <button
              className={`btn-ghost ${isSkeuo ? "w-[30px] h-[30px]" : "w-9 h-9"} shrink-0 ${
                volOpen
                  ? isSkeuo
                    ? "!text-[var(--accent-strong)] shadow-[var(--sk-pressed-shadow)]"
                    : "!text-[var(--accent)]"
                  : ""
              }`}
              onClick={() => {
                cancelVolLeave();
                setSleepOpen(false);
                if (queueOpen) setQueueOpen(false);
                setVolOpen((v) => !v);
              }}
              onWheel={(e) => {
                setVolume(Math.min(1, Math.max(0, volume + (e.deltaY < 0 ? 0.05 : -0.05))));
              }}
              title={tr("音量（滚轮调节）", "Volume (scroll wheel)")}
            >
              <VolIcon size={15} />
            </button>
            {volOpen && (
              <VolumePopover
                volume={volume}
                onSet={setVolume}
                muted={volume === 0}
                onToggleMute={() => {
                  if (volume > 0) {
                    lastVolRef.current = volume;
                    setVolume(0);
                  } else {
                    setVolume(lastVolRef.current || 0.8);
                  }
                }}
                onClose={() => {
                  cancelVolLeave();
                  setVolOpen(false);
                }}
                uiTheme={uiTheme}
                anchorRef={volWrapRef}
                onDraggingChange={(d) => {
                  volDraggingRef.current = d;
                  if (d) cancelVolLeave();
                }}
              />
            )}
          </div>

          {/* 定时停止（点击外部/选定选项/移开自动收起） */}
          <div
            ref={sleepWrapRef}
            className="relative flex items-center"
            onMouseEnter={cancelSleepLeave}
            onMouseLeave={scheduleSleepLeave}
          >
            <button
              className={`btn-ghost relative ${isSkeuo ? "w-[30px] h-[30px]" : "w-9 h-9"} shrink-0 ${
                sleepAt != null || sleepStopAfterTrack || sleepStopAfterQueue
                  ? isSkeuo
                    ? "!text-[var(--accent-strong)] shadow-[var(--sk-pressed-shadow)]"
                    : "!text-[var(--accent)]"
                  : ""
              }`}
              onClick={() => {
                cancelSleepLeave();
                setVolOpen(false);
                if (queueOpen) setQueueOpen(false);
                setSleepOpen((v) => !v);
              }}
              title={
                sleepAt != null
                  ? tr(
                      `定时停止：剩余约 ${Math.max(1, Math.ceil((sleepAt - Date.now()) / 60000))} 分钟`,
                      `Sleep timer: ~${Math.max(1, Math.ceil((sleepAt - Date.now()) / 60000))} min left`
                    )
                  : sleepStopAfterTrack
                    ? tr("定时停止：播完当前歌曲后停止", "Sleep timer: Stop after current track")
                    : sleepStopAfterQueue
                      ? tr("定时停止：播完当前列表后停止", "Sleep timer: Stop after current queue")
                      : tr("定时停止播放", "Sleep Timer")
              }
            >
              <Timer size={15} />
              {isSkeuo && (sleepAt != null || sleepStopAfterTrack || sleepStopAfterQueue) && (
                <span className="skeuo-led-on absolute top-1 right-1 !w-[4px] !h-[4px]" />
              )}
            </button>
            {sleepOpen && (
              <SleepPopover
                sleepAt={sleepAt}
                onSet={setSleepTimer}
                onMode={setSleepMode}
                stopAfterTrack={sleepStopAfterTrack}
                stopAfterQueue={sleepStopAfterQueue}
                onClose={() => {
                  cancelSleepLeave();
                  setSleepOpen(false);
                }}
                uiTheme={uiTheme}
                anchorRef={sleepWrapRef}
              />
            )}
          </div>

          <button
            className={`btn-ghost relative ${isSkeuo ? "w-[30px] h-[30px]" : "w-9 h-9"} ${miniPlayer ? "!text-[var(--accent)]" : ""}`}
            onClick={() => setMiniPlayer(!miniPlayer)}
            title={tr("极简小窗模式", "Mini Player")}
          >
            <PictureInPicture2 size={isSkeuo ? 14 : 16} />
          </button>

          <button
            data-queue-toggle="1"
            className={`btn-ghost relative ${isSkeuo ? "w-[30px] h-[30px]" : "w-9 h-9"} ${
              queueOpen
                ? isSkeuo
                  ? "!text-[var(--accent-strong)] shadow-[var(--sk-pressed-shadow)]"
                  : "!text-[var(--accent)]"
                : ""
            }`}
            onClick={() => {
              setVolOpen(false);
              setSleepOpen(false);
              setQueueOpen(!queueOpen);
            }}
            title={tr("播放队列", "Play Queue")}
          >
            <ListMusic size={16} />
            {queueLen > 1 && (
              <span
                className={`absolute -top-1 -right-1 text-[9.5px] text-[var(--accent-on)] rounded-full min-w-[15px] leading-[15px] font-bold text-center px-0.5 ${
                  isSkeuo ? "border border-black/40 shadow" : ""
                }`}
                style={{ background: "var(--accent)" }}
              >
                {queueLen}
              </span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
