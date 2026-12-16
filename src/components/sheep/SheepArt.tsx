import { useI18n } from "../../i18n";
import sheepEmblemDark from "../../assets/themes/sheep/sheep-emblem-dark.webp";
import sheepEmblemLight from "../../assets/themes/sheep/sheep-emblem-light.webp";
import sheepHeroDark from "../../assets/themes/sheep/sheep-hero-dark.webp";
import sheepHeroLight from "../../assets/themes/sheep/sheep-hero-light.webp";

export const SHEEP_ASSETS = {
  emblemDark: sheepEmblemDark,
  emblemLight: sheepEmblemLight,
  heroDark: sheepHeroDark,
  heroLight: sheepHeroLight,
} as const;

/**
 * 品牌徽章：极简鎏金盘角单色几何徽标（高清透明 WebP + 播放时极细星轨微转）
 */
export function SheepLogo({
  size = 42,
  playing = false,
  theme = "dark",
}: {
  size?: number;
  playing?: boolean;
  theme?: "dark" | "light";
}) {
  const isLight = theme === "light";
  const src = isLight ? sheepEmblemLight : sheepEmblemDark;

  return (
    <div
      className="relative shrink-0 flex items-center justify-center select-none"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <div
        className={`pointer-events-none absolute -inset-1 rounded-full transition-opacity duration-500 ${
          playing ? "opacity-80" : "opacity-35"
        }`}
        style={{
          background: isLight
            ? "radial-gradient(circle, rgba(246, 206, 128, 0.38) 0%, transparent 72%)"
            : "radial-gradient(circle, rgba(86, 203, 177, 0.32) 0%, rgba(230, 195, 122, 0.14) 48%, transparent 74%)",
        }}
      />
      <svg
        viewBox="0 0 64 64"
        fill="none"
        className={`pointer-events-none absolute -inset-[3px] w-[calc(100%+6px)] h-[calc(100%+6px)] sheep-ambient-anim ${
          playing ? "sheep-orbit-spin opacity-75" : "opacity-28"
        }`}
        style={{ animationDuration: "28s" }}
      >
        <circle
          cx="32"
          cy="32"
          r="30.2"
          stroke={isLight ? "#f4d084" : "#e6c37a"}
          strokeWidth="0.75"
          strokeDasharray="2 6"
        />
        <circle cx="32" cy="1.8" r="1.25" fill={isLight ? "#fff2ce" : "#7ee5ce"} />
      </svg>
      <img
        src={src}
        alt=""
        draggable={false}
        className="relative w-full h-full object-contain drop-shadow-[0_4px_12px_rgba(0,0,0,0.42)]"
      />
    </div>
  );
}

/** 篆印微型方章（「未」字朱印，克制利落） */
export function SheepSealStamp({
  char = "未",
  size = "sm",
}: {
  char?: string;
  size?: "xs" | "sm";
}) {
  const dim = size === "xs" ? "w-[16px] h-[16px] text-[9.5px]" : "w-[19px] h-[19px] text-[10.5px]";
  return (
    <span
      className={`sheep-chop ${dim} inline-flex items-center justify-center rounded-[4px] font-bold leading-none select-none shrink-0`}
      aria-hidden="true"
    >
      {char}
    </span>
  );
}

/** 丁未祥羊微型朱印 / 玉佩标识 */
export function SheepSealBadge({
  zh = "丁未限定",
  en = "YEAR OF THE RAM",
}: {
  zh?: string;
  en?: string;
}) {
  const { tr } = useI18n();
  return (
    <span
      className="sheep-seal select-none"
      aria-label={tr("丁未羊年限定主题", "Year of the Sheep Edition")}
    >
      <span className="w-[5px] h-[5px] rotate-45 bg-current opacity-90 shrink-0" aria-hidden="true" />
      <span>{tr(zh, en)}</span>
    </span>
  );
}

