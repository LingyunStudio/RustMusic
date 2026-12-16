import { useId } from "react";
import { useI18n } from "../../i18n";

/**
 * 丁未祥羊 · 专属矢量徽章与建筑级装饰件
 * 所有路径均为手工精密构建的几何与贝塞尔曲线，兼顾东方雅奢与高可读性。
 */

/** 品牌徽章：盘角祥羊玉佩（用于侧边栏品牌区与启动页） */
export function SheepLogo({
  size = 42,
  playing = false,
  theme = "dark",
}: {
  size?: number;
  playing?: boolean;
  theme?: "dark" | "light";
}) {
  const uid = useId().replace(/:/g, "");
  const isLight = theme === "light";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0 drop-shadow-[0_6px_16px_rgba(0,0,0,0.4)]"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${uid}-bg`} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          {isLight ? (
            <>
              <stop offset="0%" stopColor="#6c1317" />
              <stop offset="55%" stopColor="#4f0d11" />
              <stop offset="100%" stopColor="#38080c" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#172e40" />
              <stop offset="52%" stopColor="#0d1c29" />
              <stop offset="100%" stopColor="#071019" />
            </>
          )}
        </linearGradient>
        <linearGradient id={`${uid}-gold`} x1="14" y1="12" x2="52" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff8dc" />
          <stop offset="46%" stopColor="#f3d896" />
          <stop offset="100%" stopColor="#cc9b46" />
        </linearGradient>
        <linearGradient id={`${uid}-jade`} x1="16" y1="46" x2="48" y2="54" gradientUnits="userSpaceOnUse">
          {isLight ? (
            <>
              <stop offset="0%" stopColor="#f7cc7d" />
              <stop offset="50%" stopColor="#fff4d1" />
              <stop offset="100%" stopColor="#eda158" />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#52ccb3" />
              <stop offset="50%" stopColor="#9cf0d9" />
              <stop offset="100%" stopColor="#f0d084" />
            </>
          )}
        </linearGradient>
        <radialGradient id={`${uid}-glow`} cx="50%" cy="42%" r="48%">
          <stop
            offset="0%"
            stopColor={isLight ? "#f8d084" : "#58d0b6"}
            stopOpacity={isLight ? "0.28" : "0.26"}
          />
          <stop offset="100%" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* 圆角漆器贴片 + 双重鎏金发丝框 */}
      <rect x="2.5" y="2.5" width="59" height="59" rx="16" fill={`url(#${uid}-bg)`} />
      <rect x="2.5" y="2.5" width="59" height="59" rx="16" fill={`url(#${uid}-glow)`} />
      <rect
        x="3.2"
        y="3.2"
        width="57.6"
        height="57.6"
        rx="15.3"
        stroke={`url(#${uid}-gold)`}
        strokeWidth="1.25"
        strokeOpacity="0.7"
      />
      <rect
        x="6.2"
        y="6.2"
        width="51.6"
        height="51.6"
        rx="12.5"
        stroke={`url(#${uid}-gold)`}
        strokeWidth="0.65"
        strokeOpacity="0.32"
      />

      {/* 播放时缓慢旋转的星轨虚环 */}
      <g
        className={`sheep-ambient-anim ${playing ? "sheep-orbit-spin" : ""}`}
        style={{ transformOrigin: "32px 32px", animationDuration: "24s" }}
      >
        <circle
          cx="32"
          cy="32"
          r="22.5"
          stroke={`url(#${uid}-gold)`}
          strokeWidth="0.7"
          strokeDasharray="2 4.5"
          strokeOpacity="0.46"
        />
        <circle cx="32" cy="9.5" r="1.45" fill="#fff2cb" fillOpacity="0.92" />
        <circle cx="54.5" cy="32" r="1.05" fill={isLight ? "#fae6b5" : "#7ce4cc"} fillOpacity="0.78" />
      </g>

      {/* 远侧副角 */}
      <path
        d="M35.5 20.5 C38.8 15.2, 44.8 15.2, 45.6 19.6 C46 21.8, 44.3 23.4, 42.3 22.8"
        stroke={`url(#${uid}-gold)`}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeOpacity="0.68"
      />

      {/* 祥羊昂首侧面轮廓 */}
      <path
        d="M31.8 19.6 C35.8 19.4, 39.8 21.4, 43.2 24.4 L47.2 27.6 C48.4 28.6, 48.2 30.5, 46.8 31.3 L43.4 33 C40.5 34.4, 38.6 37.2, 37.2 40.6 C35.9 43.7, 32.6 45.2, 28.8 44.6 C26.2 44.2, 24.4 42.5, 24.4 40.2 C24.4 38.2, 26 36.8, 28.2 36.2"
        fill={`url(#${uid}-gold)`}
        fillOpacity="0.2"
        stroke={`url(#${uid}-gold)`}
        strokeWidth="2.05"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* 秀耳 */}
      <path
        d="M30.4 25.5 C27.2 25.2, 24.6 26.8, 23.8 29.1 C26.4 29.4, 28.8 28.4, 30.6 26.9"
        fill={`url(#${uid}-gold)`}
        fillOpacity="0.5"
      />

      {/* 主盘角（螺旋大羊角） */}
      <path
        d="M33.2 20.4 C31.6 14.5, 24.4 12.6, 18.8 16.4 C13.6 19.9, 12.7 27.8, 16.4 33.1 C19.4 37.3, 25.6 38.2, 29.1 34.8 C31.6 32.3, 31.4 28.4, 28.7 26.8 C26.7 25.6, 24.2 26.7, 24.2 28.9"
        stroke={`url(#${uid}-gold)`}
        strokeWidth="3.05"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M31.6 18.6 C29.5 14.9, 23.8 14.2, 19.6 17.4 C15.7 20.4, 14.9 26.6, 17.6 31.2"
        stroke="#fffbe8"
        strokeWidth="1"
        strokeLinecap="round"
        strokeOpacity="0.74"
        fill="none"
      />

      {/* 颌下云髯与星眸 */}
      <path
        d="M41.8 33.4 C41.1 36.5, 39.2 39.2, 36.2 41.2"
        stroke={`url(#${uid}-gold)`}
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeOpacity="0.86"
      />
      <path
        d="M37.4 26.1 Q39.5 25.1 41.2 26.5"
        stroke="#fff7da"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <circle cx="39.3" cy="26.3" r="0.95" fill="#fff7da" />

      {/* 底座祥云声波纹 */}
      <path
        d="M15.5 49.5 C20.5 46.8, 25.5 46.8, 32 49.5 C38.5 52.2, 43.5 52.2, 48.5 49.5"
        stroke={`url(#${uid}-jade)`}
        strokeWidth="1.85"
        strokeLinecap="round"
      />
      <path
        d="M21 53.5 C25 51.6, 28.6 51.6, 32 53.3 C35.4 55, 39 55, 43 53.2"
        stroke={`url(#${uid}-jade)`}
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeOpacity="0.72"
      />
    </svg>
  );
}

