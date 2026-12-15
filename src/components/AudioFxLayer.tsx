/**
 * 黑胶皮肤音频律动层：与背景 SVG 同 viewBox / preserveAspectRatio 的
 * 内联 SVG 覆盖层，几何与背景频谱柱逐一对齐（同 slice 规则 = 像素级
 * 重合，无需换算）。数据来自 Rust FFT（fx.ts 桥），30Hz 事件 → rAF
 * 插值直接改 DOM，全程零 React 重渲染。
 *
 * 性能关键：所有逐帧更新走合成器路径——柱子/涟漪用 CSS transform
 * （scaleY/scale）而不是改几何属性（height/y/r 会触发 SVG 完整布局，
 * 60fps 下每秒 120+ 次布局重算，渲染进程的光栅缓存池会被持续撑大，
 * 实测是 300MB 工作集的主要来源）。静态几何按各柱最大高度铺满，
 * 运行时只压缩 scaleY；数值量化 + 变化阈值跳过无谓的样式写入。
 *
 * 三类元素：36 根频谱柱（真实频段）、节拍涟漪（低频 beat 触发）、
 * 盘心光晕（总能量呼吸）。暂停/无声时数据陈旧，柱子自动落回基线。
 */
import { useEffect, useRef } from "react";
import { getFxFrame, onFxFrame } from "../fx";
import { VINYL_BAR_DATA } from "../skins";
import { useStore } from "../store";

/** 与黑胶皮肤静态刻度柱共用同一份几何数据（x 与满格高度 1:1 对齐，绝不超出固定柱子区域） */
const BAR_X = VINYL_BAR_DATA.map(([x]) => x);
const BAR_MAX = VINYL_BAR_DATA.map(([, h]) => h);
const BAR_N = BAR_MAX.length;
/** 基线最小可见高度（px，viewBox 单位） */
const BAR_MIN = 8;
/** 数据陈旧阈值（ms）：超过即视为暂停/无声，目标值回落基线 */
const STALE_MS = 300;
const RIPPLE_N = 3;
/** 涟漪基础半径 → 最大半径的缩放倍数（185 × 3.02 ≈ 560） */
const RIPPLE_K = 3.02;

