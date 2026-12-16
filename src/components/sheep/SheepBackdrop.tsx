import { useEffect, useRef } from "react";
import { useStore } from "../../store";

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

/**
 * 丁未祥羊动态氛围幕：
 * - 暗色「玄夜星羊」：青玉天幕晕染 + 缓动流云 + 轻量化 30fps 星屑金萤粒子
 * - 浅色「云宣朱漆」：洒金暖宣底韵 + 丝绸流云 + 飘落梅瓣与流金微尘
 * 性能克制：全屏播放页盖住 / 窗口隐藏 / 系统减弱动画时立即停帧，零后台空转。
 */
export default function SheepBackdrop({
  paused = false,
  subtle = false,
}: {
  paused?: boolean;
  subtle?: boolean;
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
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let width = Math.max(1, canvas.clientWidth || window.innerWidth);
    let height = Math.max(1, canvas.clientHeight || window.innerHeight);
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let particles = makeParticles(width, height, isLight);

    const resize = () => {
      const nextW = Math.max(1, canvas.clientWidth || window.innerWidth);
      const nextH = Math.max(1, canvas.clientHeight || window.innerHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(nextW * dpr);
      canvas.height = Math.round(nextH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (Math.abs(nextW - width) > 80 || Math.abs(nextH - height) > 80) {
        particles = makeParticles(nextW, nextH, isLight);
      }
      width = nextW;
      height = nextH;
    };
    resize();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const drawFrame = (step: boolean) => {
      ctx.clearRect(0, 0, width, height);
      const tempo = playingRef.current ? 1 : 0.42;
      const opacityScale = subtle ? 0.68 : 1;

      for (const p of particles) {
        if (step) {
          p.phase += p.phaseSpeed * tempo;
          p.x += (p.vx + Math.sin(p.phase) * 0.16) * tempo;
          p.y += p.vy * tempo;
          p.rot += p.rotSpeed * tempo;

          if (p.x < -18) p.x = width + 18;
          if (p.x > width + 18) p.x = -18;
          if (p.y < -18) p.y = height + 18;
          if (p.y > height + 18) p.y = -18;
        }

        const twinkle = 0.62 + 0.38 * Math.sin(p.phase);
        const a = p.alpha * twinkle * opacityScale;

        if (p.kind === "petal") {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          // 柔和梅瓣双叶轮廓
          ctx.fillStyle = `rgba(202, 74, 62, ${(a * 0.44).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(-p.size * 0.25, 0, p.size * 1.05, p.size * 0.56, -0.22, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(228, 126, 102, ${(a * 0.34).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(p.size * 0.28, -p.size * 0.12, p.size * 0.72, p.size * 0.42, 0.35, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgba(248, 214, 144, ${(a * 0.52).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.22, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          const rgb =
            p.kind === "jade"
              ? "118, 232, 206"
              : isLight
                ? "206, 146, 48"
                : "248, 218, 150";
          const r = p.size * 2.8;
          const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
          grad.addColorStop(0, `rgba(${rgb}, ${(a * 0.96).toFixed(3)})`);
          grad.addColorStop(0.42, `rgba(${rgb}, ${(a * 0.38).toFixed(3)})`);
          grad.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fill();

          if (p.size > 2.1) {
            ctx.strokeStyle = `rgba(${rgb}, ${(a * 0.65).toFixed(3)})`;
            ctx.lineWidth = 0.75;
            const s = p.size * 1.65;
            ctx.beginPath();
            ctx.moveTo(p.x - s, p.y);
            ctx.lineTo(p.x + s, p.y);
            ctx.moveTo(p.x, p.y - s);
            ctx.lineTo(p.x, p.y + s);
            ctx.stroke();
          }
        }
      }
    };

    if (paused || reduceMotion) {
      drawFrame(false);
      return () => ro?.disconnect();
    }

    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      if (!document.hidden && t - last >= 33) {
        last = t;
        drawFrame(true);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [isLight, paused, subtle]);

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

      {/* 缓动祥云丝带（纯 GPU translate3d） */}
      <svg
        className={`sheep-ambient-anim sheep-cloud-a absolute -top-4 right-0 w-[620px] h-[220px] ${
          isLight ? "text-[#c88d3a] opacity-[0.16]" : "text-[#e6c37a] opacity-[0.13]"
        }`}
        viewBox="0 0 620 220"
        fill="none"
      >
        <path
          d="M40 132 C110 132, 148 86, 224 86 C284 86, 314 118, 376 118 C438 118, 472 72, 548 72 C578 72, 602 82, 622 92"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
        <path
          d="M120 162 C192 162, 232 126, 306 126 C368 126, 404 152, 474 152 C532 152, 572 124, 622 124"
          stroke="currentColor"
          strokeWidth="0.9"
          strokeLinecap="round"
          strokeOpacity="0.68"
        />
      </svg>

      <svg
        className={`sheep-ambient-anim sheep-cloud-b absolute -bottom-6 left-[18%] w-[560px] h-[180px] ${
          isLight ? "text-[#b83b2f] opacity-[0.1]" : "text-[#56cbb1] opacity-[0.1]"
        }`}
        viewBox="0 0 560 180"
        fill="none"
      >
        <path
          d="M-10 118 C64 118, 108 82, 184 82 C252 82, 290 116, 362 116 C428 116, 474 84, 562 84"
          stroke="currentColor"
          strokeWidth="1.15"
          strokeLinecap="round"
        />
      </svg>

      {/* 动态粒子画布（星屑金萤 / 落梅流金） */}
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
    </div>
  );
}
