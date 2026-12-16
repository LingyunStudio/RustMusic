import { useI18n } from "../../i18n";
import sheepEmblemDark from "../../assets/themes/sheep/sheep-emblem-dark.webp";
import sheepEmblemLight from "../../assets/themes/sheep/sheep-emblem-light.webp";
import sheepHeroDark from "../../assets/themes/sheep/sheep-hero-dark.webp";
import sheepHeroLight from "../../assets/themes/sheep/sheep-hero-light.webp";
import sheepFiligreeGold from "../../assets/themes/sheep/sheep-filigree-gold.webp";

export const SHEEP_ASSETS = {
  emblemDark: sheepEmblemDark,
  emblemLight: sheepEmblemLight,
  heroDark: sheepHeroDark,
  heroLight: sheepHeroLight,
  filigreeGold: sheepFiligreeGold,
} as const;

/**
 * 品牌徽章：鎏金盘角祥羊珐琅玉佩（高清透明 WebP + 播放时星轨缓转光环）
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
      {/* 柔和背光：播放时轻柔呼吸 */}
      <div
        className={`pointer-events-none absolute -inset-1 rounded-full transition-opacity duration-500 ${
          playing ? "opacity-85" : "opacity-45"
        }`}
        style={{
          background: isLight
            ? "radial-gradient(circle, rgba(246, 206, 128, 0.42) 0%, transparent 72%)"
            : "radial-gradient(circle, rgba(86, 203, 177, 0.34) 0%, rgba(230, 195, 122, 0.16) 45%, transparent 74%)",
        }}
      />
      {/* 播放时外圈微光虚线星轨缓转 */}
      <svg
        viewBox="0 0 64 64"
        fill="none"
        className={`pointer-events-none absolute -inset-[3px] w-[calc(100%+6px)] h-[calc(100%+6px)] sheep-ambient-anim ${
          playing ? "sheep-orbit-spin opacity-80" : "opacity-35"
        }`}
        style={{ animationDuration: "26s" }}
      >
        <circle
          cx="32"
          cy="32"
          r="30"
          stroke={isLight ? "#f4d084" : "#e6c37a"}
          strokeWidth="0.9"
          strokeDasharray="2.5 5.5"
        />
        <circle cx="32" cy="2" r="1.4" fill={isLight ? "#fff2ce" : "#7ee5ce"} />
      </svg>
      <img
        src={src}
        alt=""
        draggable={false}
        className="relative w-full h-full object-contain drop-shadow-[0_4px_12px_rgba(0,0,0,0.45)]"
      />
    </div>
  );
}

/** 篆印微型方章（「未」字朱印 / 鎏金印，用于品牌铭牌与题跋落款） */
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

/** 丁未祥羊微型朱印 / 玉佩标识（用于页眉副标题旁） */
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
      <svg width="9" height="9" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M6 0.5 L7.4 4.6 L11.5 6 L7.4 7.4 L6 11.5 L4.6 7.4 L0.5 6 L4.6 4.6 Z"
          fill="currentColor"
        />
      </svg>
      <span>{tr(zh, en)}</span>
    </span>
  );
}

