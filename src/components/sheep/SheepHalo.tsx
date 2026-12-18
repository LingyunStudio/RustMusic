import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getFxFrame, onFxFrame, setFxWanted } from "../../fx";
import { useStore } from "../../store";
import { createStageClock, type StageClock } from "./stageMotion";

const MOTION_KEY = "rustmusic.sheepStageMotion";
const visible = () => !document.hidden;
function watchVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

export function useStageMotion(hasTrack: boolean, playing: boolean) {
  const clock = useMemo(createStageClock, []);
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(MOTION_KEY) !== "0"; }
    catch { return true; }
  });
  const toggleMotion = () => {
    setEnabled(!enabled);
    try { localStorage.setItem(MOTION_KEY, enabled ? "0" : "1"); }
    catch { /* 无法持久化时本次仍生效 */ }
  };
  const active = useSyncExternalStore(watchVisibility, visible) && enabled && hasTrack;
  const audio = useStore(s => s.fxAudio) && playing;
  useEffect(() => {
    if (!active) return;
    clock.resetTime();
    if (audio) setFxWanted(true, "sheep-np");
    const unsubscribe = audio ? onFxFrame(() => {
      if (getFxFrame().frame.beat) clock.beat();
    }) : null;
    let last = 0;
    let raf = 0;
    const fps = playing ? 30 : 12;
    const loop = (now: number) => {
      if (!document.hidden && (!last || now - last >= 1000 / fps - 0.8)) {
        last = now;
        const live = audio ? getFxFrame() : null;
        clock.tick(now, live && live.age < 500 && live.frame.bands.length ? live.frame : null, playing);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      unsubscribe?.();
      if (audio) setFxWanted(false, "sheep-np");
    };
  }, [active, audio, clock, playing]);
  return { clock, enabled, toggleMotion, active, running: active && playing };
}

const TAU = Math.PI * 2;
const rays = Array.from({ length: 60 }, (_, i) => {
  const angle = i * TAU / 60 - Math.PI / 2;
  return { x: Math.cos(angle), y: Math.sin(angle), major: i % 5 === 0 };
});

/** 外圈按频段起伏，内圈沿玉盘边缘游走，重拍产生一圈向外消散的波纹。 */
export default function SheepHalo({ clock, isLight }: { clock: StageClock; isLight: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const size = Math.round(410 * Math.min(devicePixelRatio, 2));
    canvas.width = canvas.height = size;
    ctx.setTransform(size / 410, 0, 0, size / 410, size / 2, size / 2);
    const gold = isLight ? "#b6751b" : "#ffdc92";
    const accent = isLight ? "#bd3729" : "#6aefd6";
    const stars = [gold, accent];
    const levels = new Float32Array(rays.length).fill(0.1);
    const wash = ctx.createRadialGradient(0, 0, 107, 0, 0, 130);
    wash.addColorStop(0, gold);
    wash.addColorStop(1, gold + "00");
    ctx.lineCap = "round";
    let orbit = 0;

    return clock.subscribe(({ time, dt, bands, pulse, energy, playing }) => {
      if (!playing && dt > 0) return;
      if (!playing) levels.fill(0.1);
      ctx.clearRect(-205, -205, 410, 410);
      ctx.fillStyle = wash;
      ctx.globalAlpha = 0.13 + energy * 0.28 + pulse * 0.32;
      ctx.fillRect(-130, -130, 260, 260);
      if (pulse > 0) {
        ctx.globalAlpha = pulse * 0.88;
        ctx.strokeStyle = gold;
        ctx.lineWidth = 0.8 + pulse * 1.7;
        ctx.beginPath();
        ctx.arc(0, 0, 110 + (1 - pulse * pulse) * 20, 0, TAU);
        ctx.stroke();
      }

      // 把低频对称分布在下半圈，高频收拢到顶端。
      const speed = 1 - Math.exp(-dt * 15);
      for (let i = 0; i < rays.length; i++) {
        const { x, y, major } = rays[i];
        const band = Math.round(Math.abs(i - 30) / 30 * (bands.length - 1));
        const target = bands.length
          ? Math.min(1, 0.08 + bands[band] + pulse * 0.2)
          : 0.32 + Math.sin(time * 2.7 + i * 0.42) * 0.14 + Math.cos(time * 1.8 - i * 0.28) * 0.08;
        levels[i] += (target - levels[i]) * speed;
        const outer = 170 + levels[i] * 28;
        ctx.strokeStyle = Math.sin(i * TAU / 30 + time * 0.62) > -0.16 ? gold : accent;
        ctx.globalAlpha = Math.min(1, 0.36 + levels[i] * 0.66);
        ctx.lineWidth = major ? 2.6 : 1.7;
        ctx.beginPath();
        ctx.moveTo(x * 165, y * 165);
        ctx.lineTo(x * outer, y * outer);
        ctx.stroke();
        if (major) {
          ctx.fillStyle = ctx.strokeStyle;
          ctx.beginPath();
          ctx.arc(x * (outer + 4), y * (outer + 4), 1.5, 0, TAU);
          ctx.fill();
        }
      }

      // 两枚相对的星芒使用短弧渐隐，沿地支环反向运行。
      orbit -= dt * (0.64 + energy * 0.56 + pulse * pulse * 0.95);
      ctx.save();
      ctx.rotate(orbit);
      for (const color of stars) {
        ctx.strokeStyle = ctx.fillStyle = color;
        for (let j = 0; j < 16; j++) {
          ctx.globalAlpha = (1 - j / 16) * 0.9;
          ctx.lineWidth = 2.3 - j * 0.11;
          ctx.beginPath();
          ctx.arc(0, 0, 120, j * 0.052, (j + 1) * 0.052);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        const r = 6 + pulse * 3;
        ctx.beginPath();
        ctx.moveTo(120 - r, 0);
        ctx.quadraticCurveTo(120, 0, 120, -r * 1.5);
        ctx.quadraticCurveTo(120, 0, 120 + r, 0);
        ctx.quadraticCurveTo(120, 0, 120, r * 1.5);
        ctx.quadraticCurveTo(120, 0, 120 - r, 0);
        ctx.fill();
        ctx.rotate(Math.PI);
      }
      ctx.restore();
    });
  }, [clock, isLight]);

  return <canvas ref={ref} className="pointer-events-none absolute -inset-[10.3%] w-[120.6%] h-[120.6%]" aria-hidden="true" />;
}
