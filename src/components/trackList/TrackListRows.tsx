import { Ban, Check, Heart, MoreHorizontal, Pause, Play } from "lucide-react";
import type { HTMLAttributes } from "react";
import { useI18n } from "../../i18n";
import type { PlaylistEntryMeta, TrackMeta } from "../../types";
import { fmtTime, trackArtist, trackTitle } from "../../utils";
import CoverImg from "../CoverImg";

/** 入场交错动画只给首屏行：窗口化后滚动新挂载的行不再重播 rowIn */
const ANIM_ROWS = 24;

interface SharedRowProps {
  idxNum: number;
  active: boolean;
  playing: boolean;
  checked: boolean;
  selectionActive: boolean;
  isSkeuo: boolean;
  isLiquid: boolean;
  isSheep?: boolean;
  dragProps?: HTMLAttributes<HTMLDivElement>;
  onToggleSelect?: () => void;
  onPlayOrToggle: () => void;
  onDoubleClickPlay: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onOpenMenuButton: (e: React.MouseEvent) => void;
  onMetaClick?: (
    field: "artist" | "album",
    text: string,
    source?: "netease" | "qq" | "kugou",
  ) => void;
}

export function LocalTrackRow({
  track: t,
  idxNum,
  active,
  playing,
  checked,
  selectionActive,
  isSkeuo,
  isLiquid,
  isSheep = false,
  dragProps,
  onToggleSelect,
  onPlayOrToggle,
  onDoubleClickPlay,
  onContextMenu,
  onOpenMenuButton,
  onMetaClick,
  onToggleLike,
  onPlayNext,
}: SharedRowProps & {
  track: TrackMeta;
  onToggleLike: () => void;
  onPlayNext: () => void;
}) {
  const { tr } = useI18n();
  const animCls = idxNum < ANIM_ROWS ? "anim-row" : "";
  const rowClass = isSkeuo
    ? `${animCls} skeuo-row group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[12px] cursor-default ${
        checked ? "checked" : active ? "active" : ""
      }`
    : isLiquid
      ? `${animCls} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-5 rounded-xl transition-colors duration-150 cursor-default ${
          checked
            ? "bg-[var(--accent-weak)] border border-[var(--accent-soft)]"
            : active
              ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent-soft)]"
              : "hover:bg-[var(--shade-hover)] border border-transparent"
        }`
      : isSheep
        ? `${animCls} sheep-row group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[13px] cursor-default ${
            checked ? "checked" : active ? "active" : ""
          }`
        : `${animCls} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[13px] transition-colors duration-150 cursor-default ${
            checked || active ? "bg-[var(--accent-weak)]" : "hover:bg-[var(--shade-hover)]"
          }`;

  return (
    <div
      {...dragProps}
      style={{ ["--row-idx" as string]: Math.min(idxNum, 12) }}
      className={rowClass}
      onClick={
        selectionActive
          ? (ev) => {
              ev.stopPropagation();
              onToggleSelect?.();
            }
          : undefined
      }
      onDoubleClick={() => !selectionActive && onDoubleClickPlay()}
      onContextMenu={onContextMenu}
    >
      {/* 序号 / 播放（批量多选时为勾选框） */}
      <div className="relative h-12 flex items-center justify-center">
        {selectionActive ? (
          <span
            className={`w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center transition-colors ${
              checked
                ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-on)]"
                : "border-[var(--line)] group-hover:border-[var(--accent)]"
            }`}
          >
            {checked && <Check size={13} strokeWidth={3} />}
          </span>
        ) : (
          <>
            <span
              className={`text-[12.5px] tabular-nums transition-opacity group-hover:opacity-0 ${
                active ? "text-[var(--accent)] font-bold" : "text-[var(--ink-3)]"
              }`}
            >
              {String(idxNum + 1).padStart(2, "0")}
            </span>
            <button
              className={`absolute inset-0 m-auto w-9 h-9 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all hover:scale-105 ${
                active
                  ? "bg-[var(--accent)] text-[var(--accent-on)] shadow-[0_2px_10px_rgba(0,0,0,0.2)]"
                  : "bg-[var(--play-btn-bg)] text-[var(--play-btn-on)] shadow-[0_2px_10px_rgba(0,0,0,0.18)]"
              }`}
              onClick={(e) => {
                e.stopPropagation();
                onPlayOrToggle();
              }}
              title={active && playing ? tr("暂停", "Pause") : tr("播放", "Play")}
            >
              {active && playing ? (
                <Pause size={14} className="fill-current" />
              ) : (
                <Play size={14} className="fill-current ml-px" />
              )}
            </button>
          </>
        )}
      </div>

      {/* 封面 + 标题 */}
      <div className="flex items-center gap-4 min-w-0">
        <CoverImg
          src={t.cover}
          seed={t.title}
          small
          className={
            isSkeuo
              ? "hover-lift w-11 h-11 rounded-[9px] border border-[var(--sk-cover-border)] shadow-[var(--sk-cover-shadow)] shrink-0"
              : "hover-lift w-11 h-11 rounded-xl shadow-[var(--cover-shadow-sm)] shrink-0"
          }
          iconSize={16}
        />
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`text-[13.5px] truncate ${
                active ? "text-[var(--accent-strong)] font-semibold" : "text-[var(--ink)]"
              }`}
            >
              {trackTitle(t)}
            </span>
            {active && (
              <span className="shrink-0 inline-flex">
                <span className={`eq-bars ${playing ? "" : "paused"}`}>
                  <i />
                  <i />
                  <i />
                </span>
              </span>
            )}
            {t.missing && (
              <span
                className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium shrink-0"
                title={tr(
                  "文件已不在监控文件夹中（记录保留，重新添加文件夹后恢复）",
                  "File missing from watched folders (kept in library until folder returns)",
                )}
              >
                {tr("文件缺失", "Missing")}
              </span>
            )}
          </div>
          <button
            className={`block text-left text-[12px] truncate mt-1 max-w-full transition-colors ${
              onMetaClick ? "hover:text-[var(--accent-strong)]" : ""
            } ${active ? "text-[var(--accent-strong)]" : "text-[var(--ink-3)]"}`}
            onClick={
              onMetaClick
                ? (ev) => {
                    ev.stopPropagation();
                    onMetaClick("artist", trackArtist(t));
                  }
                : undefined
            }
            title={
              onMetaClick
                ? tr(`搜索：${trackArtist(t)}`, `Search: ${trackArtist(t)}`)
                : undefined
            }
          >
            {trackArtist(t)}
          </button>
        </div>
      </div>

      {/* 专辑 */}
      <button
        className={`block text-left text-[12.5px] truncate max-w-full transition-colors ${
          onMetaClick ? "hover:text-[var(--accent-strong)]" : ""
        } text-[var(--ink-3)]`}
        onClick={
          onMetaClick
            ? (ev) => {
                ev.stopPropagation();
                onMetaClick("album", t.album || tr("未知专辑", "Unknown Album"));
              }
            : undefined
        }
        title={
          onMetaClick
            ? tr(
                `搜索：${t.album || "未知专辑"}`,
                `Search: ${t.album || "Unknown Album"}`,
              )
            : undefined
        }
      >
        {t.album || tr("未知专辑", "Unknown Album")}
      </button>

      {/* 格式 / 时长 */}
      <div className="flex items-center justify-end gap-2.5 min-w-0">
        {(() => {
          const fmt = (t.format || "AUDIO").toUpperCase();
          const isLossless =
            fmt === "FLAC" || fmt === "WAV" || fmt === "ALAC" || fmt === "APE" || fmt === "DSD" || fmt === "DSF";
          return (
            <span
              className={
                isSheep
                  ? `${isLossless ? "sheep-format-hires" : "sheep-format-badge"} text-[10px] px-1.5 py-[2px] rounded-md font-semibold tracking-wider uppercase whitespace-nowrap shrink-0`
                  : "text-[10px] px-1.5 py-[2px] rounded-md bg-[var(--shade)] text-[var(--ink-2)] font-semibold tracking-wider whitespace-nowrap shrink-0"
              }
            >
              {fmt}
            </span>
          );
        })()}
        <span className="text-[12.5px] text-[var(--ink-2)] tabular-nums w-10 text-right shrink-0">
          {fmtTime(t.duration * 1000)}
        </span>
      </div>

      {/* 操作 */}
      <div className="flex items-center justify-end gap-1 pr-1">
        <button
          className="btn-ghost w-8 h-8"
          onClick={(e) => {
            e.stopPropagation();
            onToggleLike();
          }}
          title={t.liked ? tr("取消喜欢", "Unlike") : tr("喜欢", "Like")}
        >
          <Heart
            size={15}
            className={
              t.liked
                ? "fill-[#e0533f] text-[#e0533f]"
                : isSkeuo
                  ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                  : "opacity-0 group-hover:opacity-100"
            }
          />
        </button>
        {isSkeuo && (
          <button
            className="btn-ghost w-8 h-8"
            onClick={(e) => {
              e.stopPropagation();
              onPlayNext();
            }}
            title={tr("下一首播放", "Play next")}
          >
            <Play
              size={14}
              className="text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
            />
          </button>
        )}
        <button
          className="btn-ghost w-8 h-8"
          onClick={(e) => {
            e.stopPropagation();
            onOpenMenuButton(e);
          }}
          title={isSkeuo ? tr("更多选项", "More options") : undefined}
        >
          <MoreHorizontal
            size={16}
            className={
              isSkeuo
                ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                : "opacity-0 group-hover:opacity-100"
            }
          />
        </button>
      </div>
    </div>
  );
}

