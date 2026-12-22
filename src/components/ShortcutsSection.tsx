import { useEffect, useState } from "react";
import { AlertTriangle, Globe, Keyboard, RotateCcw } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { useStore } from "../store";
import {
  SHORTCUT_LIST,
  comboFromEvent,
  findShortcutConflict,
  formatComboParts,
  getShortcuts,
  hasCustomShortcuts,
  resetAllShortcuts,
  resetShortcut,
  setShortcut,
  setShortcutRecording,
  subscribeShortcuts,
  type ShortcutAction,
  type ShortcutMap,
} from "../shortcuts";

interface ShortcutsSectionProps {
  sectionClass: string;
  isSkeuo: boolean;
  isLiquid: boolean;
  rowIdx: number;
}

const GLOBAL_SHORTCUT_LIST: {
  id: string;
  zh: string;
  en: string;
  defaultCombo: string;
}[] = [
  { id: "playPause", zh: "全局播放 / 暂停", en: "Global Play / Pause", defaultCombo: "Mod+Alt+KeyP" },
  { id: "prevTrack", zh: "全局上一首", en: "Global Previous", defaultCombo: "Mod+Alt+ArrowLeft" },
  { id: "nextTrack", zh: "全局下一首", en: "Global Next", defaultCombo: "Mod+Alt+ArrowRight" },
  { id: "volumeUp", zh: "全局增大音量", en: "Global Volume Up", defaultCombo: "Mod+Alt+ArrowUp" },
  { id: "volumeDown", zh: "全局减小音量", en: "Global Volume Down", defaultCombo: "Mod+Alt+ArrowDown" },
  { id: "toggleDesktopLyrics", zh: "全局桌面歌词开关", en: "Global Desktop Lyrics", defaultCombo: "Mod+Alt+KeyL" },
  { id: "likeCurrent", zh: "全局喜欢当前曲目", en: "Global Like Current", defaultCombo: "Mod+Alt+KeyH" },
];

