import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import sheepHeroDark from "../../assets/themes/sheep/sheep-hero-dark.webp";
import sheepHeroLight from "../../assets/themes/sheep/sheep-hero-light.webp";

type Theme = "dark" | "light";

/** 正面双盘角羊纹。左右共用一半线稿，避免小尺寸下出现不对称的细线。 */
export function SheepLogo({
  size = 42,
  playing = false,
  theme = "dark",
}: {
  size?: number | string;
  playing?: boolean;
  theme?: Theme;
}) {
  const lacquer = theme === "light" ? "#921f1d" : "#0b3138";
  const gold = "#f4cd80";
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" className="shrink-0">
      <circle cx="50" cy="50" r="48" fill={lacquer} stroke={gold} strokeWidth="2" />
      <circle cx="50" cy="50" r="43.5" fill="none" stroke={gold} strokeWidth="1.4"
        strokeDasharray="1 4.06" className={playing ? "sheep-orbit-spin origin-center" : ""} />
      <path fill="#fff1c5" d="M50 27C33 27 28 44 35 55C40 63 38 72 50 76C62 72 60 63 65 55C72 44 67 27 50 27Z" />
      {[false, true].map((mirror) => (
        <g key={String(mirror)} transform={mirror ? "translate(100 0) scale(-1 1)" : undefined}>
          <path fill={gold} stroke={lacquer} strokeWidth="2" d="M49 27C32 5 4 26 13 47C20 63 39 54 32 42C30 38 24 39 23 44C27 41 30 48 25 48C18 48 18 35 28 34C38 33 39 46 36 48C45 44 46 36 49 27Z" />
          <path d="M42 31C31 16 12 29 18 42M27 19L28 28M18 23L23 30M13 31L20 34"
            fill="none" stroke={lacquer} strokeWidth="1.2" />
          <path d="M43 74Q31 72 32 63Q32 58 23 60Q28 59 30 63M36 60Q26 57 18 53Q22 65 34 65" stroke={gold} fill="none" strokeWidth="2" />
          <path fill={gold} d="M23 69Q15 66 15 58Q18 64 23 65Q26 66 29 73L37 79Q31 82 27 75Z" />
          <path fill={lacquer} d="M36 49Q45 47 46 56Q40 56 36 49M42 65Q48 63 50 69V72Z" />
        </g>
      ))}
      <path fill={gold} d="M50 11L55 19L50 25L45 19ZM43 76L50 79L57 76L50 88Z" />
      <path fill={theme === "light" ? "#ce3722" : "#0b8779"} d="M50 30Q60 38 50 47Q40 38 50 30" />
    </svg>
  );
}

export function SheepSealStamp({ char = "未", size = "sm" }: { char?: string; size?: "xs" | "sm" }) {
  const dim = size === "xs" ? "w-4 h-4 text-[11px]" : "w-5 h-5 text-[13px]";
  return (
    <span className={`sheep-chop ${dim} inline-flex items-center justify-center rounded-[3px] font-bold leading-none shrink-0`} aria-hidden="true">
      {char}
    </span>
  );
}

export function SheepSealBadge({ zh = "丁未限定", en = "Year of the Ram" }: { zh?: string; en?: string }) {
  const { tr } = useI18n();
  return <span className="sheep-seal">{tr(zh, en)}</span>;
}

