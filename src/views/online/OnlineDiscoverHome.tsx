import { Cloud, History, Loader2, Shuffle } from "lucide-react";
import { useI18n } from "../../i18n";
import type { Source } from "../../utils/online";
import type { ToplistBrief } from "./mappers";

export function OnlineDiscoverHome({
  source,
  sourceName,
  neteaseLoggedIn,
  recLoading,
  toplists,
  searchHistory,
  onLoadRandom,
  onLoadDaily,
  onLoadFm,
  onLoadToplist,
  onPickHistory,
}: {
  source: Source;
  sourceName: string;
  neteaseLoggedIn: boolean;
  recLoading: boolean;
  toplists: ToplistBrief[];
  searchHistory: string[];
  onLoadRandom: () => void;
  onLoadDaily: () => void;
  onLoadFm: () => void;
  onLoadToplist: (t: ToplistBrief) => void;
  onPickHistory: (kw: string) => void;
}) {
  const { tr } = useI18n();

  return (
    <div className="flex flex-col items-center justify-center gap-4 pt-16 anim-fade">
      <div className="relative">
        <div
          className="absolute -inset-8 rounded-full"
          style={{
            background: "radial-gradient(circle, var(--accent) 0%, transparent 65%)",
            opacity: 0.14,
          }}
        />
        <div
          className="relative w-[76px] h-[76px] rounded-3xl flex items-center justify-center"
          style={{
            background:
              "linear-gradient(135deg, rgba(243,233,216,0.1), rgba(243,233,216,0.03))",
            border: "1px solid rgba(243,233,216,0.12)",
          }}
        >
          <Cloud size={30} className="text-[var(--ink-2)]" />
        </div>
      </div>
      <div className="text-[13.5px] text-[var(--ink-2)]">
        {tr("搜索在线曲库，双击即可播放", "Search online tracks and double-click to play")}
      </div>
      <div className="text-[11.5px] text-[var(--ink-3)] max-w-[440px] text-center leading-relaxed">
        {tr(
          `${sourceName}免费曲目可直接播放；扫码登录自己的账号后按账号权益播放（含会员曲目）。请支持正版。`,
          `Free tracks on ${sourceName} play right away. Sign in with your own account via QR code to stream VIP tracks according to your subscription. Please support licensed music.`,
        )}
      </div>

      <div className="flex items-center gap-2 mt-1">
        <button className="btn-primary h-9 !px-5" onClick={onLoadRandom} disabled={recLoading}>
          {recLoading ? <Loader2 size={13} className="animate-spin" /> : <Shuffle size={13} />}
          {tr("随便听听", "Discover")}
        </button>
        {source === "netease" && neteaseLoggedIn && (
          <>
            <button
              className="btn-secondary h-9 !px-4"
              onClick={onLoadDaily}
              disabled={recLoading}
              title={tr(
                "根据你的听歌口味每天更新（需登录）",
                "Updated daily based on your listening taste (sign-in required)",
              )}
            >
              {tr("每日推荐", "Daily Mix")}
            </button>
            <button
              className="btn-secondary h-9 !px-4"
              onClick={onLoadFm}
              disabled={recLoading}
              title={tr(
                "私人 FM，按批次换歌（需登录）",
                "Personal FM radio in batches (sign-in required)",
              )}
            >
              {tr("私人 FM", "Personal FM")}
            </button>
          </>
        )}
      </div>

      {toplists.length > 0 && (
        <div className="flex flex-wrap justify-center gap-1.5 max-w-[620px]">
          {toplists.map((t) => (
            <button
              key={t.id}
              className="chip text-[var(--ink-2)] hover:text-[var(--accent-strong)] transition-colors"
              style={{ background: "var(--shade)" }}
              disabled={recLoading}
              onClick={() => onLoadToplist(t)}
              title={tr(`查看${sourceName}${t.name}`, `View ${sourceName} ${t.name}`)}
            >
              {t.name}
            </button>
          ))}
        </div>
      )}

      {searchHistory.length > 0 && (
        <div className="flex flex-wrap justify-center items-center gap-1.5 max-w-[620px] mt-1">
          <span className="flex items-center gap-1 text-[11px] text-[var(--ink-3)]">
            <History size={12} />
            {tr("最近搜索", "Recent")}
          </span>
          {searchHistory.slice(0, 8).map((h) => (
            <button
              key={h}
              className="chip text-[var(--ink-3)] hover:text-[var(--ink)] transition-colors max-w-[140px]"
              style={{ background: "var(--shade)" }}
              onClick={() => onPickHistory(h)}
              title={tr(`搜索「${h}」`, `Search "${h}"`)}
            >
              <span className="truncate">{h}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
