// preview.html?lyrics 复用真实悬浮窗口，模拟 Windows 托盘与后端播放帧。
import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChevronUp, Move, Music, Volume2, Wifi } from "lucide-react";
import { installMockTauri } from "./mockTauri";
import { Button } from "./ui/button";
import "./lyricsPreview.css";

const tracks = [
  {
    title: "天台晚风", artist: "林澈", album: "城市的另一面", cover: "/src/assets/themes/sheep/album-art.webp",
    lines: ["晚风绕过天台的旧天线", "一片云在屋顶慢慢靠岸"],
  },
  {
    title: "回家路上", artist: "夏禾", album: "街灯与小巷", cover: "/src/assets/skins/xmas-night-thumb.jpg",
    lines: ["沿着街灯数回家的路", "小巷里飘来烤栗子的香"],
  },
  {
    title: "雾中岛", artist: "沿岸飞行乐队", album: "窗外的海与远行的船", cover: "",
    lines: ["玻璃窗上画一座小岛", "给清晨的雾留一条船"],
  },
];
const icon = "/src-tauri/icons/32x32.png";
const modes = [["列表随机", "shuffle-cross"], ["列表循环", "a-all"], ["单曲循环", "a-one"]] as const;
const floating = document.getElementById("root")!;
const desktop = document.body.appendChild(document.createElement("main"));
desktop.id = "lyrics-preview";
const view = createRoot(desktop);
const params = new URLSearchParams(location.search);
floating.classList.toggle("preview-compact", params.has("compact"));
floating.classList.toggle("preview-large", params.has("large") && !params.has("compact"));
let embedded = params.get("lyrics") === "taskbar";
let opened = !embedded && params.get("lyrics") !== "thumbnail";
let locked = false;
let position = 3200;
let playing = !params.has("paused");
let mode = 0;
let song = 0;
let lastTick = performance.now();
const lineMs = 8000;

function snapshot() {
  return {
    playing, synced: true, pos: position, dur: 2 * lineMs,
    lines: tracks[song].lines.map((text, index) => ({ text, timeMs: index * lineMs })),
  };
}

function command(action: string) {
  switch (action) {
    case "dlyrics_embed": embedded = true; opened = false; break;
    case "dlyrics_popout": embedded = false; opened = true; break;
    case "dlyrics_toggle":
      if (locked) {
        locked = false;
        emit("dlyrics://lock", { locked });
      } else opened = !opened;
      break;
    case "toggle": playing = !playing; break;
    case "taskbar_cycle_mode": mode = (mode + 1) % modes.length; break;
    case "prev":
    case "next":
      song = (song + tracks.length + (action === "prev" ? -1 : 1)) % tracks.length;
      position = 0;
      break;
  }
  lastTick = performance.now();
  render();
}

const emit = installMockTauri({
  dlyrics_get_state: snapshot,
  dlyrics_media_control: ({ action }) => command(String(action)),
  desktop_lyrics_close: () => { opened = false; render(); },
  "plugin:window|set_ignore_cursor_events": ({ value }) => { locked = Boolean(value); render(); },
  "plugin:window|is_always_on_top": () => true,
  "plugin:window|set_always_on_top": ({ value }) => {
    floating.style.zIndex = value ? "2" : "0";
  },
});