/** 丁未祥羊微型朱印 / 玉佩标识（用于页眉副标题旁） */
export function SheepSealBadge({
  zh = "丁未 · 祥羊",
  en = "YEAR OF THE RAM",
}: {
  zh?: string;
  en?: string;
}) {
  const { tr } = useI18n();
  return (
    <span className="sheep-seal select-none" aria-label={tr("丁未羊年限定主题", "Year of the Sheep Edition")}>
      <svg width="9" height="9" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path
          d="M6 0.6 L7.3 4.7 L11.4 6 L7.3 7.3 L6 11.4 L4.7 7.3 L0.6 6 L4.7 4.7 Z"
          fill="currentColor"
        />
      </svg>
      <span>{tr(zh, en)}</span>
    </span>
  );
}

/** 漆瓷主卡片四隅鎏金回纹包角（18px 精密线稿，零遮挡） */
export function SheepPanelCorners() {
  const cornerPath =
    "M2 16 V4.5 C2 3.1 3.1 2 4.5 2 H16 M5.5 12 V6.2 C5.5 5.8 5.8 5.5 6.2 5.5 H12";
  const cls =
    "pointer-events-none absolute w-[18px] h-[18px] text-[var(--sheep-gold)] opacity-55 z-[4]";
  return (
    <>
      <svg className={`${cls} top-2 left-2`} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d={cornerPath} stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
        <circle cx="15.2" cy="2" r="1" fill="currentColor" />
      </svg>
      <svg className={`${cls} top-2 right-2 -scale-x-100`} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d={cornerPath} stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
        <circle cx="15.2" cy="2" r="1" fill="currentColor" />
      </svg>
      <svg className={`${cls} bottom-2 left-2 -scale-y-100`} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d={cornerPath} stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
        <circle cx="15.2" cy="2" r="1" fill="currentColor" />
      </svg>
      <svg className={`${cls} bottom-2 right-2 -scale-x-100 -scale-y-100`} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d={cornerPath} stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
        <circle cx="15.2" cy="2" r="1" fill="currentColor" />
      </svg>
    </>
  );
}