/** 如意云头，沿用羊角内卷的轮廓。 */
export function SheepTransportWings({ playing = false }: { playing?: boolean }) {
  return (
    <svg width="30" height="18" viewBox="0 0 36 21" fill="none" aria-hidden="true"
      className={`sheep-cloud text-[var(--sheep-gold)] ${playing ? "" : "opacity-75"}`}>
      <path d="M1 11C9 13 11 6 17 7C21 -3 35 1 33 10C32 16 24 16 23 11C22 7 28 6 28 10M7 14C16 14 15 7 20 11C23 14 19 18 17 15M12 17Q17 21 24 17L33 17"
        stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** 五瓣梅。坐标原点在花心，便于在枝条、唱盘和进度条上复用。 */
export function PlumFlower({ transform }: { transform?: string }) {
  return (
    <g transform={transform}>
      <path
        d="M-5-7C-7-18 7-18 5-7C15-12 19 1 8 3C16 11 4 19 0 9C-4 19-16 11-8 3C-19 1-15-12-5-7Z"
        fill="currentColor" stroke="var(--sheep-petal-edge)" strokeWidth="1.4"
      />
      <path d="M0-8V0L8-2M5 7L0 0L-5 7M-8-2L0 0" fill="none" stroke="var(--sheep-petal-edge)" strokeWidth="1.7" />
      <circle r="3.3" fill="var(--sheep-petal-edge)" />
    </g>
  );
}

/** 枝从右侧探入，左侧留给导航名称。 */
export function SheepPlumBranch({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 148 76" aria-hidden="true" className={`sheep-plum-branch pointer-events-none ${className}`}>
      <g fill="var(--sheep-twig)">
        <path d="M148 47L127 46L99 35L74 39L41 27L16 29L3 25L17 27L42 24L72 34L99 30L126 39L148 36Z" />
        <path d="M111 37L91 49L73 52L49 67L26 69L49 64L72 48L89 46L101 35M127 43L118 18L101 7L121 16L134 41M53 30L42 13L22 6L44 11L58 30M74 38L62 17L80 35M96 48L81 69L90 49" />
        <path d="M120 43Q103 46 100 63Q116 57 120 43M56 31Q40 30 32 44Q48 43 56 31M94 31Q96 15 83 10Q84 24 94 31" />
      </g>
      <g fill="currentColor">
        <ellipse cx="21" cy="7" rx="6" ry="3.5" transform="rotate(28 21 7)" />
        <ellipse cx="27" cy="67" rx="6" ry="3.4" transform="rotate(-15 27 67)" />
        <circle cx="61" cy="16" r="4.5" /><circle cx="81" cy="68" r="4" />
        <circle cx="102" cy="8" r="4" />
      </g>
      <PlumFlower transform="translate(28 26) scale(.73)" />
      <PlumFlower transform="translate(125 27) rotate(-17) scale(.83)" />
      <PlumFlower transform="translate(65 53) rotate(20) scale(.9)" />
      <g className="sheep-plum-center" color="var(--sheep-petal-pale)">
        <PlumFlower transform="translate(91 34) rotate(12) scale(1.16)" />
      </g>
    </svg>
  );
}

export function SheepProgressFlower() {
  return (
    <svg viewBox="-17 -17 34 34" className="sheep-progress-flower" aria-hidden="true">
      <PlumFlower />
    </svg>
  );
}

export function SheepRuyiDivider({ className = "" }: { className?: string }) {
  return (
    <div className={`sheep-divider flex items-center justify-center gap-1.5 ${className}`} aria-hidden="true">
      <SheepTransportWings />
      <svg viewBox="-17 -17 34 34" width="15" height="15" className="sheep-plum" aria-hidden="true">
        <PlumFlower />
      </svg>
      <span className="-scale-x-100"><SheepTransportWings /></span>
    </div>
  );
}

export function SheepPanelCorners() {
  return (
    <div aria-hidden="true" className="absolute inset-[4px] z-[4] pointer-events-none text-[var(--sheep-gold)] opacity-70">
      {["top-0 left-0", "top-0 right-0 -scale-x-100", "bottom-0 left-0 -scale-y-100", "bottom-0 right-0 -scale-100"].map((pos) => (
        <svg key={pos} className={`absolute ${pos}`} width="18" height="18" viewBox="0 0 24 24" fill="none">
          <path d="M1 23V9H9V1H23M1 6V1H6V6H4M5 18V13H13V5H18" stroke="currentColor" />
        </svg>
      ))}
    </div>
  );
}

export function SheepSidebarOrnament({ collapsed }: { collapsed: boolean }) {
  return collapsed ? null : <div className="sheep-sidebar-landscape" aria-hidden="true" />;
}

export function SheepHeaderScenic({ className = "" }: { className?: string }) {
  const theme = useStore((s) => s.theme);
  return (
    <img src={theme === "light" ? sheepHeroLight : sheepHeroDark} alt="" draggable={false}
      className={`sheep-scenic pointer-events-none select-none object-contain ${className}`} />
  );
}

export function SheepPlayerFiligree() {
  return <div className="sheep-filigree absolute inset-0 pointer-events-none" aria-hidden="true" />;
}

export function SheepNowPlayingStageArt() {
  return (
    <>
      <div className="sheep-stage-landscape" aria-hidden="true" />
      <div className="sheep-stage-ram" aria-hidden="true">
        <SheepHeaderScenic className="block w-full" />
        <i className="sheep-glint" />
        <i className="sheep-glint" />
        <i className="sheep-glint" />
      </div>
    </>
  );
}

export function SheepEmptyMedallion({ theme }: { theme: Theme }) {
  return (
    <div className="flex items-center justify-center gap-2" aria-hidden="true">
      <SheepTransportWings />
      <SheepLogo size={84} theme={theme} />
      <span className="-scale-x-100"><SheepTransportWings /></span>
    </div>
  );
}