function Controls({ thumbnail = false }: { thumbnail?: boolean }) {
  const [label, modeIcon] = modes[mode];
  return (
    <>
      <Button title="上一首" onClick={() => command("prev")}>&#xe892;</Button>
      <Button title={playing ? "暂停" : "播放"} data-accent onClick={() => command("toggle")}>
        {playing ? "\ue769" : "\ue768"}
      </Button>
      <Button title="下一首" onClick={() => command("next")}>&#xe893;</Button>
      <Button title={`播放模式 · ${label}`} data-accent
        onClick={() => command("taskbar_cycle_mode")}>
        <span aria-hidden className="mode-icon"
          style={{ maskImage: "url(/docs/images/lyrics-modes/" + modeIcon + ".svg)" }} />
      </Button>
      {thumbnail
        ? <Button title={locked ? "解锁桌面歌词" : opened ? "关闭桌面歌词" : "打开桌面歌词"}
            data-accent={opened} onClick={() => command("dlyrics_toggle")}>词</Button>
        : <Button title="弹出为悬浮歌词" onClick={() => command("dlyrics_popout")}>&#xe8a7;</Button>}
    </>
  );
}

const positionKey = "rustmusic.preview.taskbarLyricsCenter";
const moveTitle = "按住拖动歌词";

// 模拟横向任务栏。优先使用放得下六个按钮的区域，再比较与目标中心的距离。
type TaskbarBounds = { app: DOMRect; end: number; width: number };

function placeLyrics({ app, end }: TaskbarBounds, center: number | null, dragging: boolean) {
  const slots = dragging ? [[8, end]] : [[8, app.left - 8], [app.right + 8, end]];
  const target = center ?? end;
  const normal = 6 * 32;
  return slots.filter(([start, stop]) => stop - start >= 6 * 14)
    .map(([start, stop]) => {
      const width = Math.min(stop - start, normal);
      const left = Math.max(start, Math.min(target - width / 2, stop - width));
      return { left, width, distance: Math.abs(left + width / 2 - target) };
    })
    .sort((a, b) => Number(a.width < normal) - Number(b.width < normal) || a.distance - b.distance)[0];
}

function TaskbarLyrics({ line }: { line: string }) {
  const [hover, setHover] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState<TaskbarBounds>();
  const drag = useRef<{ start: number; offset: number } | null>(null);
  const [moving, setMoving] = useState<number | null>(null);
  const [preferred, setPreferred] = useState(() => {
    const saved = localStorage.getItem(positionKey);
    return saved === null ? null : Number(saved);
  });
  const visible = hover || moving !== null;

  useLayoutEffect(() => {
    const el = bar.current!;
    const measure = () => {
      const app = el.previousElementSibling!.getBoundingClientRect();
      const tray = el.nextElementSibling!.getBoundingClientRect();
      setBounds({ app, end: tray.left - 12, width: innerWidth });
    };
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        drag.current = null;
        setMoving(null);
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el.parentElement!);
    observer.observe(el.previousElementSibling!);
    measure();
    window.addEventListener("keydown", cancel);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", cancel);
    };
  }, []);

  const center = moving ?? (preferred === null ? null : preferred * (bounds?.width ?? 0));
  const slot = bounds && placeLyrics(bounds, center, moving !== null);

  return (
    <div ref={bar} className="taskbar-lyrics" hidden={!slot}
      style={{ left: slot?.left, width: slot?.width }} onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)} onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) setHover(false);
      }} onFocus={() => setHover(true)}>
      <span aria-hidden={visible}>{line}</span>
      <div role="toolbar" aria-label="任务栏歌词" data-visible={visible}
        data-preview-tips={params.has("tips") && moving === null}>
        <Controls />
        <Button title={moveTitle} data-move-handle
          onPointerDown={e => {
            if (e.button !== 0) return;
            e.preventDefault();
            const rect = bar.current!.getBoundingClientRect();
            const center = rect.left + rect.width / 2;
            drag.current = { start: e.clientX, offset: e.clientX - center };
            e.currentTarget.setPointerCapture(e.pointerId);
            setMoving(center);
          }}
          onPointerMove={e => {
            if (drag.current) setMoving(e.clientX - drag.current.offset);
          }}
          onPointerUp={e => {
            const from = drag.current;
            if (!from || !bounds || !slot || Math.abs(e.clientX - from.start) < 3) return;
            const target = e.clientX - from.offset;
            if (target + slot.width / 2 >= bounds.end - 8) {
              localStorage.removeItem(positionKey);
              setPreferred(null);
            } else {
              const ratio = Math.max(0, target / bounds.width);
              localStorage.setItem(positionKey, String(ratio));
              setPreferred(ratio);
            }
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            setMoving(null);
          }}>
          <Move aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function Taskbar() {
  const [preview, setPreview] = useState(false);
  const track = tracks[song];
  const line = track.lines[Math.floor(position / lineMs)];
  return (
    <footer>
      <div className="app-icon" onMouseEnter={() => setPreview(true)} onMouseLeave={() => setPreview(false)}
        onBlur={e => {
          if (!e.currentTarget.contains(e.relatedTarget)) setPreview(false);
        }}>
        <Button title="RustMusic" onFocus={() => setPreview(true)}><img src={icon} width={27} alt="" /></Button>
        {preview && <div className="app-thumbnail">
          <article>
            <header><img src={icon} width={17} alt="" />RustMusic</header>
            <section>
              {track.cover ? <img src={track.cover} alt="专辑封面" /> : <Music />}
              <strong>{track.title}</strong>
              <small>{`${track.artist} <${track.album}>`}</small>
              <p>{line}</p>
            </section>
            <div role="toolbar" aria-label="缩略图工具栏"><Controls thumbnail /></div>
          </article>
        </div>}
      </div>
      {embedded && <TaskbarLyrics line={line} />}
      <ChevronUp size={15} /><Wifi size={16} /><Volume2 size={17} />
      <time>21:08</time>
    </footer>
  );
}

function render() {
  floating.hidden = !opened;
  emit("dlyrics://push", snapshot());
  view.render(<Taskbar />);
  updateProgress();
}

function updateProgress() {
  desktop.style.setProperty("--progress", `${position % lineMs / lineMs * 100}%`);
}

window.addEventListener("keydown", e => {
  if (e.key.toLowerCase() === "l") command("dlyrics_toggle");
});
render();
import("../desktop-lyrics/main").then(() => {
  lastTick = performance.now();
  setInterval(() => {
    if (!playing) return;
    const now = performance.now();
    const previous = position;
    position = (position + now - lastTick) % (lineMs * 2);
    lastTick = now;
    if (Math.floor(previous / lineMs) !== Math.floor(position / lineMs)) render();
    else updateProgress();
  }, 100);
});