/** 侧边栏外缘回纹细饰（严格位于边角安全区，不侵入文字区域） */
export function SheepSidebarFretwork({ collapsed = false }: { collapsed?: boolean }) {
  if (collapsed) return null;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      <svg
        className="absolute top-2.5 right-2.5 w-11 h-11 text-[var(--sheep-gold-bright)] opacity-32"
        viewBox="0 0 44 44"
        fill="none"
      >
        <path
          d="M12 2 H38 C40.2 2 42 3.8 42 6 V32 M22 6 H36 C37.1 6 38 6.9 38 8 V22 M28 10 H34 V16"
          stroke="currentColor"
          strokeWidth="1"
          strokeLinecap="round"
        />
      </svg>
      <svg
        className="absolute bottom-2 left-2.5 w-9 h-9 text-[var(--sheep-gold-bright)] opacity-24 -scale-x-100 -scale-y-100"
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
 * 视图页眉中右侧开阔天际区：天际跃云星羊浮雕纹饰
 * 精准落位于左侧标题与右侧视图切换按钮之间的留白天空带（lg/xl 自适应退让），
 * 零遮挡、零文字碰撞，同时清晰呈现盘角跃云祥羊与流云星轨意象。
 */
export function SheepHeaderCrest({
  theme = "dark",
  playing = false,
  offsetClass = "right-[272px] xl:right-[306px]",
}: {
  theme?: "dark" | "light";
  playing?: boolean;
  offsetClass?: string;
}) {
  const uid = useId().replace(/:/g, "");
  const isLight = theme === "light";

  return (
    <div
      className={`pointer-events-none absolute top-1 ${offsetClass} w-[300px] h-[106px] overflow-hidden hidden lg:block select-none z-0`}
      style={{
        maskImage:
          "linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.92) 14%, rgba(0,0,0,0.96) 84%, transparent 100%)",
        WebkitMaskImage:
          "linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.92) 14%, rgba(0,0,0,0.96) 84%, transparent 100%)",
      }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 320 112"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full"
      >
        <defs>
          <linearGradient id={`${uid}-stroke`} x1="48" y1="8" x2="278" y2="96" gradientUnits="userSpaceOnUse">
            {isLight ? (
              <>
                <stop offset="0%" stopColor="#c88d32" stopOpacity="0.34" />
                <stop offset="46%" stopColor="#b9781f" stopOpacity="0.72" />
                <stop offset="100%" stopColor="#b83228" stopOpacity="0.58" />
              </>
            ) : (
              <>
                <stop offset="0%" stopColor="#58cfb5" stopOpacity="0.32" />
                <stop offset="48%" stopColor="#efd089" stopOpacity="0.76" />
                <stop offset="100%" stopColor="#7ee5ce" stopOpacity="0.54" />
              </>
            )}
          </linearGradient>
          <radialGradient id={`${uid}-aura`} cx="54%" cy="46%" r="44%">
            <stop
              offset="0%"
              stopColor={isLight ? "#e5a349" : "#56cbb1"}
              stopOpacity={isLight ? "0.22" : "0.22"}
            />
            <stop offset="62%" stopColor={isLight ? "#cf5442" : "#e6c37a"} stopOpacity="0.08" />
            <stop offset="100%" stopColor="transparent" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* 柔和天穹光晕 */}
        <ellipse cx="168" cy="48" rx="116" ry="48" fill={`url(#${uid}-aura)`} />

        {/* 缓转浑天星轨 */}
        <g
          className={`sheep-ambient-anim ${playing ? "sheep-orbit-spin" : ""}`}
          style={{ transformOrigin: "172px 48px", animationDuration: "84s" }}
        >
          <circle
            cx="172"
            cy="48"
            r="43"
            stroke={`url(#${uid}-stroke)`}
            strokeWidth="0.85"
            strokeDasharray="2.5 5"
          />
          <circle
            cx="172"
            cy="48"
            r="32"
            stroke={`url(#${uid}-stroke)`}
            strokeWidth="0.6"
            strokeOpacity="0.56"
          />
          <circle cx="172" cy="5" r="1.5" fill={isLight ? "#c6892e" : "#fae6b5"} fillOpacity="0.85" />
          <circle cx="215" cy="48" r="1.2" fill={isLight ? "#c23a2c" : "#7ee5ce"} fillOpacity="0.8" />
        </g>

        {/* 飘动流云线稿 */}
        <g className="sheep-ambient-anim sheep-cloud-a">
          <path
            d="M46 84 C68 84, 80 71, 100 71 C116 71, 124 80, 140 80 C158 80, 168 68, 188 68 C205 68, 215 78, 236 78 C252 78, 262 71, 278 71"
            stroke={`url(#${uid}-stroke)`}
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeOpacity="0.7"
          />
          <path
            d="M84 93 C104 93, 118 85, 138 85 C154 85, 166 91, 184 91 C204 91, 218 83, 242 83"
            stroke={`url(#${uid}-stroke)`}
            strokeWidth="0.85"
            strokeLinecap="round"
            strokeOpacity="0.45"
          />
        </g>

        {/* 跃云瑞羊精细金丝剪影 */}
        <g transform="translate(128, 12) scale(0.98)">
          <path
            d="M36 22 C31 20, 26 22.5, 22.5 26.5 L18 29.2 C16.6 30.1, 16.9 32.1, 18.6 32.4 L24.2 33 C27.2 33.4, 29.5 36.2, 31 40.5 L25.5 52.5 C24.8 54, 26.2 55.3, 27.6 54.4 L36.5 47.2 C42.8 48.2, 50.2 46.8, 56.4 43.2 L65.5 55.2 C66.4 56.4, 68.3 55.8, 68 54.2 L65.6 41.2 C69.5 38.4, 72.2 34.4, 72.6 29.8 C72.9 26.5, 70.6 24.4, 67.8 25.4 C64.2 26.7, 58.6 26.8, 52.8 26.2 C46.4 25.6, 41.2 23.6, 36 22 Z"
            fill={`url(#${uid}-stroke)`}
            fillOpacity={isLight ? "0.22" : "0.18"}
            stroke={`url(#${uid}-stroke)`}
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M34.5 21.8 C36.2 14.2, 43.6 11.4, 49.4 14.8 C54.2 17.6, 54.8 24.4, 50.4 27.8 C47.3 30.2, 42.6 29.2, 41.6 25.8 C41 23.8, 42.8 22, 44.8 22.8"
            stroke={`url(#${uid}-stroke)`}
            strokeWidth="2.35"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M34.5 43.5 L39.2 56.4 M57.8 42.6 L73.2 49.8"
            stroke={`url(#${uid}-stroke)`}
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeOpacity="0.8"
          />
          <path
            d="M23.5 33.4 C22.4 36.2, 23.8 38.6, 26.2 39.8"
            stroke={`url(#${uid}-stroke)`}
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeOpacity="0.85"
          />
          <circle cx="34.5" cy="21.8" r="1.75" fill={isLight ? "#c6892e" : "#fff0c4"} fillOpacity="0.95" />
          <circle cx="49.4" cy="14.8" r="1.4" fill={isLight ? "#b8342a" : "#7ee5ce"} fillOpacity="0.92" />
          <circle cx="56.4" cy="43.2" r="1.45" fill={isLight ? "#c6892e" : "#fae6b5"} fillOpacity="0.82" />
        </g>

        {/* 星芒微烁 / 浅色梅枝金点 */}
        <g className="sheep-ambient-anim sheep-star-twinkle" style={{ animationDelay: "0s" }}>
          <path
            d="M96 24 L97.4 28.2 L101.6 29.6 L97.4 31 L96 35.2 L94.6 31 L90.4 29.6 L94.6 28.2 Z"
            fill={isLight ? "#c6892e" : "#fff1c7"}
            fillOpacity="0.88"
          />
        </g>
        <g className="sheep-ambient-anim sheep-star-twinkle" style={{ animationDelay: "-1.5s" }}>
          <path
            d="M238 20 L239.2 23.4 L242.6 24.6 L239.2 25.8 L238 29.2 L236.8 25.8 L233.4 24.6 L236.8 23.4 Z"
            fill={isLight ? "#c74435" : "#7ce4cc"}
            fillOpacity="0.85"
          />
        </g>
        <g className="sheep-ambient-anim sheep-star-twinkle" style={{ animationDelay: "-2.7s" }}>
          <circle cx="258" cy="52" r="1.8" fill={isLight ? "#d4983f" : "#fae6b5"} fillOpacity="0.78" />
        </g>
      </svg>
    </div>
  );
}

/** 底部播放条左右端盖祥云发丝纹 */
export function SheepPlayerFiligree() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[20px]" aria-hidden="true">
      <svg
        className="absolute left-0 bottom-0 w-24 h-12 text-[var(--sheep-gold)] opacity-[0.26]"
        viewBox="0 0 96 48"
        fill="none"
      >
        <path
          d="M-4 44 C10 44, 16 34, 28 34 C38 34, 42 40, 52 40 C62 40, 68 33, 80 33"
          stroke="currentColor"
          strokeWidth="1.15"
          strokeLinecap="round"
        />
        <path
          d="M4 47 C16 47, 22 40, 34 40 C42 40, 48 45, 58 45"
          stroke="currentColor"
          strokeWidth="0.75"
          strokeLinecap="round"
          strokeOpacity="0.65"
        />
      </svg>
      <svg
        className="absolute right-0 bottom-0 w-24 h-12 text-[var(--sheep-gold)] opacity-[0.26] -scale-x-100"
        viewBox="0 0 96 48"
        fill="none"
      >
        <path
          d="M-4 44 C10 44, 16 34, 28 34 C38 34, 42 40, 52 40 C62 40, 68 33, 80 33"
          stroke="currentColor"
          strokeWidth="1.15"
          strokeLinecap="round"
        />
        <path
          d="M4 47 C16 47, 22 40, 34 40 C42 40, 48 45, 58 45"
          stroke="currentColor"
          strokeWidth="0.75"
          strokeLinecap="round"
          strokeOpacity="0.65"
        />
      </svg>
    </div>
  );
}

