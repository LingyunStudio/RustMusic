import { useEffect, useState } from "react";
import { AlertTriangle, Globe, RotateCcw } from "lucide-react";
import { SettingsSection, SettingSwitch } from "./SettingsSection";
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
  {
    id: "toggleDesktopLyrics",
    zh: "全局桌面歌词开关",
    en: "Global Desktop Lyrics",
    defaultCombo: "Mod+Alt+KeyL",
  },
  { id: "likeCurrent", zh: "全局喜欢当前曲目", en: "Global Like Current", defaultCombo: "Mod+Alt+KeyH" },
];

function ShortcutButton({
  label,
  combo,
  recording,
  global = false,
  onClick,
}: {
  label: string;
  combo: string;
  recording: boolean;
  global?: boolean;
  onClick: () => void;
}) {
  const { tr } = useI18n();
  const isSkeuo = useStore((s) => s.uiTheme === "skeuo");
  const parts = formatComboParts(combo);
  const prompt = global ? tr("请按组合键…", "Press combo…") : tr("请按键…", "Press keys…");
  const unbound = tr("未设置", "Unbound");

  return (
    <button
      type="button"
      aria-label={`${label} ${recording ? prompt : parts.join(" + ") || unbound}`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
      title={
        global
          ? tr(
              "点击录制全局热键，需含 Ctrl、Alt、Shift 等修饰键或使用 F1–F12",
              "Use a modifier such as Ctrl, Alt or Shift, or press F1–F12"
            )
          : tr(
              "点击录制新快捷键（Esc 取消，Backspace 清除）",
              "Click to record a shortcut (Esc to cancel, Backspace to clear)"
            )
      }
      className={`min-w-[84px] min-h-7 px-2.5 rounded-lg text-[12px] flex flex-wrap items-center justify-center gap-1 transition-colors ${
        recording
          ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] border border-[var(--accent)] font-medium motion-safe:animate-pulse"
          : isSkeuo
            ? "skeuo-well text-[var(--ink)] hover:border-[var(--accent)]"
            : "bg-[var(--shade)] border border-[var(--line)] text-[var(--ink)] hover:border-[var(--accent)]"
      }`}
    >
      {recording ? (
        prompt
      ) : parts.length ? (
        parts.map((part, idx) => (
          <span key={idx} className="inline-flex items-center gap-1">
            {idx > 0 && <span className="text-[10px] text-[var(--ink-3)]">+</span>}
            <kbd className="font-mono text-[11.5px] font-semibold tracking-tight">{part}</kbd>
          </span>
        ))
      ) : (
        <span className="text-[var(--ink-2)]">{unbound}</span>
      )}
    </button>
  );
}

export default function ShortcutsSection() {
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

  return (
    <SettingsSection
      id="shortcuts"
      title={tr("快捷键", "Keyboard shortcuts")}
      actions={
        <button
          className="btn-secondary"
          disabled={!anyCustom}
          onClick={() => {
            setRecordingId(null);
            resetAllShortcuts();
            useStore
              .getState()
              .toast(tr("已恢复全部默认快捷键", "Restored all default shortcuts"), "success");
          }}
        >
          <RotateCcw size={12} />
          {tr("恢复全部默认", "Reset All")}
        </button>
      }
    >
      <div className="shortcut-grid">
        {SHORTCUT_LIST.map((item) => {
          const combo = map[item.id];
          const isRec = recordingId === item.id;
          const isModified = combo !== item.defaultCombo;

          return (
            <div key={item.id} className="shortcut-item">
              <span>{tr(item.zh, item.en)}</span>
              <div className="flex items-center gap-1.5 max-w-full">
                <ShortcutButton
                  label={tr(item.zh, item.en)}
                  combo={combo}
                  recording={isRec}
                  onClick={() => {
                    setGlobalRecId(null);
                    setRecordingId(isRec ? null : item.id);
                  }}
                />
                {isModified && (
                  <button
                    type="button"
                    className="btn-ghost !w-7 !h-7 !p-0 shrink-0 text-[var(--ink-3)] hover:text-[var(--ink)]"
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

      <p className="setting-hint">
        {tr(
          "点击按键框录制单键或组合键。按 Esc 取消，按 Backspace 清除。",
          "Click a binding to record a key or combination. Press Esc to cancel or Backspace to clear."
        )}
      </p>

      {/* 系统级全局快捷键（Windows 原生 RegisterHotKey，最小化到托盘 / 其它软件全屏下同样可用） */}
      {globalSupported && (
        <div className="mt-1 pt-4 border-t border-[var(--line)]">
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
                className="btn-secondary"
                onClick={() => {
                  setGlobalRecId(null);
                  const defs = Object.fromEntries(GLOBAL_SHORTCUT_LIST.map((x) => [x.id, x.defaultCombo]));
                  commitGlobal(globalEnabled, defs);
                }}
              >
                <RotateCcw size={11} />
                {tr("恢复默认", "Reset")}
              </button>
              <SettingSwitch
                label={tr("全局热键", "Global hotkeys")}
                checked={globalEnabled}
                onChange={(enabled) => commitGlobal(enabled, globalMap)}
              />
            </div>
          </div>

          <div className={`shortcut-grid transition-opacity ${globalEnabled ? "" : "opacity-55"}`}>
            {GLOBAL_SHORTCUT_LIST.map((item) => {
              const combo = globalMap[item.id] ?? "";
              const isRec = globalRecId === item.id;
              const isFailed = globalEnabled && globalFailed.includes(item.id);
              return (
                <div key={item.id} className={`shortcut-item ${isFailed ? "!border-[#e0533f]/60" : ""}`}>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="min-w-0">{tr(item.zh, item.en)}</span>
                    {isFailed && (
                      <span
                        title={tr(
                          "注册失败：该热键可能已被其它程序占用",
                          "Registration failed: shortcut may be occupied by another app"
                        )}
                        className="text-[#e0533f] shrink-0"
                      >
                        <AlertTriangle size={12} />
                      </span>
                    )}
                  </div>
                  <ShortcutButton
                    global
                    label={tr(item.zh, item.en)}
                    combo={combo}
                    recording={isRec}
                    onClick={() => {
                      setRecordingId(null);
                      setGlobalRecId(isRec ? null : item.id);
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