export default function ShortcutsSection({
  sectionClass,
  isSkeuo,
  isLiquid,
  rowIdx,
}: ShortcutsSectionProps) {
  const { tr } = useI18n();
  const [map, setMap] = useState<ShortcutMap>(() => getShortcuts());
  const [recordingId, setRecordingId] = useState<ShortcutAction | null>(null);
  const [globalRecId, setGlobalRecId] = useState<string | null>(null);
  const [globalSupported, setGlobalSupported] = useState(false);
  const [globalEnabled, setGlobalEnabled] = useState(false);
  const [globalMap, setGlobalMap] = useState<Record<string, string>>(() =>
    Object.fromEntries(GLOBAL_SHORTCUT_LIST.map((x) => [x.id, x.defaultCombo]))
  );
  const [globalFailed, setGlobalFailed] = useState<string[]>([]);

  useEffect(() => subscribeShortcuts(() => setMap(getShortcuts())), []);

  useEffect(() => {
    api
      .globalHotkeysGet()
      .then((st) => {
        setGlobalSupported(st.supported);
        setGlobalEnabled(st.enabled);
        setGlobalMap((prev) => ({ ...prev, ...st.bindings }));
        setGlobalFailed(st.failed ?? []);
      })
      .catch(() => {});
  }, []);

  const commitGlobal = (enabled: boolean, bindings: Record<string, string>) => {
    setGlobalEnabled(enabled);
    setGlobalMap(bindings);
    api
      .globalHotkeysSet({ enabled, bindings })
      .then((st) => {
        setGlobalEnabled(st.enabled);
        setGlobalMap((prev) => ({ ...prev, ...st.bindings }));
        setGlobalFailed(st.failed ?? []);
        if (st.enabled && st.failed.length > 0) {
          useStore.getState().toast(
            tr(
              `部分全局热键已被系统或其它软件占用（${st.failed.length} 项）`,
              `${st.failed.length} global shortcut(s) already taken by another app`
            ),
            "error"
          );
        }
      })
      .catch((e) => useStore.getState().toast(String(e), "error"));
  };

  useEffect(() => {
    setShortcutRecording(recordingId !== null || globalRecId !== null);
    if (!recordingId && !globalRecId) return;

    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape") {
        setRecordingId(null);
        setGlobalRecId(null);
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (recordingId) {
          setShortcut(recordingId, "");
          setRecordingId(null);
        } else if (globalRecId) {
          const next = { ...globalMap, [globalRecId]: "" };
          commitGlobal(globalEnabled, next);
          setGlobalRecId(null);
        }
        return;
      }

      const combo = comboFromEvent(e);
      if (!combo) return; // 仅按下修饰键时继续等待主键

      if (recordingId) {
        const conflict = findShortcutConflict(recordingId, combo);
        if (conflict) {
          useStore.getState().toast(
            tr(
              `快捷键已被「${conflict.zh}」占用`,
              `Shortcut already used by "${conflict.en}"`
            ),
            "error"
          );
          return;
        }
        setShortcut(recordingId, combo);
        setRecordingId(null);
      } else if (globalRecId) {
        const hasMod = /^(Mod|Ctrl|Alt|Shift|Meta)\+/.test(combo);
        const isFn = /^F([1-9]|1[0-2])$/.test(combo);
        if (!hasMod && !isFn) {
          useStore.getState().toast(
            tr(
              "系统全局热键必须包含 Ctrl / Alt / Shift 修饰键或使用 F1-F12",
              "Global hotkeys must include Ctrl / Alt / Shift or use F1-F12"
            ),
            "error"
          );
          return;
        }
        const conflict = GLOBAL_SHORTCUT_LIST.find(
          (item) => item.id !== globalRecId && globalMap[item.id] === combo
        );
        if (conflict) {
          useStore.getState().toast(
            tr(
              `全局热键已被「${conflict.zh}」占用`,
              `Global hotkey already used by "${conflict.en}"`
            ),
            "error"
          );
          return;
        }
        const next = { ...globalMap, [globalRecId]: combo };
        commitGlobal(globalEnabled, next);
        setGlobalRecId(null);
      }
    };

    const onPointerDown = () => {
      setRecordingId(null);
      setGlobalRecId(null);
    };

    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointerDown);
      setShortcutRecording(false);
    };
  }, [recordingId, globalRecId, globalEnabled, globalMap, tr]);

  // 组件卸载兜底解除录制锁
  useEffect(() => () => setShortcutRecording(false), []);

  const anyCustom = hasCustomShortcuts(map);

  const rowBgClass = isSkeuo
    ? "bg-[var(--shade)] border border-[var(--line)]"
    : isLiquid
      ? "bg-[var(--shade)] border border-[var(--line)]"
      : "bg-white/[0.03] border border-[var(--line)]";

  return (
    <section style={{ ["--row-idx" as string]: rowIdx }} className={sectionClass}>
      <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3">
        <div className="flex items-center gap-2 shrink-0">
          <Keyboard size={15} className="text-[var(--ink-2)] shrink-0" />
          <h2 className="text-[14.5px] font-semibold whitespace-nowrap">{tr("快捷键", "Keyboard Shortcuts")}</h2>
        </div>
        <button
          className="btn-secondary !py-1 !px-2.5 !text-[12px] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          disabled={!anyCustom}
          onClick={() => {
            setRecordingId(null);
            resetAllShortcuts();
            useStore.getState().toast(
              tr("已恢复全部默认快捷键", "Restored all default shortcuts"),
              "success"
            );
          }}
        >
          <RotateCcw size={12} />
          {tr("恢复全部默认", "Reset All")}
        </button>
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-2.5">
        {SHORTCUT_LIST.map((item) => {
          const combo = map[item.id];
          const isRec = recordingId === item.id;
          const isModified = combo !== item.defaultCombo;
          const parts = formatComboParts(combo);

          return (
            <div
              key={item.id}
              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl transition-colors min-w-0 ${rowBgClass}`}
            >
              <span className="text-[12.5px] text-[var(--ink)] truncate min-w-0">
                {tr(item.zh, item.en)}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => { setGlobalRecId(null); setRecordingId(isRec ? null : item.id); }}
                  title={tr(
                    "点击录制新快捷键（Esc 取消，Backspace 清除）",
                    "Click to record shortcut (Esc to cancel, Backspace to clear)"
                  )}
                  className={`min-w-[82px] h-7 px-2.5 rounded-lg text-[11.5px] flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                    isRec
                      ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent)] font-medium animate-pulse"
                      : isSkeuo
                        ? "skeuo-well text-[var(--ink)] hover:border-[var(--accent)]"
                        : "bg-[var(--shade-strong)] border border-[var(--line)] text-[var(--ink)] hover:border-[var(--accent)]"
                  }`}
                >
                  {isRec ? (
                    <span>{tr("请按键…", "Press keys…")}</span>
                  ) : parts.length > 0 ? (
                    parts.map((p, idx) => (
                      <span key={idx} className="inline-flex items-center gap-1">
                        {idx > 0 && <span className="text-[10px] text-[var(--ink-3)]">+</span>}
                        <kbd className="font-mono text-[11px] font-semibold tracking-tight">
                          {p}
                        </kbd>
                      </span>
                    ))
                  ) : (
                    <span className="text-[var(--ink-3)]">{tr("未设置", "Unbound")}</span>
                  )}
                </button>
                {isModified && (
                  <button
                    type="button"
                    className="btn-ghost !w-7 !h-7 !p-0 text-[var(--ink-3)] hover:text-[var(--ink)]"
                    onClick={() => {
                      if (isRec) setRecordingId(null);
                      resetShortcut(item.id);
                    }}
                    title={tr("恢复默认快捷键", "Restore default shortcut")}
                  >
                    <RotateCcw size={12} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-[var(--ink-3)] mt-2.5">
        {tr(
          "点击按键框可自定义快捷键（支持单键或组合键）；录制时按 Esc 取消，按 Backspace 清除。",
          "Click any binding to customize (single key or combo). Press Esc to cancel, or Backspace to unbind."
        )}
      </p>

      {/* 系统级全局快捷键（Windows 原生 RegisterHotKey，最小化到托盘 / 其它软件全屏下同样可用） */}
      {globalSupported && (
        <div className="mt-4 pt-4 border-t border-[var(--line)]">
          <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3">
            <div className="flex items-center gap-2 min-w-0">
              <Globe size={14} className="text-[var(--accent)] shrink-0" />
              <span className="text-[13.5px] font-semibold text-[var(--ink)]">
                {tr("系统级全局热键（后台/托盘可用）", "System-Wide Global Hotkeys")}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                className="btn-secondary !py-1 !px-2.5 !text-[11.5px] flex items-center gap-1"
                onClick={() => {
                  setGlobalRecId(null);
                  const defs = Object.fromEntries(
                    GLOBAL_SHORTCUT_LIST.map((x) => [x.id, x.defaultCombo])
                  );
                  commitGlobal(globalEnabled, defs);
                }}
              >
                <RotateCcw size={11} />
                {tr("恢复默认", "Reset")}
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={globalEnabled}
                onClick={() => commitGlobal(!globalEnabled, globalMap)}
                className={`relative w-10 h-5 rounded-full transition-colors cursor-pointer ${
                  globalEnabled ? "bg-[var(--accent)]" : "bg-[var(--shade-strong)] border border-[var(--line)]"
                }`}
                title={globalEnabled ? tr("关闭全局热键", "Disable global hotkeys") : tr("启用全局热键", "Enable global hotkeys")}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    globalEnabled ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
          </div>

          <div
            className={`grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-2.5 transition-opacity ${
              globalEnabled ? "" : "opacity-55"
            }`}
          >
            {GLOBAL_SHORTCUT_LIST.map((item) => {
              const combo = globalMap[item.id] ?? "";
              const isRec = globalRecId === item.id;
              const isFailed = globalEnabled && globalFailed.includes(item.id);
              const parts = formatComboParts(combo);
              return (
                <div
                  key={item.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl transition-colors min-w-0 ${rowBgClass} ${
                    isFailed ? "!border-[#e0533f]/60" : ""
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[12.5px] text-[var(--ink)] truncate">
                      {tr(item.zh, item.en)}
                    </span>
                    {isFailed && (
                      <span
                        title={tr("注册失败：该热键可能已被其它程序占用", "Registration failed: shortcut may be occupied by another app")}
                        className="text-[#e0533f] shrink-0"
                      >
                        <AlertTriangle size={12} />
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      setRecordingId(null);
                      setGlobalRecId(isRec ? null : item.id);
                    }}
                    title={tr(
                      "点击录制系统级全局组合键（需含 Ctrl/Alt/Shift 或 F1-F12）",
                      "Click to record global combo (requires Ctrl/Alt/Shift or F1-F12)"
                    )}
                    className={`min-w-[96px] h-7 px-2.5 rounded-lg text-[11.5px] flex items-center justify-center gap-1 whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                      isRec
                        ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent)] font-medium animate-pulse"
                        : isSkeuo
                          ? "skeuo-well text-[var(--ink)] hover:border-[var(--accent)]"
                          : "bg-[var(--shade-strong)] border border-[var(--line)] text-[var(--ink)] hover:border-[var(--accent)]"
                    }`}
                  >
                    {isRec ? (
                      <span>{tr("请按组合键…", "Press combo…")}</span>
                    ) : parts.length > 0 ? (
                      parts.map((p, idx) => (
                        <span key={idx} className="inline-flex items-center gap-1">
                          {idx > 0 && <span className="text-[10px] text-[var(--ink-3)]">+</span>}
                          <kbd className="font-mono text-[11px] font-semibold tracking-tight">
                            {p}
                          </kbd>
                        </span>
                      ))
                    ) : (
                      <span className="text-[var(--ink-3)]">{tr("未设置", "Unbound")}</span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
          <p className="text-[11px] text-[var(--ink-3)] mt-2">
            {tr(
              "开启后即使窗口最小化到托盘也可全局切歌、调音量与开关桌面歌词；若某项出现警告图标，换用其它组合键即可。",
              "Works even when minimized to tray. If a warning icon appears, pick another combo."
            )}
          </p>
        </div>
      )}
    </section>
  );
}
