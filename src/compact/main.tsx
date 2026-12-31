import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import {
  ListMusic,
  Minus,
  Pause,
  Play,
  Plus,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { api } from "../api";
import CoverImg from "../components/CoverImg";
import LocateCurrentPill from "../components/LocateCurrentPill";
import { useLocatePill } from "../hooks/useLocatePill";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import { initI18n, useI18n } from "../i18n";
import { applyPalette, loadPalette } from "../skins/palette";
import type { CompactState } from "../store/compact";
import { applyUiFontScale, initTheme, loadUiFontScale, loadUiTheme } from "../theme";
import "../index.css";
import "../themes/palette.css";
import "./style.css";

initI18n();
initTheme();
applyPalette(loadPalette());
window.addEventListener("storage", (e) => {
  if (!e.key || e.key === "rustmusic.uiFontScale") {
    applyUiFontScale(loadUiFontScale());
  }
});

const control = api.dlyricsMediaControl;
const close = () => void control("compact_dismiss");

function Volume({
  level,
  onDraggingChange,
}: {
  level: number;
  onDraggingChange?: (dragging: boolean) => void;
}) {
  const { tr } = useI18n();
  const previous = useRef(0.6);
  const [value, setValue] = useState(level);
  const dragging = useRef(false);
  const setDrag = (d: boolean) => {
    dragging.current = d;
    onDraggingChange?.(d);
  };
  useEffect(() => {
    if (!dragging.current) setValue(level);
    if (level > 0) previous.current = level;
  }, [level]);
  const set = (v: number) => {
    const next = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    setValue(next);
    void control("compact_level", next);
  };
  const mute = value === 0;
  const pct = Math.round(value * 100);
  const Icon = mute ? VolumeX : value < 0.5 ? Volume1 : Volume2;
  return (
    <section className="compact-volume" onWheel={(e) => set(value - Math.sign(e.deltaY) * 0.05)}>
      <header className="compact-header">
        <button
          type="button"
          className="compact-icon-btn"
          onClick={() => set(mute ? previous.current : 0)}
          title={mute ? tr("取消静音", "Unmute") : tr("静音", "Mute")}
        >
          <Icon size={16} className={mute ? "text-[var(--ink-3)]" : "text-[var(--accent)]"} />
        </button>
        <strong className="compact-title">{tr("音量", "Volume")}</strong>
        <output className="compact-pct">{pct}%</output>
        <button
          type="button"
          className="compact-icon-btn"
          onClick={close}
          title={tr("关闭", "Close")}
        >
          <X size={15} />
        </button>
      </header>
      <div className="volume-track">
        <button
          type="button"
          className="compact-icon-btn !w-7 !h-7"
          onClick={() => set(value - 0.05)}
          title={tr("降低音量", "Quieter")}
        >
          <Minus size={14} />
        </button>
        <div className="volume-slider-wrap">
          <div className="volume-rail">
            <div className="volume-fill" style={{ width: `${pct}%` }} />
          </div>
          <input
            type="range"
            aria-label={tr("音量", "Volume")}
            min="0"
            max="100"
            value={pct}
            onPointerDown={() => setDrag(true)}
            onPointerUp={() => setDrag(false)}
            onLostPointerCapture={() => setDrag(false)}
            onChange={(e) => set(e.currentTarget.valueAsNumber / 100)}
          />
        </div>
        <button
          type="button"
          className="compact-icon-btn !w-7 !h-7"
          onClick={() => set(value + 0.05)}
          title={tr("提高音量", "Louder")}
        >
          <Plus size={14} />
        </button>
      </div>
    </section>
  );
}

const ROW_H = 48;

function Queue({ data }: { data: CompactState }) {
  const { tr } = useI18n();
  const uiTheme = loadUiTheme();
  const isSheep = uiTheme === "sheep";
  const rows = data.rows ?? [];
  const count = data.count ?? 0;
  const offset = data.offset ?? 0;
  const upNextCount = data.upNextCount ?? 0;
  const win = useVirtualWindow(count, ROW_H, 3);
  const { scrollToIndex } = win;
  const followRef = useRef(true);

  useLayoutEffect(() => {
    followRef.current = true;
    if (data.index >= 0 && count > 0) scrollToIndex(data.index);
  }, [scrollToIndex, data.revision]);

  useEffect(() => {
    if (followRef.current && data.index >= 0) scrollToIndex(data.index);
  }, [scrollToIndex, data.index]);

  // 在滚到缓存边缘前预取。跨页跳转期间仍保持整个队列的滚动高度和绝对行号。
  const first = Math.max(offset, win.start);
  const end = Math.max(first, Math.min(offset + rows.length, win.end));
  useEffect(() => {
    if (win.start >= win.end) return;
    if ((offset > 0 && win.start < offset + 6) ||
        (offset + rows.length < count && win.end > offset + rows.length - 6)) {
      void control("compact_page_" + data.revision, Math.floor((win.start + win.end) / 2));
    }
  }, [win.start, win.end, offset, rows.length, count, data.revision]);

  const pill = useLocatePill({
    containerRef: win.containerRef,
    rowHeight: ROW_H,
    currentIndex: count > 0 ? data.index : -1,
  });

  const handleLocate = () => {
    if (data.index < 0) return;
    followRef.current = true;
    pill.locate();
  };

  const upcomingCount = data.index >= 0 ? Math.max(0, count - 1 - data.index) : 0;

  return (
    <section className="compact-queue">
      <header className="compact-header compact-queue-header">
        <div className="compact-heading">
          <ListMusic size={15} className="text-[var(--accent)] shrink-0" />
          <strong className={`compact-title ${isSheep ? "sheep-serif tracking-wider" : ""}`}>
            {isSheep ? tr("候播雅列", "Play Queue") : tr("播放队列", "Play Queue")}
          </strong>
          <span className="compact-count">{tr(`${count} 首`, `${count}`)}</span>
        </div>
        <div className="compact-actions">
          <button
            type="button"
            className="compact-icon-btn"
            onClick={close}
            title={tr("关闭", "Close")}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      <div className="compact-body">
        <div
          className="compact-rows"
          ref={win.containerRef}
          onScroll={win.onScroll}
          onWheel={() => {
            followRef.current = false;
          }}
          onTouchStart={() => {
            followRef.current = false;
          }}
        >
          {!count && (
            <p className="compact-empty">{tr("队列是空的", "Queue is empty")}</p>
          )}
          <div aria-hidden style={{ height: first * ROW_H }} />
          {rows.slice(first - offset, end - offset).map((row, j) => {
            const i = first + j;
            const active = i === data.index;
            const pause = active && data.playing;
            const isUpNext =
              data.index >= 0 && upNextCount > 0 && i > data.index && i <= data.index + upNextCount;
            return (
              <div
                className="compact-row group"
                key={i}
                aria-current={active ? "true" : undefined}
              >
                <button
                  type="button"
                  className="compact-track"
                  onClick={() => control("compact_play_" + data.revision, i)}
                  title={(pause ? tr("暂停", "Pause") : tr("播放", "Play")) + " · " + row.title}
                >
                  <div className="compact-cover">
                    <CoverImg
                      src={row.cover}
                      seed={row.title}
                      small
                      className="w-9 h-9"
                      iconSize={13}
                    />
                    {pause ? (
                      <>
                        <div className="compact-cover-mask group-hover:opacity-0">
                          <div className="eq-bars">
                            <i />
                            <i />
                            <i />
                          </div>
                        </div>
                        <div className="compact-cover-mask opacity-0 group-hover:opacity-100">
                          <Pause size={12} className="text-white fill-current" />
                        </div>
                      </>
                    ) : (
                      <div
                        className={`compact-cover-mask ${
                          active ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                        }`}
                      >
                        <Play size={11} className="text-white fill-current ml-0.5" />
                      </div>
                    )}
                  </div>

                  <div className="compact-meta">
                    <div className="compact-title-row">
                      <span className="compact-song-title">{row.title}</span>
                      {isUpNext && (
                        <span className="compact-upnext">{tr("插队", "Next")}</span>
                      )}
                    </div>
                    <span className="compact-song-artist">{row.artist}</span>
                  </div>
                </button>
                <button
                  type="button"
                  className="compact-remove"
                  title={tr("从队列中移除", "Remove from queue")}
                  onClick={() => control("compact_remove_" + data.revision, i)}
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
          <div aria-hidden style={{ height: (count - end) * ROW_H }} />
        </div>

        <LocateCurrentPill
          show={pill.show}
          atTop={pill.atTop}
          atBottom={pill.atBottom}
          onTop={() => {
            followRef.current = false;
            pill.toTop();
          }}
          onClick={handleLocate}
          onBottom={() => {
            followRef.current = false;
            pill.toBottom();
          }}
          className="absolute inset-x-0 bottom-3"
        />
      </div>

      {count > 0 && (
        <footer className="compact-footer">
          <span>
            {upNextCount > 0
              ? tr(
                  `优先插队 ${upNextCount} 首 · 接下来 ${upcomingCount} 首`,
                  `${upNextCount} prioritized · ${upcomingCount} up next`
                )
              : upcomingCount > 0
                ? tr(`接下来 ${upcomingCount} 首`, `${upcomingCount} up next`)
                : tr("播放到列表末尾", "End of queue")}
          </span>
          {data.index >= 0 && (
            <span className="tabular-nums">
              {data.index + 1} / {count}
            </span>
          )}
        </footer>
      )}
    </section>
  );
}

function Flyout() {
  const [queue, setQueue] = useState(false);
  const [data, setData] = useState<CompactState | null>(null);
  const [, setThemeTick] = useState(0);
  const { tr } = useI18n();
  const enteredRef = useRef(false);
  const volDraggingRef = useRef(false);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelLeave = () => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const markEnter = () => {
    enteredRef.current = true;
    cancelLeave();
  };

  const scheduleLeave = () => {
    if (!enteredRef.current || volDraggingRef.current) return;
    cancelLeave();
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null;
      if (!volDraggingRef.current) close();
    }, 200);
  };

  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onDocLeave = () => scheduleLeave();
    document.addEventListener("keydown", escape);
    document.documentElement.addEventListener("mouseleave", onDocLeave);
    const ready = Promise.all([
      listen<CompactState>("compact://update", ({ payload }) => {
        setData((prev) => ({ ...prev, ...payload }));
      }),
      listen("compact://closed", () => {
        enteredRef.current = false;
        volDraggingRef.current = false;
        cancelLeave();
        setData(null);
      }),
      listen<boolean>("compact://show", ({ payload }) => {
        enteredRef.current = false;
        volDraggingRef.current = false;
        cancelLeave();
        initTheme();
        applyPalette(loadPalette());
        setThemeTick((n) => n + 1);
        setData(null);
        setQueue(payload);
        void control("compact_sync", payload ? 1 : 0);
      }),
    ]);
    void ready.then(() => control("compact_init"));
    return () => {
      cancelLeave();
      document.removeEventListener("keydown", escape);
      document.documentElement.removeEventListener("mouseleave", onDocLeave);
      void ready.then((off) => off.forEach((fn) => fn()));
    };
  }, []);
  return (
    <div
      className="compact-panel"
      data-surface="player"
      onMouseEnter={markEnter}
      onMouseMove={markEnter}
      onMouseLeave={scheduleLeave}
    >
      {!data ? (
        <p className="compact-empty">{tr("正在加载…", "Loading…")}</p>
      ) : queue ? (
        <Queue data={data} />
      ) : (
        <Volume
          level={data.volume}
          onDraggingChange={(d) => {
            volDraggingRef.current = d;
            if (d) cancelLeave();
          }}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Flyout />);
