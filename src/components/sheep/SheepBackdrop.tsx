import { useEffect, useRef } from "react";
import { useStore } from "../../store";
import type { StageClock } from "./stageMotion";
import { drawCranes } from "./cranes";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
  phaseSpeed: number;
  rot: number;
  rotSpeed: number;
  kind: "gold" | "jade" | "petal";
}

function makeParticles(w: number, h: number, isLight: boolean): Particle[] {
  const count = isLight ? 28 : 34;
  const list: Particle[] = [];
  for (let i = 0; i < count; i++) {
    const kind: Particle["kind"] = isLight
      ? i % 3 === 0
        ? "gold"
        : "petal"
      : i % 3 === 0
        ? "jade"
        : "gold";
    list.push({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: isLight ? -(0.18 + Math.random() * 0.3) : (Math.random() - 0.5) * 0.16,
      vy: isLight ? 0.16 + Math.random() * 0.28 : -(0.12 + Math.random() * 0.24),
      size:
        kind === "petal"
          ? 3.4 + Math.random() * 3.8
          : 1.5 + Math.random() * 2.4,
      alpha: 0.34 + Math.random() * 0.56,
      phase: Math.random() * Math.PI * 2,
      phaseSpeed: 0.014 + Math.random() * 0.022,
      rot: Math.random() * Math.PI * 2,
      rotSpeed: (Math.random() - 0.5) * 0.02,
      kind,
    });
  }
  return list;
}

export function SheepParticles({
  paused = false,
  stage,
}: {
  paused?: boolean;
  stage?: StageClock;
}) {
  const theme = useStore((s) => s.theme);
  const playing = useStore((s) => s.playing);
  const isLight = theme === "light";
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (paused) {
      // 播放页自带一张粒子画布。入场过渡期间沿用上一帧，结束后释放下层位图。
      const release = window.setTimeout(() => {
        canvas.width = canvas.height = 0;
      }, 350);
      return () => window.clearTimeout(release);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    // 播放页的远景粒子和飞鹤共用一张画布，大屏限制像素数。
    let time = 0;
    let energy = 0;
    let pulse = 0;
    let particles: Particle[] = [];

    const resize = () => {
      const nextW = Math.max(1, canvas.clientWidth || window.innerWidth);
      const nextH = Math.max(1, canvas.clientHeight || window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5,
        stage ? Math.sqrt(2_100_000 / (nextW * nextH)) : Infinity);
      const pixelW = Math.round(nextW * dpr);
      const pixelH = Math.round(nextH * dpr);
      if (canvas.width === pixelW && canvas.height === pixelH && width === nextW && height === nextH) return;
      canvas.width = pixelW;
      canvas.height = pixelH;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!particles.length || Math.abs(nextW - width) > 80 || Math.abs(nextH - height) > 80) {
        particles = makeParticles(nextW, nextH, isLight);
      }
      width = nextW;
      height = nextH;
      drawFrame(0);
    };

    // 相同色系的光点共享渐变，避免每帧逐粒分配渐变及颜色字符串。
    const glow = (color: string) => {
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, color);
      g.addColorStop(0.42, color + "65");
      g.addColorStop(1, color + "00");
      return g;
    };
    const gold = isLight ? "#ce9230" : "#f8da96";
    const jade = "#76e8ce";
    const goldGlow = glow(gold);
    const jadeGlow = glow(jade);
    const drawFrame = (step: number) => {
      ctx.clearRect(0, 0, width, height);
      const tempo = step * (stage ? 1.35 + energy * 1.4 : playingRef.current ? 1 : 0.42);
      if (stage) drawCranes(ctx, width, height, time);

      for (const p of particles) {
        if (step) {
          p.phase += p.phaseSpeed * tempo;
          p.x += (p.vx + Math.sin(p.phase) * (stage ? 0.46 : 0.16)) * tempo;
          p.y += p.vy * tempo;
          p.rot += p.rotSpeed * tempo;

          if (p.x < -18) p.x = width + 18;
          if (p.x > width + 18) p.x = -18;
          if (p.y < -18) p.y = height + 18;
          if (p.y > height + 18) p.y = -18;
        }

        const twinkle = 0.62 + 0.38 * Math.sin(p.phase);
        // 背景装饰在歌词中心收淡。
        const fade = stage ? Math.max(0, Math.min(1, (p.x / width - 0.48) * 12,
          (0.98 - p.x / width) * 14, (p.y / height - 0.13) * 10, (0.89 - p.y / height) * 10)) : 0;
        const a = Math.min(1, p.alpha * twinkle * (1 + pulse * 0.45) * (1 - fade * 0.8));

        if (p.kind === "petal") {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          if (stage) ctx.scale(1, 0.32 + 0.68 * Math.abs(Math.cos(p.phase)));
          // 柔和梅瓣双叶轮廓
          ctx.globalAlpha = a;
          ctx.fillStyle = "rgba(202, 74, 62, 0.44)";
          ctx.beginPath();
          ctx.ellipse(-p.size * 0.25, 0, p.size * 1.05, p.size * 0.56, -0.22, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "rgba(228, 126, 102, 0.34)";
          ctx.beginPath();
          ctx.ellipse(p.size * 0.28, -p.size * 0.12, p.size * 0.72, p.size * 0.42, 0.35, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "rgba(248, 214, 144, 0.52)";
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.22, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          const r = p.size * 2.8;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.scale(r, r);
          ctx.globalAlpha = a;
          ctx.fillStyle = p.kind === "jade" ? jadeGlow : goldGlow;
          ctx.fillRect(-1, -1, 2, 2);
          ctx.restore();

          if (p.size > 2.1) {
            ctx.globalAlpha = a * 0.65;
            ctx.strokeStyle = p.kind === "jade" ? jade : gold;
            ctx.lineWidth = 0.75;
            const s = p.size * 1.65;
            ctx.beginPath();
            ctx.moveTo(p.x - s, p.y);
            ctx.lineTo(p.x + s, p.y);
            ctx.moveTo(p.x, p.y - s);
            ctx.lineTo(p.x, p.y + s);
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        }
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    if (stage) {
      const off = stage.subscribe(frame => {
        time = frame.time;
        energy = frame.energy;
        pulse = frame.pulse;
        drawFrame(frame.dt * 30);
      });
      return () => {
        off();
        ro.disconnect();
      };
    }
    if (reduceMotion) {
      return () => ro.disconnect();
    }

    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      raf = 0;
      if (document.hidden) return;
      if (t - last >= 33) {
        last = t;
        drawFrame(1);
      }
      raf = requestAnimationFrame(tick);
    };
    const resume = () => {
      if (!document.hidden && !raf) raf = requestAnimationFrame(tick);
    };
    document.addEventListener("visibilitychange", resume);
    resume();

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", resume);
      ro.disconnect();
    };
  }, [isLight, paused, stage]);

  return <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" aria-hidden="true" />;
}