/** 播放页右上天际极淡星羊意象水印（不干扰歌词阅读） */
export function SheepNowPlayingWatermark({ theme = "dark" }: { theme?: "dark" | "light" }) {
  const isLight = theme === "light";
  return (
    <svg
      className={`pointer-events-none absolute top-14 right-10 w-[260px] h-[160px] hidden xl:block select-none ${
        isLight ? "text-[#b67a28] opacity-[0.09]" : "text-[#e6c37a] opacity-[0.08]"
      }`}
      viewBox="0 0 260 160"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="155" cy="72" r="56" stroke="currentColor" strokeWidth="0.8" strokeDasharray="3 6" />
      <g transform="translate(105, 24) scale(1.18)">
        <path
          d="M36 22 C31 20, 26 22.5, 22.5 26.5 L18 29.2 C16.6 30.1, 16.9 32.1, 18.6 32.4 L24.2 33 C27.2 33.4, 29.5 36.2, 31 40.5 L25.5 52.5 C24.8 54, 26.2 55.3, 27.6 54.4 L36.5 47.2 C42.8 48.2, 50.2 46.8, 56.4 43.2 L65.5 55.2 C66.4 56.4, 68.3 55.8, 68 54.2 L65.6 41.2 C69.5 38.4, 72.2 34.4, 72.6 29.8 C72.9 26.5, 70.6 24.4, 67.8 25.4 C64.2 26.7, 58.6 26.8, 52.8 26.2 C46.4 25.6, 41.2 23.6, 36 22 Z"
          stroke="currentColor"
          strokeWidth="1.2"
          fill="currentColor"
          fillOpacity="0.14"
        />
        <path
          d="M34.5 21.8 C36.2 14.2, 43.6 11.4, 49.4 14.8 C54.2 17.6, 54.8 24.4, 50.4 27.8 C47.3 30.2, 42.6 29.2, 41.6 25.8"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </g>
      <path
        d="M24 126 C64 126, 86 106, 122 106 C152 106, 166 122, 196 122 C220 122, 236 110, 254 110"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
      />
    </svg>
  );
}