/** 极细渐变金丝分隔线（居中 4px 菱形微芒，替代繁复图标线） */
export function SheepRuyiDivider({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-2.5 px-2 ${className}`} aria-hidden="true">
      <div
        className="flex-1 h-px"
        style={{
          background:
            "linear-gradient(90deg, transparent 0%, var(--sheep-gold-soft) 100%)",
          opacity: 0.72,
        }}
      />
      <span
        className="w-[4.5px] h-[4.5px] rotate-45 shrink-0"
        style={{
          background: "var(--sheep-gold)",
          boxShadow: "0 0 6px var(--sheep-gold-soft)",
          opacity: 0.85,
        }}
      />
      <div
        className="flex-1 h-px"
        style={{
          background:
            "linear-gradient(270deg, transparent 0%, var(--sheep-gold-soft) 100%)",
          opacity: 0.72,
        }}
      />
    </div>
  );
}

/** 漆瓷主卡片极简建筑级 1px 细金包角（摒弃笨重多折勾线，追求精密硬件/宋瓷装裱感） */
export function SheepPanelCorners() {
  const cls =
    "pointer-events-none absolute w-[12px] h-[12px] text-[var(--sheep-gold)] opacity-48 z-[4]";
  return (
    <>
      <svg className={`${cls} top-2.5 left-2.5`} viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M1 10 V3 C1 1.9 1.9 1 3 1 H10" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
      <svg className={`${cls} top-2.5 right-2.5 -scale-x-100`} viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M1 10 V3 C1 1.9 1.9 1 3 1 H10" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
      <svg className={`${cls} bottom-2.5 left-2.5 -scale-y-100`} viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M1 10 V3 C1 1.9 1.9 1 3 1 H10" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
      <svg className={`${cls} bottom-2.5 right-2.5 -scale-x-100 -scale-y-100`} viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M1 10 V3 C1 1.9 1.9 1 3 1 H10" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
    </>
  );
}

/** 侧边栏极简细金边线装饰（克制纯净，零杂乱贴图） */
export function SheepSidebarOrnament({
  collapsed = false,
}: {
  collapsed?: boolean;
  theme?: "dark" | "light";
}) {
  if (collapsed) return null;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {/* 右缘纵贯高光金丝 */}
      <div
        className="absolute top-6 bottom-6 right-0 w-px opacity-35"
        style={{
          background:
            "linear-gradient(180deg, transparent 0%, var(--sheep-gold-bright) 24%, var(--sheep-gold-soft) 72%, transparent 100%)",
        }}
      />
    </div>
  );
}

/**
 * 视图页眉主景舞台：全新现代奢华极简祥羊艺术主画 + 雅致题跋 + 极细星轨光圈
 * - 暗色：流光青玉灵羊与金丝飘带
 * - 浅色：现代金箔剪纸瑞羊与极简红梅
 */
export function SheepHeaderScenic({
  theme = "dark",
  playing = false,
  compact = false,
  offsetClass = "right-[364px] xl:right-[376px]",
}: {
  theme?: "dark" | "light";
  playing?: boolean;
  compact?: boolean;
  offsetClass?: string;
}) {
  const { tr } = useI18n();
  const isLight = theme === "light";
  const heroSrc = isLight ? sheepHeroLight : sheepHeroDark;

  return (
    <div
      className={`pointer-events-none absolute top-[5px] ${offsetClass} ${
        compact ? "w-[220px] h-[88px]" : "w-[320px] min-[1180px]:w-[368px] h-[94px]"
      } overflow-visible hidden lg:flex items-center justify-end select-none z-0`}
      aria-hidden="true"
    >
      {/* 柔和氛围背光 */}
      <div
        className="absolute right-1 top-0 w-[210px] h-[88px] rounded-full blur-2xl"
        style={{
          background: isLight
            ? "radial-gradient(ellipse at center, rgba(232, 174, 84, 0.24) 0%, rgba(196, 68, 56, 0.05) 55%, transparent 78%)"
            : "radial-gradient(ellipse at center, rgba(78, 212, 184, 0.24) 0%, rgba(230, 195, 122, 0.1) 55%, transparent 78%)",
        }}
      />

      {/* 诗意题跋 */}
      {!compact && (
        <div className="hidden min-[1180px]:flex flex-col items-end mr-3 mt-1 opacity-90">
          <div className="flex items-center gap-1.5">
            <span
              className="sheep-serif text-[14px] font-semibold tracking-[0.24em] whitespace-nowrap"
              style={{
                color: isLight ? "rgba(132, 50, 26, 0.88)" : "rgba(248, 224, 168, 0.92)",
              }}
            >
              {tr("祥羊献瑞", "AUSPICIOUS RAM")}
            </span>
            <SheepSealStamp char="未" size="xs" />
          </div>
          <span
            className="text-[9.5px] tracking-[0.2em] mt-0.5 whitespace-nowrap"
            style={{
              color: isLight ? "rgba(146, 98, 52, 0.74)" : "rgba(142, 224, 204, 0.68)",
            }}
          >
            {tr("三阳开泰 · 雅乐清音", "DING-WEI · HI-FI")}
          </span>
        </div>
      )}

      {/* 极细星轨光圈 + 全新现代极简祥羊主画 */}
      <div className="relative w-[156px] h-[92px] shrink-0 flex items-center justify-center">
        <svg
          viewBox="0 0 156 96"
          fill="none"
          className="absolute inset-0 w-full h-full overflow-visible"
        >
          <g
            className={`sheep-ambient-anim ${playing ? "sheep-orbit-spin" : ""}`}
            style={{ transformOrigin: "78px 48px", animationDuration: "90s" }}
          >
            <circle
              cx="78"
              cy="48"
              r="42"
              stroke={isLight ? "rgba(198, 145, 58, 0.28)" : "rgba(230, 195, 122, 0.28)"}
              strokeWidth="0.65"
              strokeDasharray="1.8 5.5"
            />
            <circle cx="78" cy="6" r="1.25" fill={isLight ? "#c6892e" : "#fae6b5"} />
          </g>
        </svg>

        <img
          src={heroSrc}
          alt=""
          draggable={false}
          className={`sheep-ambient-anim sheep-float-gentle relative ${
            compact ? "w-[132px] max-h-[82px]" : "w-[152px] max-h-[90px]"
          } h-auto object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.18)]`}
        />
      </div>
    </div>
  );
}

/** 底部播放条极简鎏金高光底边（去除繁琐卷曲线，仅保留建筑级对称光带） */
export function SheepPlayerFiligree() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[20px]" aria-hidden="true">
      <div
        className="absolute bottom-0 left-[22%] right-[22%] h-px opacity-45"
        style={{
          background:
            "linear-gradient(90deg, transparent 0%, var(--sheep-gold) 50%, transparent 100%)",
        }}
      />
    </div>
  );
}

/** 播放条中央星仪主钮两侧极简渐变细金丝与微光珠（干练奢华，零杂乱钩线） */
export function SheepTransportWings({ playing = false }: { playing?: boolean }) {
  return (
    <div
      className={`pointer-events-none flex items-center gap-1.5 shrink-0 transition-opacity duration-300 ${
        playing ? "opacity-85" : "opacity-35"
      }`}
      aria-hidden="true"
    >
      <div
        className="w-4 h-px"
        style={{
          background: "linear-gradient(90deg, transparent 0%, var(--sheep-gold) 100%)",
        }}
      />
      <span
        className={`w-[3.5px] h-[3.5px] rotate-45 bg-[var(--sheep-gold-bright)] ${
          playing ? "sheep-ambient-anim sheep-star-twinkle" : ""
        }`}
      />
    </div>
  );
}

/** 播放页右上天际艺术远景层（全新空灵青玉灵羊 / 金箔瑞羊 + 极简 1px 雅阁细角） */
export function SheepNowPlayingStageArt({ theme = "dark" }: { theme?: "dark" | "light" }) {
  const isLight = theme === "light";
  const heroSrc = isLight ? sheepHeroLight : sheepHeroDark;

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden select-none" aria-hidden="true">
      <div
        className="absolute top-12 right-8 w-[340px] xl:w-[420px] h-[250px] hidden lg:block"
        style={{
          maskImage:
            "radial-gradient(ellipse 84% 78% at 58% 46%, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.52) 56%, transparent 94%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 84% 78% at 58% 46%, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.52) 56%, transparent 94%)",
        }}
      >
        <img
          src={heroSrc}
          alt=""
          draggable={false}
          className={`sheep-float-gentle w-full h-full object-contain ${
            isLight ? "opacity-[0.34]" : "opacity-[0.32]"
          }`}
        />
      </div>

      {/* 极简 1px 雅阁角线 */}
      <svg className="absolute top-5 left-5 w-4 h-4 text-[var(--sheep-gold)] opacity-35" viewBox="0 0 16 16" fill="none">
        <path d="M1 13 V3.5 C1 2.1 2.1 1 3.5 1 H13" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
      <svg className="absolute bottom-[98px] left-5 w-4 h-4 text-[var(--sheep-gold)] opacity-30 -scale-y-100" viewBox="0 0 16 16" fill="none">
        <path d="M1 13 V3.5 C1 2.1 2.1 1 3.5 1 H13" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
      <svg className="absolute bottom-[98px] right-5 w-4 h-4 text-[var(--sheep-gold)] opacity-30 -scale-x-100 -scale-y-100" viewBox="0 0 16 16" fill="none">
        <path d="M1 13 V3.5 C1 2.1 2.1 1 3.5 1 H13" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
    </div>
  );
}

/** 曲目列表空态：极简鎏金盘角玉佩星环 */
export function SheepEmptyMedallion({ theme = "dark" }: { theme?: "dark" | "light" }) {
  const isLight = theme === "light";
  return (
    <div className="relative flex items-center justify-center w-[112px] h-[112px] select-none" aria-hidden="true">
      <div
        className="absolute -inset-6 rounded-full blur-xl opacity-45"
        style={{
          background: isLight
            ? "radial-gradient(circle, rgba(212, 150, 56, 0.34) 0%, transparent 70%)"
            : "radial-gradient(circle, rgba(86, 203, 177, 0.28) 0%, rgba(230, 195, 122, 0.14) 50%, transparent 72%)",
        }}
      />
      <svg
        viewBox="0 0 112 112"
        fill="none"
        className="absolute inset-0 w-full h-full sheep-ambient-anim sheep-orbit-spin opacity-55"
        style={{ animationDuration: "54s" }}
      >
        <circle cx="56" cy="56" r="52" stroke="var(--sheep-gold)" strokeWidth="0.8" strokeDasharray="2.5 6" />
        <circle cx="56" cy="4" r="1.6" fill="var(--sheep-gold-bright)" />
      </svg>
      <SheepLogo size={78} playing={false} theme={theme} />
    </div>
  );
}
