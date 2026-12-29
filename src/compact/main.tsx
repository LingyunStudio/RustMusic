import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import { AudioLines, ListMusic, Minus, Pause, Play, Plus, Volume1, Volume2, VolumeX, X } from "lucide-react";
import { api } from "../api";
import { initI18n, useI18n } from "../i18n";
import { initTheme } from "../theme";
import { applyPalette, loadPalette } from "../skins/palette";
import { useVirtualWindow, virtualRows } from "../hooks/useVirtualWindow";
import type { CompactState } from "../store/compact";
import "../index.css";
import "../themes/palette.css";
import "./style.css";

initI18n();
initTheme();
applyPalette(loadPalette());

const control = api.dlyricsMediaControl;
const close = () => void control("compact_dismiss");

function Volume({ level }: { level: number }) {
  const { tr } = useI18n();
  const previous = useRef(0.6);
  const [value, setValue] = useState(level);
  const dragging = useRef(false);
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
  const Icon = mute ? VolumeX : value < 0.5 ? Volume1 : Volume2;
  return (
    <section className="compact-volume" onWheel={(e) => set(value - Math.sign(e.deltaY) * 0.05)}>
      <header>
        <button onClick={() => set(mute ? previous.current : 0)} title={mute ? tr("取消静音", "Unmute") : tr("静音", "Mute")}>
          <Icon size={18} />
        </button>
        <strong>{tr("音量", "Volume")}</strong>
        <output>{Math.round(value * 100)}%</output>
        <button onClick={close} title={tr("关闭", "Close")}><X size={16} /></button>
      </header>
      <div className="volume-track">
        <button onClick={() => set(value - 0.05)} title={tr("降低音量", "Quieter")}><Minus size={16} /></button>
        <input type="range" aria-label={tr("音量", "Volume")} min="0" max="100" value={Math.round(value * 100)}
          onPointerDown={() => { dragging.current = true; }}
          onLostPointerCapture={() => { dragging.current = false; }}
          onChange={(e) => set(e.currentTarget.valueAsNumber / 100)} />
        <button onClick={() => set(value + 0.05)} title={tr("提高音量", "Louder")}><Plus size={16} /></button>
      </div>
    </section>
  );
}

function Queue({ data }: { data: CompactState }) {
  const { tr } = useI18n();
  const rows = data.rows ?? [];
  const win = useVirtualWindow(rows.length, 48);
  const { scrollToIndex } = win;
  useLayoutEffect(() => scrollToIndex(data.index), [scrollToIndex, data.index, data.revision]);
  return (
    <section className="compact-queue">
      <header>
        <ListMusic size={18} /><strong>{tr("播放列表", "Play queue")}</strong>
        <span>{rows.length}</span>
        <button disabled={data.index < 0} onClick={() => scrollToIndex(data.index)}
          title={tr("定位当前歌曲", "Locate current track")}><AudioLines size={16} /></button>
        <button onClick={close} title={tr("关闭", "Close")}><X size={16} /></button>
      </header>
      <div className="compact-rows" ref={win.containerRef} onScroll={win.onScroll}>
        {!rows.length && <p>{tr("播放列表为空", "Your queue is empty")}</p>}
        {virtualRows(rows, win, -1, (row, i) => {
          const active = i === data.index;
          const pause = active && data.playing;
          return (
            <div className="compact-row" key={i} aria-current={active ? "true" : undefined}>
              <button className="track" onClick={() => control("compact_play_" + data.revision, i)}
                title={(pause ? tr("暂停", "Pause") : tr("播放", "Play")) + " · " + row.title}>
                <span className="row-number">{active ? pause ? <Pause size={14} /> : <Play size={14} /> : i + 1}</span>
                <span className="track-label"><strong>{row.title}</strong><small>{row.artist}</small></span>
              </button>
              <button title={tr("从列表中移除", "Remove from queue")} onClick={() => control("compact_remove_" + data.revision, i)}>
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Flyout() {
  const [queue, setQueue] = useState(false);
  const [data, setData] = useState<CompactState | null>(null);
  const { tr } = useI18n();
  useEffect(() => {
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", escape);
    const ready = Promise.all([
      listen<CompactState>("compact://update", ({ payload }) => {
        setData((prev) => ({ ...prev, ...payload }));
      }),
      listen("compact://closed", () => setData(null)),
      listen<boolean>("compact://show", ({ payload }) => {
        initTheme();
        applyPalette(loadPalette());
        setData(null);
        setQueue(payload);
        void control("compact_sync", payload ? 1 : 0);
      }),
    ]);
    void ready.then(() => control("compact_init"));
    return () => {
      document.removeEventListener("keydown", escape);
      void ready.then((off) => off.forEach((fn) => fn()));
    };
  }, []);
  return (
    <div className="compact-panel" data-surface="player">
      {!data ? <p>{tr("正在加载…", "Loading…")}</p> :
        queue ? <Queue data={data} /> : <Volume level={data.volume} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Flyout />);