/** 如意结鎏金分隔线（用于侧栏与卡片分区） */
export function SheepRuyiDivider({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-2 px-2 ${className}`} aria-hidden="true">
      <div
        className="flex-1 h-px"
        style={{
          background:
            "linear-gradient(90deg, transparent 0%, var(--sheep-gold-soft) 75%, var(--sheep-gold) 100%)",
          opacity: 0.65,
        }}
      />
      <svg width="10" height="10" viewBox="0 0 12 12" fill="none" className="text-[var(--sheep-gold)] opacity-75 shrink-0">
        <path
          d="M6 1 L10.5 6 L6 11 L1.5 6 Z"
          stroke="currentColor"
          strokeWidth="1.1"
          fill="currentColor"
          fillOpacity="0.22"
        />
        <circle cx="6" cy="6" r="1.4" fill="currentColor" />
      </svg>
      <div
        className="flex-1 h-px"
        style={{
          background:
            "linear-gradient(270deg, transparent 0%, var(--sheep-gold-soft) 75%, var(--sheep-gold) 100%)",
          opacity: 0.65,
        }}
      />
    </div>
  );
}

/** 漆瓷主卡片四隅如意回纹鎏金包角 + 顶缘云纹中饰 */
export function SheepPanelCorners() {
  const cornerPath =
    "M2 18 V5 C2 3.3 3.3 2 5 2 H18 M5.5 13.5 V6.4 C5.5 5.9 5.9 5.5 6.4 5.5 H13.5 M9 9 H11.5 V11.5";
  const cls =
    "pointer-events-none absolute w-[20px] h-[20px] text-[var(--sheep-gold)] opacity-60 z-[4]";
  return (
    <>
      <svg className={`${cls} top-2 left-2`} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d={cornerPath} stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="17.2" cy="2" r="1" fill="currentColor" />
      </svg>
      <svg className={`${cls} top-2 right-2 -scale-x-100`} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d={cornerPath} stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="17.2" cy="2" r="1" fill="currentColor" />
      </svg>
      <svg className={`${cls} bottom-2 left-2 -scale-y-100`} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d={cornerPath} stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="17.2" cy="2" r="1" fill="currentColor" />
      </svg>
      <svg className={`${cls} bottom-2 right-2 -scale-x-100 -scale-y-100`} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d={cornerPath} stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="17.2" cy="2" r="1" fill="currentColor" />
      </svg>
      {/* 顶缘居中极细如意菱饰 */}
      <svg
        className="pointer-events-none absolute top-[1px] left-1/2 -translate-x-1/2 w-[92px] h-[9px] text-[var(--sheep-gold)] opacity-65 z-[4]"
        viewBox="0 0 92 9"
        fill="none"
        aria-hidden="true"
      >
        <path d="M2 4.5 H36 M56 4.5 H90" stroke="currentColor" strokeWidth="0.7" strokeOpacity="0.5" />
        <path d="M46 1 L50.5 4.5 L46 8 L41.5 4.5 Z" stroke="currentColor" strokeWidth="0.9" fill="currentColor" fillOpacity="0.3" />
        <circle cx="38" cy="4.5" r="1" fill="currentColor" />
        <circle cx="54" cy="4.5" r="1" fill="currentColor" />
      </svg>
    </>
  );
}

/**
 * 侧边栏漆器暗纹装饰层：
 * 1. 细腻回纹角花（严格在边缘留白处）
 * 2. 底部淡雅描金跃羊织锦暗纹（低透明度 + 向上羽化遮罩，确保歌单文字 100% 锐利清晰）
 */
export function SheepSidebarOrnament({
  collapsed = false,
  theme = "dark",
}: {
  collapsed?: boolean;
  theme?: "dark" | "light";
}) {
  if (collapsed) return null;
  const isLight = theme === "light";

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {/* 右上角回纹细框 */}
      <svg
        className="absolute top-2.5 right-2.5 w-11 h-11 text-[var(--sheep-gold-bright)] opacity-35"
        viewBox="0 0 44 44"
        fill="none"
      >
        <path
          d="M10 2 H38 C40.2 2 42 3.8 42 6 V34 M20 6 H36 C37.1 6 38 6.9 38 8 V24 M28 10 H34 V16"
          stroke="currentColor"
          strokeWidth="1"
          strokeLinecap="round"
        />
      </svg>
      {/* 底部漆面描金跃羊织锦暗纹（严格位于歌单下方留白与底栏之间，柔和羽化绝不抢字） */}
      <div
        className="absolute left-0 right-0 bottom-10 h-[156px] overflow-hidden"
        style={{
          maskImage:
            "linear-gradient(180deg, transparent 0%, rgba(0,0,0,0.48) 38%, rgba(0,0,0,0.92) 78%, rgba(0,0,0,0.22) 100%)",
          WebkitMaskImage:
            "linear-gradient(180deg, transparent 0%, rgba(0,0,0,0.48) 38%, rgba(0,0,0,0.92) 78%, rgba(0,0,0,0.22) 100%)",
        }}
      >
        <img
          src={sheepFiligreeGold}
          alt=""
          draggable={false}
          className={`absolute -left-4 bottom-0 w-[238px] max-w-none select-none ${
            isLight ? "opacity-[0.22]" : "opacity-[0.16]"
          }`}
          style={{ filter: isLight ? "brightness(1.06)" : "brightness(0.98)" }}
        />
      </div>
      {/* 左下角微细回纹 */}
      <svg
        className="absolute bottom-2 left-2.5 w-9 h-9 text-[var(--sheep-gold-bright)] opacity-28 -scale-x-100 -scale-y-100"
        viewBox="0 0 44 44"
        fill="none"
      >
        <path
          d="M14 2 H38 C40.2 2 42 3.8 42 6 V30 M24 6 H36 C37.1 6 38 6.9 38 8 V20"
          stroke="currentColor"
          strokeWidth="1"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}

/**
 * 视图页眉主景舞台：高精定制祥羊工笔/漆画原画 + 诗意题跋 + 动效星轨流云
 * - 暗色：玄夜螺钿青玉描金跃羊 + 星轨微转 + 四芒星烁
 * - 浅色：宣纸工笔红梅金羊 + 淡金流云 + 轻暖晨曦光晕
 * 通过精准右偏与羽化退让，确保与左侧标题、右侧功能钮零碰撞。
 */
export function SheepHeaderScenic({
  theme = "dark",
  playing = false,
  compact = false,
  offsetClass = "right-[358px] xl:right-[374px]",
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
      className={`pointer-events-none absolute top-[6px] ${offsetClass} ${
        compact ? "w-[220px] h-[88px]" : "w-[310px] min-[1180px]:w-[348px] h-[92px]"
      } overflow-visible hidden lg:flex items-center justify-end select-none z-0`}
      aria-hidden="true"
    >
      {/* 柔和氛围背光 */}
      <div
        className="absolute right-2 top-0 w-[210px] h-[88px] rounded-full blur-2xl"
        style={{
          background: isLight
            ? "radial-gradient(ellipse at center, rgba(232, 174, 84, 0.22) 0%, rgba(196, 68, 56, 0.06) 55%, transparent 78%)"
            : "radial-gradient(ellipse at center, rgba(78, 198, 172, 0.22) 0%, rgba(230, 195, 122, 0.1) 55%, transparent 78%)",
        }}
      />

      {/* 诗意题跋（留白充足时清晰呈现，零重叠） */}
      {!compact && (
        <div className="hidden min-[1180px]:flex flex-col items-end mr-2.5 mt-1 opacity-90">
          <div className="flex items-center gap-1.5">
            <span
              className="sheep-serif text-[14px] font-semibold tracking-[0.24em] whitespace-nowrap"
              style={{
                color: isLight ? "rgba(132, 50, 26, 0.88)" : "rgba(248, 224, 168, 0.9)",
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

      {/* 旋转浑天星轨光圈 + 高精透明祥羊原画（严格约束在 90px 高天际安全带内） */}
      <div className="relative w-[138px] h-[90px] shrink-0 flex items-center justify-center">
        <svg
          viewBox="0 0 144 96"
          fill="none"
          className="absolute inset-0 w-full h-full overflow-visible"
        >
          <g
            className={`sheep-ambient-anim ${playing ? "sheep-orbit-spin" : ""}`}
            style={{ transformOrigin: "72px 48px", animationDuration: "86s" }}
          >
            <circle
              cx="72"
              cy="48"
              r="42"
              stroke={isLight ? "rgba(198, 145, 58, 0.34)" : "rgba(230, 195, 122, 0.36)"}
              strokeWidth="0.85"
              strokeDasharray="2.5 5"
            />
            <circle
              cx="72"
              cy="48"
              r="32"
              stroke={isLight ? "rgba(184, 52, 42, 0.16)" : "rgba(86, 203, 177, 0.24)"}
              strokeWidth="0.6"
            />
            <circle cx="72" cy="6" r="1.5" fill={isLight ? "#c6892e" : "#fae6b5"} />
            <circle cx="114" cy="48" r="1.2" fill={isLight ? "#c53f32" : "#7ee5ce"} />
          </g>
          <g className="sheep-ambient-anim sheep-star-twinkle">
            <path
              d="M12 18 L13.2 21.4 L16.6 22.6 L13.2 23.8 L12 27.2 L10.8 23.8 L7.4 22.6 L10.8 21.4 Z"
              fill={isLight ? "#c6892e" : "#fff1c7"}
              fillOpacity="0.85"
            />
          </g>
          <g className="sheep-ambient-anim sheep-star-twinkle" style={{ animationDelay: "-1.8s" }}>
            <path
              d="M132 14 L133 17 L136 18 L133 19 L132 22 L131 19 L128 18 L131 17 Z"
              fill={isLight ? "#c23b2f" : "#7ce4cc"}
              fillOpacity="0.82"
            />
          </g>
        </svg>

        <img
          src={heroSrc}
          alt=""
          draggable={false}
          className={`sheep-ambient-anim sheep-float-gentle relative ${
            compact ? "w-[120px] max-h-[82px]" : "w-[134px] max-h-[88px]"
          } h-auto object-contain drop-shadow-[0_4px_12px_rgba(0,0,0,0.2)]`}
        />
      </div>
    </div>
  );
}

/** 底部播放条左右端盖祥云回纹雕饰 */
export function SheepPlayerFiligree() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[20px]" aria-hidden="true">
      {/* 左下流云与回纹 */}
      <svg
        className="absolute left-0 bottom-0 w-28 h-12 text-[var(--sheep-gold)] opacity-[0.28]"
        viewBox="0 0 112 48"
        fill="none"
      >
        <path
          d="M-4 44 C12 44, 18 33, 32 33 C42 33, 47 40, 58 40 C69 40, 76 32, 92 32"
          stroke="currentColor"
          strokeWidth="1.15"
          strokeLinecap="round"
        />
        <path
          d="M4 47 C18 47, 25 40, 38 40 C47 40, 54 45, 68 45"
          stroke="currentColor"
          strokeWidth="0.75"
          strokeLinecap="round"
          strokeOpacity="0.65"
        />
      </svg>
      {/* 右下流云与回纹 */}
      <svg
        className="absolute right-0 bottom-0 w-28 h-12 text-[var(--sheep-gold)] opacity-[0.28] -scale-x-100"
        viewBox="0 0 112 48"
        fill="none"
      >
        <path
          d="M-4 44 C12 44, 18 33, 32 33 C42 33, 47 40, 58 40 C69 40, 76 32, 92 32"
          stroke="currentColor"
          strokeWidth="1.15"
          strokeLinecap="round"
        />
        <path
          d="M4 47 C18 47, 25 40, 38 40 C47 40, 54 45, 68 45"
          stroke="currentColor"
          strokeWidth="0.75"
          strokeLinecap="round"
          strokeOpacity="0.65"
        />
      </svg>
      {/* 顶缘四隅小金角点 */}
      <svg
        className="absolute top-1.5 left-2 w-3 h-3 text-[var(--sheep-gold)] opacity-45"
        viewBox="0 0 12 12"
        fill="none"
      >
        <path d="M1 9 V3 C1 1.9 1.9 1 3 1 H9" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
      <svg
        className="absolute top-1.5 right-2 w-3 h-3 text-[var(--sheep-gold)] opacity-45 -scale-x-100"
        viewBox="0 0 12 12"
        fill="none"
      >
        <path d="M1 9 V3 C1 1.9 1.9 1 3 1 H9" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
    </div>
  );
}

/** 播放条中央星仪主钮两侧流云护翼（精致平衡，提升核心仪式感） */
export function SheepTransportWings({ playing = false }: { playing?: boolean }) {
  return (
    <>
      <svg
        width="16"
        height="14"
        viewBox="0 0 16 14"
        fill="none"
        className={`pointer-events-none shrink-0 text-[var(--sheep-gold)] transition-opacity duration-300 ${
          playing ? "opacity-85" : "opacity-40"
        }`}
        aria-hidden="true"
      >
        <path
          d="M15 7 C11.5 7, 10.5 3.5, 7 3.5 C4.5 3.5, 3.2 5.4, 3.8 7 C4.4 8.6, 6.4 8.6, 7.2 7.4"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinecap="round"
        />
        <circle cx="1.8" cy="7" r="1.1" fill="currentColor" className={playing ? "sheep-ambient-anim sheep-star-twinkle" : ""} />
      </svg>
    </>
  );
}

/** 播放页右上天际高精艺术景深层（含淡入原画与四隅雅阁回纹框） */
export function SheepNowPlayingStageArt({ theme = "dark" }: { theme?: "dark" | "light" }) {
  const isLight = theme === "light";
  const heroSrc = isLight ? sheepHeroLight : sheepHeroDark;

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden select-none" aria-hidden="true">
      {/* 右上角诗意祥羊画卷远景（柔和透明度与渐变退隐，绝不干扰歌词阅读） */}
      <div
        className="absolute top-12 right-6 w-[360px] xl:w-[440px] h-[270px] hidden lg:block"
        style={{
          maskImage:
            "radial-gradient(ellipse 84% 78% at 62% 46%, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.5) 56%, transparent 94%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 84% 78% at 62% 46%, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.5) 56%, transparent 94%)",
        }}
      >
        <img
          src={heroSrc}
          alt=""
          draggable={false}
          className={`sheep-float-gentle w-full h-full object-contain ${
            isLight ? "opacity-[0.28]" : "opacity-[0.26]"
          }`}
        />
      </div>

      {/* 全屏雅阁四隅极细回纹框线 */}
      <svg
        className="absolute top-5 left-5 w-7 h-7 text-[var(--sheep-gold)] opacity-35"
        viewBox="0 0 28 28"
        fill="none"
      >
        <path d="M2 24 V6 C2 3.8 3.8 2 6 2 H24 M7 17 V7 H17" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
      <svg
        className="absolute bottom-[98px] left-5 w-7 h-7 text-[var(--sheep-gold)] opacity-30 -scale-y-100"
        viewBox="0 0 28 28"
        fill="none"
      >
        <path d="M2 24 V6 C2 3.8 3.8 2 6 2 H24 M7 17 V7 H17" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
      <svg
        className="absolute bottom-[98px] right-5 w-7 h-7 text-[var(--sheep-gold)] opacity-30 -scale-x-100 -scale-y-100"
        viewBox="0 0 28 28"
        fill="none"
      >
        <path d="M2 24 V6 C2 3.8 3.8 2 6 2 H24 M7 17 V7 H17" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
      </svg>
    </div>
  );
}

/** 曲目列表空态：祥羊玉佩星环居中插画 */
export function SheepEmptyMedallion({ theme = "dark" }: { theme?: "dark" | "light" }) {
  const isLight = theme === "light";
  return (
    <div className="relative flex items-center justify-center w-[112px] h-[112px] select-none" aria-hidden="true">
      <div
        className="absolute -inset-6 rounded-full blur-xl opacity-50"
        style={{
          background: isLight
            ? "radial-gradient(circle, rgba(212, 150, 56, 0.34) 0%, transparent 70%)"
            : "radial-gradient(circle, rgba(86, 203, 177, 0.28) 0%, rgba(230, 195, 122, 0.14) 50%, transparent 72%)",
        }}
      />
      <svg
        viewBox="0 0 112 112"
        fill="none"
        className="absolute inset-0 w-full h-full sheep-ambient-anim sheep-orbit-spin opacity-60"
        style={{ animationDuration: "54s" }}
      >
        <circle cx="56" cy="56" r="52" stroke="var(--sheep-gold)" strokeWidth="0.9" strokeDasharray="3 6" />
        <circle cx="56" cy="4" r="1.8" fill="var(--sheep-gold-bright)" />
        <circle cx="108" cy="56" r="1.4" fill="var(--sheep-jade)" />
      </svg>
      <SheepLogo size={78} playing={false} theme={theme} />
    </div>
  );
}