export default function AudioFxLayer() {
  const barsRef = useRef<(SVGRectElement | null)[]>([]);
  const glowRef = useRef<SVGCircleElement | null>(null);
  const rippleRefs = useRef<(SVGCircleElement | null)[]>([]);

  useEffect(() => {
    // 涟漪时序状态（秒；>2.2 视为已消亡）
    const ripples = Array.from({ length: RIPPLE_N }, () => 99);
    const disp = BAR_MAX.map((m) => BAR_MIN / m);
    let dispLevel = 0;
    // 上次写入值缓存：量化 + 阈值跳过，静止时零样式写入
    const lastBar = new Array<string>(BAR_N).fill("");
    let lastGlow = "";
    const lastRipple = new Array<string>(RIPPLE_N).fill("");
    let prev = performance.now();
    let raf = 0;
    let alive = true;

    const wake = () => {
      if (!alive || raf || document.hidden) return;
      // 让唤醒后的首帧立即绘制，随后对齐后端 30Hz FFT 节流至 ~30fps
      prev = performance.now() - 32;
      raf = requestAnimationFrame(loop);
    };

    const loop = (now: number) => {
      raf = 0;
      if (!alive || document.hidden) {
        prev = now;
        return;
      }
      const elapsedMs = now - prev;
      if (elapsedMs < 31) {
        raf = requestAnimationFrame(loop);
        return;
      }
      const dt = Math.min(0.1, elapsedMs / 1000);
      prev = now;
      const { frame, age } = getFxFrame();
      const live = age < STALE_MS;
      const k = 1 - Math.exp(-dt * 14);
      let anyActive = live;

      for (let i = 0; i < BAR_N; i++) {
        const band = live ? Math.max(0, Math.min(1, frame.bands[i] ?? 0)) : 0;
        const base = BAR_MIN / BAR_MAX[i];
        const target = Math.max(base, band);
        disp[i] += (target - disp[i]) * k;
        if (disp[i] - base > 0.004) anyActive = true;
        const el = barsRef.current[i];
        if (!el) continue;
        // 量化到 1/256 并严格钳制在 [base, 1]：使用原生 SVG transform="scale(1 q)" 绕局部底边 y=0 向上生长
        const q = Math.min(1, Math.max(base, Math.round(disp[i] * 256) / 256));
        const t = `scale(1 ${q.toFixed(3)})`;
        if (t !== lastBar[i]) {
          lastBar[i] = t;
          el.setAttribute("transform", t);
          const op = (0.2 + Math.min(0.5, q * 0.45)).toFixed(2);
          el.setAttribute("opacity", op);
        }
      }

      dispLevel += ((live ? frame.level : 0) - dispLevel) * k;
      if (dispLevel > 0.005) anyActive = true;
      const glow = glowRef.current;
      if (glow) {
        const q = (Math.round(dispLevel * 50) / 50).toFixed(2);
        if (q !== lastGlow) {
          lastGlow = q;
          glow.setAttribute("opacity", q);
        }
      }

      // 节拍涟漪：复用最老的一槽（限制触发密度，避免高频拍点糊成一片）
      if (live && frame.beat) {
        let oldest = 0;
        for (let i = 1; i < RIPPLE_N; i++)
          if (ripples[i] > ripples[oldest]) oldest = i;
        if (ripples[oldest] > 0.55) ripples[oldest] = 0;
      }
      for (let i = 0; i < RIPPLE_N; i++) {
        ripples[i] += dt;
        const el = rippleRefs.current[i];
        if (!el) continue;
        const life = ripples[i] / 2.2;
        if (life >= 1) {
          if (lastRipple[i] !== "h") {
            lastRipple[i] = "h";
            el.setAttribute("opacity", "0");
          }
          continue;
        }
        anyActive = true;
        const eased = 1 - Math.pow(1 - life, 2.2);
        const s = (Math.round(eased * 128) / 128).toFixed(3);
        const o = (0.085 * (1 - life)).toFixed(3);
        const t = `${s}|${o}`;
        if (t !== lastRipple[i]) {
          lastRipple[i] = t;
          el.setAttribute(
            "transform",
            `scale(${(1 + (RIPPLE_K - 1) * Number(s)).toFixed(3)})`
          );
          el.setAttribute("opacity", o);
        }
      }
      // 暂停/静音回落到基线后停止 60fps 空转，等恢复播放或窗口回到前台再唤醒
      if (anyActive) {
        raf = requestAnimationFrame(loop);
      }
    };

    const onVis = () => {
      if (!document.hidden) wake();
    };
    document.addEventListener("visibilitychange", onVis);
    // 监听播放状态变化 + 频谱帧到达：无论先开播后开律动还是先开律动后开播，均立即唤醒 rAF
    const unsub = useStore.subscribe((s, p) => {
      if (s.playing && !p.playing) wake();
    });
    const unFrame = onFxFrame(wake);
    wake();
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
      unsub();
      unFrame();
    };
  }, []);

  return (
    <svg
      className="absolute inset-0 w-full h-full"
      viewBox="0 0 1600 1000"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden
    >
      <defs>
        <linearGradient id="fx-bars" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#7c421d" stopOpacity=".85" />
          <stop offset="1" stopColor="#ffb066" stopOpacity=".95" />
        </linearGradient>
        <radialGradient id="fx-glow" cx=".5" cy=".5" r=".5">
          <stop offset="0" stopColor="#ffb066" stopOpacity=".32" />
          <stop offset="1" stopColor="#ffb066" stopOpacity="0" />
        </radialGradient>
        {/* 硬裁剪到背景静态刻度柱圆角矩形边界，确保极端帧或圆角缩放下零像素溢出 */}
        <clipPath id="fx-bars-clip">
          {BAR_X.map((x, i) => (
            <rect
              key={i}
              x={x}
              y={1000 - BAR_MAX[i]}
              width={22}
              height={BAR_MAX[i]}
              rx={4}
            />
          ))}
        </clipPath>
      </defs>
      {/* 总能量光晕（呼吸） */}
      <circle
        ref={glowRef}
        cx="1120"
        cy="500"
        r="520"
        fill="url(#fx-glow)"
        opacity="0"
      />
      {/* 节拍涟漪池：外层平移至黑胶盘心 (1120, 500)，内层原生 SVG scale 绕 (0,0) 同心外扩 */}
      <g transform="translate(1120 500)">
        {[0, 1, 2].map((i) => (
          <circle
            key={i}
            ref={(el) => {
              rippleRefs.current[i] = el;
            }}
            cx="0"
            cy="0"
            r="185"
            fill="none"
            stroke="#ffc98f"
            strokeWidth="2"
            opacity="0"
          />
        ))}
      </g>
      {/* 频谱柱：外层硬裁剪至背景静态刻度柱圆角矩形；内层平移至底边 y=1000，
          每柱在局部坐标 [-h, 0] 绘制并由原生 SVG transform="scale(1 q)" 严格自下而上生长 */}
      <g fill="url(#fx-bars)" clipPath="url(#fx-bars-clip)">
        <g transform="translate(0 1000)">
          {BAR_X.map((x, i) => (
            <rect
              key={i}
              ref={(el) => {
                barsRef.current[i] = el;
              }}
              x={x}
              y={-BAR_MAX[i]}
              width={22}
              height={BAR_MAX[i]}
              rx={4}
              opacity={0.2}
              transform={`scale(1 ${(BAR_MIN / BAR_MAX[i]).toFixed(3)})`}
            />
          ))}
        </g>
      </g>
    </svg>
  );
}