/** 曲库与播放页共用底色，播放页把粒子画在山水和取色层之上。 */
export default function SheepBackdrop({ paused = false, stage = false }: { paused?: boolean; stage?: boolean }) {
  const isLight = useStore((s) => s.theme === "light");

  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      {/* 底韵：暗色玄玉星穹 / 浅色暖宣洒金 */}
      <div
        className="absolute inset-0 transition-colors duration-700"
        style={{
          background: isLight
            ? "radial-gradient(ellipse 88% 72% at 84% 4%, rgba(226, 166, 76, 0.24) 0%, transparent 62%), radial-gradient(ellipse 72% 60% at 92% 96%, rgba(198, 72, 58, 0.11) 0%, transparent 64%), linear-gradient(160deg, #fbf6eb 0%, #f5ecdc 54%, #efe2cc 100%)"
            : "radial-gradient(ellipse 82% 68% at 82% 6%, rgba(62, 184, 160, 0.22) 0%, transparent 60%), radial-gradient(ellipse 72% 64% at 14% 94%, rgba(212, 158, 72, 0.15) 0%, transparent 64%), radial-gradient(ellipse 120% 95% at 50% -18%, #122636 0%, #0a141f 58%, #070c13 100%)",
        }}
      />

      <div className="sheep-brocade absolute inset-0" />
      {!stage && <div className="sheep-horizon absolute inset-x-0 bottom-0" />}

      {/* 动态粒子画布（星屑金萤 / 落梅流金） */}
      {!stage && <SheepParticles paused={paused} />}
    </div>
  );
}
