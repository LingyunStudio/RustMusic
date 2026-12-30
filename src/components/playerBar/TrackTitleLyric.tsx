import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";

/** 左侧文案：未打开播放页时显示当前歌词行（随 pos 换行，溢出走 marquee 滚动而非省略号），否则曲名。
 *  pos 是 250ms 一帧的高频更新——隔离在这个小组件里，播放条主体不再每帧重渲染 */
export function TrackTitleLyric() {
  const { tr } = useI18n();
  // 全屏播放页打开时播放栏不展示滚动歌词，停止订阅 4Hz pos 更新
  const pos = useStore((s) => (s.nowPlayingOpen ? 0 : s.pos));
  const lyricOffsetMs = useStore((s) => s.lyricOffsetMs);
  const lyrics = useStore((s) => s.lyrics);
  const current = useStore((s) => s.current);
  const nowPlayingOpen = useStore((s) => s.nowPlayingOpen);
  const setNowPlayingOpen = useStore((s) => s.setNowPlayingOpen);
  const uiFontScale = useStore((s) => s.uiFontScale);

  const timedLines = useMemo(
    () =>
      lyrics?.synced
        ? lyrics.lines
            .filter((l) => l.timeMs != null && l.text.trim() !== "")
            .sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0))
        : [],
    [lyrics]
  );
  const activeLyric = useMemo(() => {
    if (nowPlayingOpen || !timedLines.length) return null;
    const lyricPos = Math.max(0, pos + (lyricOffsetMs ?? 0));
    let lo = 0;
    let hi = timedLines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((timedLines[mid].timeMs ?? 0) <= lyricPos) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans >= 0 ? { text: timedLines[ans].text } : null;
  }, [nowPlayingOpen, timedLines, pos, lyricOffsetMs]);

  const lyricWrapRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [lyricOverflow, setLyricOverflow] = useState(false);
  const overflowText = activeLyric?.text;

  useLayoutEffect(() => {
    const el = lyricWrapRef.current;
    const ruler = measureRef.current;
    if (!el || !ruler || overflowText == null) {
      setLyricOverflow(false);
      return;
    }
    const measure = () => {
      const e2 = lyricWrapRef.current;
      const r2 = measureRef.current;
      if (e2 && r2) {
        setLyricOverflow(r2.offsetWidth > e2.clientWidth);
      }
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [overflowText, uiFontScale]);

  if (!current) return null;
  return activeLyric != null ? (
    <div
      ref={lyricWrapRef}
      className={`relative text-[13px] font-medium text-[var(--accent-strong)] cursor-pointer overflow-hidden whitespace-nowrap ${
        lyricOverflow ? "marquee-wrap" : ""
      }`}
      onClick={() => setNowPlayingOpen(!nowPlayingOpen)}
      title={tr("点击展开播放页", "Click to open Now Playing")}
    >
      <span
        ref={measureRef}
        aria-hidden="true"
        className="fixed -left-[9999px] -top-[9999px] text-[13px] font-medium whitespace-nowrap pointer-events-none opacity-0 select-none"
      >
        {activeLyric.text}
      </span>
      {lyricOverflow ? (
        <span
          key={`${activeLyric.text}-${uiFontScale}`}
          className="marquee-inner"
          style={{
            ["--dur" as string]: `${Math.max(
              7,
              activeLyric.text.length * 0.5
            )}s`,
          }}
        >
          <span>{activeLyric.text}</span>
          <span className="inline-block w-12 shrink-0" />
          <span>{activeLyric.text}</span>
          <span className="inline-block w-12 shrink-0" />
        </span>
      ) : (
        <span className="inline-block whitespace-nowrap">{activeLyric.text}</span>
      )}
    </div>
  ) : (
    <div
      className="text-[13.5px] font-semibold text-[var(--ink)] truncate cursor-pointer hover:text-[var(--accent-strong)] transition-colors"
      onClick={() => setNowPlayingOpen(!nowPlayingOpen)}
    >
      {current.title}
    </div>
  );
}