export function OnlineTrackRow({
  entry: e,
  idxNum,
  active,
  playing,
  checked,
  selectionActive,
  isSkeuo,
  isLiquid,
  isSheep = false,
  unavailableReason,
  liked,
  dragProps,
  onToggleSelect,
  onPlayOrToggle,
  onDoubleClickPlay,
  onContextMenu,
  onOpenMenuButton,
  onMetaClick,
  onToggleLike,
  onPlayNext,
}: SharedRowProps & {
  entry: PlaylistEntryMeta;
  unavailableReason?: string;
  liked: boolean;
  onToggleLike: () => void;
  onPlayNext: () => void;
}) {
  const { tr } = useI18n();
  const dead = unavailableReason != null;
  const animCls = idxNum < ANIM_ROWS ? "anim-row" : "";
  const rowClass = isSkeuo
    ? `${animCls} skeuo-row group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[12px] cursor-default ${
        checked ? "checked" : active ? "active" : ""
      } ${dead ? "opacity-45" : ""}`
    : isLiquid
      ? `${animCls} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-5 rounded-xl transition-colors duration-150 cursor-default ${
          checked
            ? "bg-[var(--accent-weak)] border border-[var(--accent-soft)]"
            : active
              ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent-soft)]"
              : "hover:bg-[var(--shade-hover)] border border-transparent"
        } ${dead ? "opacity-45" : ""}`
      : isSheep
        ? `${animCls} sheep-row group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[13px] cursor-default ${
            checked ? "checked" : active ? "active" : ""
          } ${dead ? "opacity-45" : ""}`
        : `${animCls} group grid grid-cols-[52px_minmax(200px,3fr)_minmax(130px,2fr)_104px_116px] items-center gap-4 h-[64px] px-4 rounded-[13px] transition-colors duration-150 cursor-default ${
            checked || active ? "bg-[var(--accent-weak)]" : "hover:bg-[var(--shade-hover)]"
          } ${dead ? "opacity-45" : ""}`;

  const metaSource =
    e.kind === "netease" || e.kind === "qq" || e.kind === "kugou" ? e.kind : undefined;

  return (
    <div
      {...dragProps}
      style={{ ["--row-idx" as string]: Math.min(idxNum, 12) }}
      title={dead ? tr(`无法播放：${unavailableReason}`, `Unplayable: ${unavailableReason}`) : undefined}
      className={rowClass}
      onClick={
        selectionActive
          ? (ev) => {
              ev.stopPropagation();
              onToggleSelect?.();
            }
          : undefined
      }
      onDoubleClick={() => !selectionActive && onDoubleClickPlay()}
      onContextMenu={onContextMenu}
    >
      <div className="relative h-12 flex items-center justify-center">
        {selectionActive ? (
          <span
            className={`w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center transition-colors ${
              checked
                ? "bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-on)]"
                : "border-[var(--line)] group-hover:border-[var(--accent)]"
            }`}
          >
            {checked && <Check size={13} strokeWidth={3} />}
          </span>
        ) : (
          <>
            <span
              className={`text-[12.5px] tabular-nums transition-opacity group-hover:opacity-0 ${
                active ? "text-[var(--accent)] font-bold" : "text-[var(--ink-3)]"
              }`}
            >
              {String(idxNum + 1).padStart(2, "0")}
            </span>
            <button
              className="absolute inset-0 m-auto w-9 h-9 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all hover:scale-105 bg-[var(--accent)] text-[var(--accent-on)] shadow-[0_2px_10px_rgba(0,0,0,0.2)]"
              onClick={(ev) => {
                ev.stopPropagation();
                onPlayOrToggle();
              }}
              title={active && playing ? tr("暂停", "Pause") : tr("播放", "Play")}
            >
              {active && playing ? (
                <Pause size={14} className="fill-current" />
              ) : (
                <Play size={14} className="fill-current ml-px" />
              )}
            </button>
          </>
        )}
      </div>

      <div className="flex items-center gap-4 min-w-0">
        <CoverImg
          src={e.cover}
          seed={e.title}
          small
          className={
            isSkeuo
              ? "hover-lift w-11 h-11 rounded-[9px] border border-[var(--sk-cover-border)] shadow-[var(--sk-cover-shadow)] shrink-0"
              : "hover-lift w-11 h-11 rounded-xl shadow-[var(--cover-shadow-sm)] shrink-0"
          }
          iconSize={16}
        />
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`text-[13.5px] truncate ${
                active ? "text-[var(--accent-strong)] font-semibold" : "text-[var(--ink)]"
              }`}
            >
              {e.title}
            </span>
            <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium shrink-0">
              {e.kind === "netease"
                ? tr("网易云", "NetEase")
                : e.kind === "kugou"
                  ? tr("酷狗", "Kugou")
                  : e.kind === "bilibili"
                    ? tr("B站", "Bilibili")
                    : e.kind === "navidrome"
                      ? "Navidrome"
                      : tr("QQ音乐", "QQ Music")}
            </span>
            {e.vip && !dead && (
              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--accent-weak)] text-[var(--accent-strong)] font-bold shrink-0">
                VIP
              </span>
            )}
            {dead && (
              <span
                className="text-[9.5px] px-1.5 py-0.5 rounded bg-[var(--shade-strong)] text-[var(--ink-3)] font-medium shrink-0 flex items-center gap-1"
                title={unavailableReason}
              >
                <Ban size={9} />
                {tr("无版权", "Unavailable")}
              </span>
            )}
            {active && (
              <span className="shrink-0 inline-flex">
                <span className={`eq-bars ${playing ? "" : "paused"}`}>
                  <i />
                  <i />
                  <i />
                </span>
              </span>
            )}
          </div>
          <button
            className={`block text-left text-[12px] truncate mt-1 max-w-full transition-colors ${
              onMetaClick ? "hover:text-[var(--accent-strong)]" : ""
            } ${active ? "text-[var(--accent-strong)]" : "text-[var(--ink-3)]"}`}
            onClick={
              onMetaClick
                ? (ev) => {
                    ev.stopPropagation();
                    onMetaClick("artist", e.artist || tr("未知艺术家", "Unknown Artist"), metaSource);
                  }
                : undefined
            }
            title={
              onMetaClick
                ? tr(
                    `搜索：${e.artist || "未知艺术家"}`,
                    `Search: ${e.artist || "Unknown Artist"}`,
                  )
                : undefined
            }
          >
            {e.artist || tr("未知艺术家", "Unknown Artist")}
          </button>
        </div>
      </div>

      <button
        className={`block text-left text-[12.5px] truncate max-w-full transition-colors ${
          onMetaClick ? "hover:text-[var(--accent-strong)]" : ""
        } text-[var(--ink-3)]`}
        onClick={
          onMetaClick
            ? (ev) => {
                ev.stopPropagation();
                onMetaClick("album", e.album || tr("未知专辑", "Unknown Album"), metaSource);
              }
            : undefined
        }
        title={
          onMetaClick
            ? tr(`搜索：${e.album || "未知专辑"}`, `Search: ${e.album || "Unknown Album"}`)
            : undefined
        }
      >
        {e.album || tr("未知专辑", "Unknown Album")}
      </button>

      <div className="flex items-center justify-end gap-2.5 min-w-0">
        <span className="text-[10px] px-1.5 py-[2px] rounded-md bg-[var(--shade)] text-[var(--ink-2)] font-semibold tracking-wider whitespace-nowrap shrink-0">
          {tr("在线", "Online")}
        </span>
        <span className="text-[12.5px] text-[var(--ink-2)] tabular-nums w-10 text-right shrink-0">
          {fmtTime(e.duration * 1000)}
        </span>
      </div>

      <div className="flex items-center justify-end gap-1 pr-1">
        <button
          className="btn-ghost w-8 h-8"
          onClick={(ev) => {
            ev.stopPropagation();
            onToggleLike();
          }}
          title={liked ? tr("取消喜欢", "Unlike") : tr("喜欢", "Like")}
        >
          <Heart
            size={15}
            className={
              liked
                ? "fill-[#e0533f] text-[#e0533f]"
                : isSkeuo
                  ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                  : "text-[var(--ink-3)] opacity-0 group-hover:opacity-100"
            }
          />
        </button>
        {isSkeuo && (
          <button
            className="btn-ghost w-8 h-8"
            onClick={(ev) => {
              ev.stopPropagation();
              onPlayNext();
            }}
            title={tr("下一首播放", "Play next")}
          >
            <Play
              size={14}
              className="text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
            />
          </button>
        )}
        <button
          className="btn-ghost w-8 h-8"
          onClick={(ev) => {
            ev.stopPropagation();
            onOpenMenuButton(ev);
          }}
          title={isSkeuo ? tr("更多选项", "More options") : undefined}
        >
          <MoreHorizontal
            size={16}
            className={
              isSkeuo
                ? "text-[var(--ink-3)] group-hover:text-[var(--ink-2)] transition-colors"
                : "opacity-0 group-hover:opacity-100"
            }
          />
        </button>
      </div>
    </div>
  );
}
