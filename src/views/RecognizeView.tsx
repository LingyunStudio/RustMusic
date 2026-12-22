//! 听歌识曲视图：监听本机播放音频（WASAPI Loopback）或麦克风，
//! 提取纯 Rust 音频指纹识别曲目，并按用户所选音源（网易云 / QQ 音乐 / 酷狗）分栏展示可播结果。
import {
  AudioLines,
  Check,
  Cloud,
  DiscAlbum,
  Download,
  Heart,
  History,
  ListPlus,
  Loader2,
  Mic,
  MonitorSpeaker,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, listenEvent } from "../api";
import CoverImg from "../components/CoverImg";
import ViewShell from "../components/ViewShell";
import { useI18n } from "../i18n";
import { capOnlineCache, pinnedIdsOf, useStore } from "../store";
import type {
  KgSong,
  NeteaseTrack,
  OnlineSource,
  QqSong,
  RecognizeResult,
  RecognizedMeta,
  RecognizeTickEvent,
} from "../types";
import { fmtTime } from "../utils";
import { PlaylistPickerModal } from "../components/PlaylistPickerModal";
import { loadSearchHistory, qqCover, searchHistoryKeyOf, type OnlineRow } from "../utils/online";

const HISTORY_KEY = "rustmusic.recognizeHistory";
const SOURCES_PREF_KEY = "rustmusic.recognizeSources";

interface RecognizeHistoryItem {
  id: string;
  at: number;
  title: string;
  artist: string;
  album: string;
  cover: string;
}

function loadHistory(): RecognizeHistoryItem[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is RecognizeHistoryItem =>
        x != null && typeof x.id === "string" && typeof x.title === "string"
    );
  } catch {
    return [];
  }
}

function saveHistory(list: RecognizeHistoryItem[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    /* ignore */
  }
}

function loadSelectedSources(): OnlineSource[] {
  try {
    const raw = localStorage.getItem(SOURCES_PREF_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(arr)) {
      const valid = arr.filter(
        (x): x is OnlineSource => x === "netease" || x === "qq" || x === "kugou"
      );
      if (valid.length > 0) return valid;
    }
  } catch {
    /* ignore */
  }
  return ["netease", "qq", "kugou"];
}

function fmtRelativeTime(ts: number, tr: (zh: string, en: string) => string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return tr("刚刚", "Just now");
  const min = Math.floor(diffSec / 60);
  if (min < 60) return tr(`${min} 分钟前`, `${min}m ago`);
  const hr = Math.floor(min / 60);
  if (hr < 24) return tr(`${hr} 小时前`, `${hr}h ago`);
  const d = Math.floor(hr / 24);
  return tr(`${d} 天前`, `${d}d ago`);
}

const BAR_WEIGHTS = [
  0.38, 0.54, 0.72, 0.9, 1.0, 0.86, 0.64, 0.95, 0.95, 0.64, 0.86, 1.0, 0.9, 0.72, 0.54, 0.38,
];

export default function RecognizeView() {
  const { tr } = useI18n();
  const uiTheme = useStore((s) => s.uiTheme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";

  const current = useStore((s) => s.current);
  const playing = useStore((s) => s.playing);
  const savedOnline = useStore((s) => s.savedOnline);
  const playNetease = useStore((s) => s.playNetease);
  const playQq = useStore((s) => s.playQq);
  const playKugou = useStore((s) => s.playKugou);
  const playNext = useStore((s) => s.playNext);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);
  const downloadOnline = useStore((s) => s.downloadOnline);
  const setView = useStore((s) => s.setView);
  const setLastKw = useStore((s) => s.setLastKw);
  const searchOnlineTyped = useStore((s) => s.searchOnlineTyped);
  const toast = useStore((s) => s.toast);

  const [mode, setMode] = useState<"loopback" | "mic">("loopback");
  const [selectedSources, setSelectedSources] = useState<OnlineSource[]>(loadSelectedSources);
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<"idle" | "listening" | "identifying" | "matching">("idle");
  const [level, setLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [hasSignal, setHasSignal] = useState(false);
  const [previewMeta, setPreviewMeta] = useState<RecognizedMeta | null>(null);
  const [result, setResult] = useState<RecognizeResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [history, setHistory] = useState<RecognizeHistoryItem[]>(loadHistory);
  const [pickerRows, setPickerRows] = useState<OnlineRow[] | null>(null);

  const runningRef = useRef(false);
  runningRef.current = running;
  const mountedRef = useRef(true);
  const sessionGenRef = useRef(0);

  // 订阅后端实时音量电平与阶段事件；离开视图时自动终止监听会话
  useEffect(() => {
    mountedRef.current = true;
    let unbind: (() => void) | null = null;
    let alive = true;
    void listenEvent<RecognizeTickEvent>("recognize://tick", (ev) => {
      if (!alive || !runningRef.current) return;
      setPhase(ev.phase);
      setLevel(ev.level);
      setElapsedMs(ev.elapsedMs);
      setHasSignal(ev.hasSignal);
      if (ev.recognized) setPreviewMeta(ev.recognized);
    }).then((fn) => {
      if (alive) unbind = fn;
      else fn();
    });
    return () => {
      alive = false;
      mountedRef.current = false;
      sessionGenRef.current += 1;
      unbind?.();
      if (runningRef.current) {
        void api.recognizeStop();
      }
    };
  }, []);

  const toggleSource = (src: OnlineSource) => {
    setSelectedSources((prev) => {
      const exists = prev.includes(src);
      if (exists && prev.length === 1) {
        toast(tr("至少保留一个匹配音源", "Keep at least one music source enabled"), "info");
        return prev;
      }
      const next = exists ? prev.filter((x) => x !== src) : [...prev, src];
      try {
        localStorage.setItem(SOURCES_PREF_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const handleStart = async () => {
    if (running) return;
    const myGen = ++sessionGenRef.current;
    setRunning(true);
    setPhase("listening");
    setLevel(0);
    setElapsedMs(0);
    setHasSignal(false);
    setPreviewMeta(null);
    setErrorMsg(null);
    try {
      const res = await api.recognizeStart(mode, selectedSources);
      if (!mountedRef.current || myGen !== sessionGenRef.current) return;
      // 同步写入各源元数据缓存，保证直接点“下一首播放”也能解析到曲目信息
      useStore.setState((s) => ({
        neteaseCache:
          res.netease.length > 0
            ? capOnlineCache(
                "netease",
                { ...s.neteaseCache, ...Object.fromEntries(res.netease.map((t) => [t.id, t])) },
                s.neteaseCache,
                pinnedIdsOf("netease", s)
              )
            : s.neteaseCache,
        qqCache:
          res.qq.length > 0
            ? capOnlineCache(
                "qq",
                { ...s.qqCache, ...Object.fromEntries(res.qq.map((t) => [t.id, t])) },
                s.qqCache,
                pinnedIdsOf("qq", s)
              )
            : s.qqCache,
        kugouCache:
          res.kugou.length > 0
            ? capOnlineCache(
                "kugou",
                { ...s.kugouCache, ...Object.fromEntries(res.kugou.map((t) => [t.id, t])) },
                s.kugouCache,
                pinnedIdsOf("kugou", s)
              )
            : s.kugouCache,
      }));
      setResult(res);
      setPreviewMeta(res.recognized);
      // 写入历史记录（按歌名+歌手去重置顶）
      const item: RecognizeHistoryItem = {
        id: `${Date.now()}`,
        at: Date.now(),
        title: res.recognized.title,
        artist: res.recognized.artist,
        album: res.recognized.album,
        cover: res.recognized.cover,
      };
      setHistory((prev) => {
        const deduped = prev.filter(
          (x) =>
            !(
              x.title.toLowerCase() === item.title.toLowerCase() &&
              x.artist.toLowerCase() === item.artist.toLowerCase()
            )
        );
        const next = [item, ...deduped].slice(0, 20);
        saveHistory(next);
        return next;
      });
    } catch (e) {
      if (!mountedRef.current || myGen !== sessionGenRef.current) return;
      const msg = String(e);
      if (!/取消|cancelled/i.test(msg)) {
        setErrorMsg(msg);
      }
    } finally {
      if (mountedRef.current && myGen === sessionGenRef.current) {
        setRunning(false);
        setPhase("idle");
        setLevel(0);
      }
    }
  };

  const handleStop = () => {
    sessionGenRef.current += 1;
    void api.recognizeStop();
    setRunning(false);
    setPhase("idle");
    setLevel(0);
  };

  // 将识别结果各源原生曲目映射为统一操作行（同时保留原数组供 playNetease/playQq/playKugou 原生播放）
  const sourceGroups = useMemo(() => {
    if (!result) return [];
    const groups: {
      source: OnlineSource;
      label: string;
      rows: OnlineRow[];
      netease?: NeteaseTrack[];
      qq?: QqSong[];
      kugou?: KgSong[];
    }[] = [];

    if (selectedSources.includes("netease") || result.netease.length > 0) {
      groups.push({
        source: "netease",
        label: tr("网易云音乐", "NetEase"),
        netease: result.netease,
        rows: result.netease.map((t) => ({
          kind: "netease",
          id: t.id,
          name: t.name,
          artist: t.ar.map((a) => a.name).join(" / "),
          album: t.al?.name ?? "",
          cover: t.al?.picUrl ?? "",
          durationMs: t.dt,
          vip: t.fee === 1,
          mediaMid: "",
        })),
      });
    }
    if (selectedSources.includes("qq") || result.qq.length > 0) {
      groups.push({
        source: "qq",
        label: tr("QQ 音乐", "QQ Music"),
        qq: result.qq,
        rows: result.qq.map((t) => ({
          kind: "qq",
          id: t.id,
          name: t.name,
          artist: t.singer,
          album: t.album,
          cover: qqCover(t.albumMid),
          durationMs: t.durationMs,
          vip: t.vip,
          mediaMid: t.mediaMid,
        })),
      });
    }
    if (selectedSources.includes("kugou") || result.kugou.length > 0) {
      groups.push({
        source: "kugou",
        label: tr("酷狗音乐", "KuGou"),
        kugou: result.kugou,
        rows: result.kugou.map((t) => ({
          kind: "kugou",
          id: t.id,
          name: t.name,
          artist: t.singer,
          album: t.album,
          cover: t.cover,
          durationMs: t.durationMs,
          vip: t.vip,
          mediaMid: String(t.albumAudioId ?? ""),
        })),
      });
    }
    return groups;
  }, [result, selectedSources, tr]);

  const jumpSearchInSource = (src: OnlineSource, title: string, artist: string) => {
    const q = (artist ? `${title} ${artist}` : title).trim();
    if (!q) return;
    const st = useStore.getState();
    // 跳转前把目标源当前视图快照压入返回栈，确保点击返回能回到跳转前的默认发现页/上一次界面
    st.pushOnlineNav(src, {
      rec: st.onlineRec[src],
      kw: st.lastKw[src] ?? "",
      category: st.onlineTypedSearch[src].category,
      typedState: st.onlineTypedSearch[src],
      neteaseResults: st.neteaseResults,
      neteaseTotal: st.neteaseTotal,
      neteaseReqCount: st.neteaseReqCount,
      qqHasMore: st.qqHasMore,
      kugouHasMore: st.kugouHasMore,
      neteaseSearched: st.neteaseSearched,
      qqResults: st.qqResults,
      qqSearched: st.qqSearched,
      qqPage: st.qqPage,
      kugouResults: st.kugouResults,
      kugouSearched: st.kugouSearched,
      kugouPage: st.kugouPage,
    });
    // 清空目标源可能停留的榜单/歌单推荐态，避免搜索结果被旧 rec 遮盖
    st.setOnlineRec(src, null);
    // 顺手记入该源搜索历史
    try {
      const prev = loadSearchHistory(src);
      const next = [q, ...prev.filter((x) => x !== q)].slice(0, 12);
      localStorage.setItem(searchHistoryKeyOf(src), JSON.stringify(next));
    } catch {
      /* ignore */
    }
    setLastKw(src, q);
    setView(src);
    void searchOnlineTyped(src, q, "song", false);
  };

  const cardSurface = isSkeuo
    ? "skeuo-row rounded-2xl border border-[var(--line)]"
    : isLiquid
      ? "rounded-2xl bg-[var(--liquid-glass-bg-subtle)] border border-[var(--line)]"
      : "rounded-2xl bg-[var(--shade)]/60 border border-[var(--line)]";

  const statusText = (() => {
    if (!running) {
      return mode === "loopback"
        ? tr(
            "点击开始，自动监听电脑当前正在播放的音乐",
            "Click to listen to audio currently playing on this PC"
          )
        : tr(
            "点击开始，通过麦克风捕捉周围播放的音乐",
            "Click to capture surrounding music via microphone"
          );
    }
    if (phase === "identifying") {
      return tr("正在提取声纹特征并识别歌曲…", "Extracting audio fingerprint & identifying…");
    }
    if (phase === "matching") {
      return previewMeta
        ? tr(
            `已识别「${previewMeta.title}」，正在匹配所选音源…`,
            `Identified "${previewMeta.title}", matching selected sources…`
          )
        : tr("已识别曲目，正在匹配所选音源…", "Matched track, searching selected sources…");
    }
    if (!hasSignal && elapsedMs > 1200) {
      return mode === "loopback"
        ? tr(
            `未检测到本机音频输出（${(elapsedMs / 1000).toFixed(1)}s），请先播放音乐…`,
            `No playback sound detected (${(elapsedMs / 1000).toFixed(1)}s). Play a track…`
          )
        : tr(
            `声音较微弱（${(elapsedMs / 1000).toFixed(1)}s），请靠近音源…`,
            `Weak audio signal (${(elapsedMs / 1000).toFixed(1)}s), move closer…`
          );
    }
    return tr(
      `正在聆听${mode === "loopback" ? "本机播放音频" : "麦克风"}… ${(elapsedMs / 1000).toFixed(1)}s`,
      `Listening via ${mode === "loopback" ? "system audio" : "microphone"}… ${(elapsedMs / 1000).toFixed(1)}s`
    );
  })();

  const headerContent = (
    <div className="flex items-end justify-between gap-5 flex-wrap">
      <div className="min-w-0 anim-rise">
        <div className="flex items-center gap-2 text-[11px] text-[var(--ink-3)] tracking-[0.2em] mb-2">
          <AudioLines size={13} />
          {tr("听歌识曲 · 本机音频识别", "AUDIO RECOGNITION")}
        </div>
        <h1 className="text-[30px] font-extrabold leading-none tracking-tight text-[var(--ink)]">
          {tr("听到好歌，一键识曲", "Identify Any Song")}
        </h1>
        <p className="text-[12.5px] text-[var(--ink-2)] mt-3">
          {tr(
            "直接监听本机播放的声音（浏览器、视频、游戏或其它软件），自动匹配网易云 / QQ 音乐 / 酷狗曲源",
            "Listen directly to system playback audio and match playable tracks across NetEase, QQ Music & KuGou"
          )}
        </p>
      </div>

      {/* 监听模式 + 音源勾选 */}
      <div className="flex flex-wrap items-center gap-2.5 mb-1">
        <div className="inline-flex items-center p-1 rounded-xl bg-[var(--shade)] border border-[var(--line)]">
          <button
            disabled={running}
            onClick={() => setMode("loopback")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] transition-all cursor-pointer whitespace-nowrap ${
              mode === "loopback"
                ? "bg-[var(--accent)] text-[var(--accent-on)] font-semibold shadow-sm"
                : "text-[var(--ink-2)] hover:text-[var(--ink)]"
            }`}
          >
            <MonitorSpeaker size={13} />
            {tr("本机播放", "System Audio")}
          </button>
          <button
            disabled={running}
            onClick={() => setMode("mic")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] transition-all cursor-pointer whitespace-nowrap ${
              mode === "mic"
                ? "bg-[var(--accent)] text-[var(--accent-on)] font-semibold shadow-sm"
                : "text-[var(--ink-2)] hover:text-[var(--ink)]"
            }`}
          >
            <Mic size={13} />
            {tr("麦克风", "Microphone")}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <ViewShell
        uiTheme={uiTheme}
        header={headerContent}
        headerClass="px-8 pt-7 pb-4"
        liquidHeaderClass="px-5 pt-4 pb-4 shrink-0"
        bottomPadding={isSkeuo ? "pb-[96px]" : "pb-[86px]"}
      >
        {/* 音源选择条 */}
        <div
          className={
            isLiquid
              ? "flex items-center justify-between gap-3 px-5 py-2.5 border-b border-[var(--line)] bg-[var(--liquid-glass-bg-subtle)] shrink-0 flex-wrap"
              : "flex items-center justify-between gap-3 px-5 py-2.5 border-b border-[var(--line)] shrink-0 flex-wrap"
          }
        >
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[12px] text-[var(--ink-3)] mr-1">
              {tr("匹配音源：", "Match Sources:")}
            </span>
            {(
              [
                { id: "netease", label: tr("网易云", "NetEase"), icon: Cloud },
                { id: "qq", label: tr("QQ 音乐", "QQ Music"), icon: DiscAlbum },
                { id: "kugou", label: tr("酷狗", "KuGou"), icon: Music2 },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const on = selectedSources.includes(id);
              return (
                <button
                  key={id}
                  disabled={running}
                  onClick={() => toggleSource(id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-[12px] border transition-all cursor-pointer whitespace-nowrap ${
                    on
                      ? "bg-[var(--accent-weak)] border-[var(--accent-soft)] text-[var(--accent-strong)] font-medium"
                      : "bg-transparent border-[var(--line)] text-[var(--ink-3)] hover:text-[var(--ink)]"
                  }`}
                >
                  <Icon size={12.5} />
                  <span>{label}</span>
                  {on && <Check size={12} strokeWidth={2.5} />}
                </button>
              );
            })}
          </div>
          <span className="text-[11px] text-[var(--ink-3)]">
            {tr("识别后各音源结果独立展示，互不混淆", "Results stay strictly grouped per source")}
          </span>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-6">
          {/* 顶部声纹雷达卡片 */}
          <div className={`${cardSurface} p-6 flex flex-col items-center text-center relative overflow-hidden`}>
            {/* 呼吸光晕 */}
            <div
              className={`pointer-events-none absolute w-56 h-56 rounded-full blur-3xl transition-opacity duration-500 ${
                running ? "opacity-25 animate-pulse" : "opacity-10"
              }`}
              style={{
                background: "radial-gradient(circle, var(--accent) 0%, transparent 70%)",
                top: "50%",
                left: "50%",
                transform: "translate(-50%, -50%)",
              }}
            />

            {/* 核心识曲圆形按钮 */}
            <div className="relative my-2 flex items-center justify-center">
              {running && (
                <>
                  <span
                    className="absolute w-28 h-28 rounded-full border border-[var(--accent)]/40 animate-ping"
                    style={{ animationDuration: "1.8s" }}
                  />
                  <span
                    className="absolute w-36 h-36 rounded-full border border-[var(--accent)]/20 animate-ping"
                    style={{ animationDuration: "2.4s" }}
                  />
                </>
              )}
              <button
                onClick={running ? handleStop : handleStart}
                className="relative z-10 w-24 h-24 rounded-full flex flex-col items-center justify-center gap-1 cursor-pointer transition-transform hover:scale-105 active:scale-95 shadow-lg"
                style={{
                  background: running
                    ? "linear-gradient(135deg, #e0533f 0%, #c83e2b 100%)"
                    : "linear-gradient(135deg, var(--accent-strong) 0%, var(--accent) 100%)",
                  color: running ? "#fff" : "var(--accent-on)",
                  boxShadow: running
                    ? "0 10px 30px -6px rgba(224,83,63,0.55)"
                    : "0 10px 30px -6px var(--accent-soft)",
                }}
              >
                {running ? (
                  phase === "identifying" || phase === "matching" ? (
                    <Loader2 size={28} className="animate-spin" />
                  ) : (
                    <Square size={24} className="fill-current" />
                  )
                ) : (
                  <AudioLines size={30} />
                )}
                <span className="text-[11px] font-semibold">
                  {running ? tr("停止", "Stop") : tr("开始识曲", "Identify")}
                </span>
              </button>
            </div>

            {/* 实时 16 柱音频波形指示器 */}
            <div className="flex items-end justify-center gap-1.5 h-10 mt-3 mb-1">
              {BAR_WEIGHTS.map((w, idx) => {
                const dynamicH = running
                  ? Math.max(
                      6,
                      Math.round(
                        6 +
                          32 *
                            Math.min(
                              1,
                              level * w * (0.85 + 0.3 * Math.sin(elapsedMs / 130 + idx * 0.7))
                            )
                      )
                    )
                  : Math.round(6 + w * 6);
                return (
                  <span
                    key={idx}
                    className="w-1 rounded-full transition-[height,opacity] duration-75"
                    style={{
                      height: `${dynamicH}px`,
                      background: running ? "var(--accent)" : "var(--ink-3)",
                      opacity: running ? (hasSignal ? 0.92 : 0.4) : 0.25,
                    }}
                  />
                );
              })}
            </div>

            <div className="text-[13px] font-medium text-[var(--ink)] mt-1">{statusText}</div>

            {errorMsg && (
              <div className="mt-3 px-3.5 py-2 rounded-xl bg-red-500/10 border border-red-500/25 text-[12px] text-red-400 max-w-[540px]">
                {errorMsg}
              </div>
            )}
          </div>

          {/* 识别成功卡片 + 三大音源分栏匹配结果 */}
          {result && (
            <div className="space-y-4 anim-fade">
              {/* 识别出的曲目总览 */}
              <div className={`${cardSurface} p-4 flex items-center gap-4 flex-wrap`}>
                <CoverImg
                  src={result.recognized.cover}
                  seed={result.recognized.title}
                  className="w-16 h-16 rounded-xl shadow-[var(--cover-shadow-sm)] shrink-0"
                  iconSize={24}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold text-[var(--accent-strong)] uppercase tracking-wider">
                    {tr(
                      `识曲命中 · 耗时 ${(result.capturedMs / 1000).toFixed(1)}s`,
                      `Matched in ${(result.capturedMs / 1000).toFixed(1)}s`
                    )}
                  </div>
                  <div className="text-[18px] font-bold text-[var(--ink)] truncate mt-0.5">
                    {result.recognized.title}
                  </div>
                  <div className="text-[12.5px] text-[var(--ink-2)] truncate mt-0.5">
                    {result.recognized.artist}
                    {result.recognized.album ? ` · ${result.recognized.album}` : ""}
                  </div>
                </div>
                <button
                  className="btn-secondary !py-1.5 !px-3.5 shrink-0 whitespace-nowrap"
                  disabled={running}
                  onClick={handleStart}
                >
                  <RotateCcw size={13} />
                  {tr("再识一首", "Identify Again")}
                </button>
              </div>

              {/* 三大音源各自独立卡片 */}
              <div className="grid grid-cols-1 min-[1180px]:grid-cols-3 gap-4">
                {sourceGroups.map((group) => (
                  <div
                    key={group.source}
                    className={`${cardSurface} p-4 flex flex-col gap-2.5 min-w-0`}
                  >
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--line)]">
                      <div className="flex items-center gap-2 min-w-0">
                        {group.source === "netease" ? (
                          <Cloud size={15} className="text-[var(--accent)] shrink-0" />
                        ) : group.source === "qq" ? (
                          <DiscAlbum size={15} className="text-[var(--accent)] shrink-0" />
                        ) : (
                          <Music2 size={15} className="text-[var(--accent)] shrink-0" />
                        )}
                        <span className="text-[13.5px] font-bold text-[var(--ink)] truncate">
                          {group.label}
                        </span>
                        <span className="text-[11px] text-[var(--ink-3)] tabular-nums">
                          ({group.rows.length})
                        </span>
                      </div>
                      <button
                        className="text-[11.5px] text-[var(--ink-3)] hover:text-[var(--accent-strong)] inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0"
                        onClick={() =>
                          jumpSearchInSource(
                            group.source,
                            result.recognized.title,
                            result.recognized.artist
                          )
                        }
                        title={tr(`在${group.label}查看更多搜索结果`, `More on ${group.label}`)}
                      >
                        <Search size={11.5} />
                        {tr("更多", "More")}
                      </button>
                    </div>

                    {group.rows.length === 0 ? (
                      <div className="text-[12px] text-[var(--ink-3)] py-6 text-center">
                        {tr(`暂未在${group.label}找到匹配曲目`, `No matches on ${group.label}`)}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {group.rows.map((row, idx) => {
                          const active =
                            current?.kind === row.kind &&
                            (row.kind === "netease"
                              ? current.nid === row.id
                              : row.kind === "qq"
                                ? current.qid === row.id
                                : current.kgid === row.id);
                          const saved = !!savedOnline[`${row.kind}-${row.id}`];

                          const playThis = () => {
                            if (active) {
                              useStore.getState().togglePlay();
                              return;
                            }
                            if (group.source === "netease" && group.netease) {
                              playNetease(group.netease, idx);
                            } else if (group.source === "qq" && group.qq) {
                              playQq(group.qq, idx);
                            } else if (group.source === "kugou" && group.kugou) {
                              playKugou(group.kugou, idx);
                            }
                          };

                          return (
                            <div
                              key={`${row.kind}-${row.id}`}
                              onDoubleClick={playThis}
                              className={`group flex items-center gap-2.5 p-2 rounded-xl border transition-colors cursor-default ${
                                active
                                  ? "bg-[var(--accent-weak)] border-[var(--accent-soft)]"
                                  : "border-transparent hover:bg-[var(--shade-hover)]"
                              }`}
                            >
                              <div className="relative w-10 h-10 rounded-lg overflow-hidden shrink-0 shadow-sm">
                                <CoverImg
                                  src={row.cover}
                                  seed={row.name}
                                  small
                                  className="w-full h-full"
                                  iconSize={16}
                                />
                                <button
                                  className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white cursor-pointer"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    playThis();
                                  }}
                                  title={active && playing ? tr("暂停", "Pause") : tr("播放", "Play")}
                                >
                                  {active && playing ? (
                                    <Pause size={14} className="fill-current" />
                                  ) : (
                                    <Play size={14} className="fill-current ml-0.5" />
                                  )}
                                </button>
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className={`text-[12.5px] font-semibold truncate ${
                                      active ? "text-[var(--accent-strong)]" : "text-[var(--ink)]"
                                    }`}
                                    title={row.name}
                                  >
                                    {row.name}
                                  </span>
                                  {row.vip && (
                                    <span className="text-[9px] px-1 py-0.5 rounded bg-[var(--accent-weak)] text-[var(--accent-strong)] font-bold shrink-0 leading-none">
                                      VIP
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--ink-3)] truncate mt-0.5">
                                  {row.artist}
                                  {row.durationMs > 0 ? ` · ${fmtTime(row.durationMs)}` : ""}
                                </div>
                              </div>

                              <div className="flex items-center gap-0.5 shrink-0">
                                <button
                                  className="btn-ghost w-7 h-7"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleLikeOnline({
                                      kind: row.kind,
                                      id: row.id,
                                      name: row.name,
                                      artist: row.artist,
                                      album: row.album,
                                      cover: row.cover,
                                      durationMs: row.durationMs,
                                      mediaMid: row.mediaMid,
                                      vip: row.vip,
                                    });
                                  }}
                                  title={saved ? tr("取消喜欢", "Unlike") : tr("喜欢", "Favorite")}
                                >
                                  <Heart
                                    size={13.5}
                                    className={
                                      saved
                                        ? "fill-[#e0533f] text-[#e0533f]"
                                        : "text-[var(--ink-3)] hover:text-[var(--ink)]"
                                    }
                                  />
                                </button>
                                <button
                                  className="btn-ghost w-7 h-7"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const q =
                                      row.kind === "netease"
                                        ? { kind: "netease" as const, id: row.id as number }
                                        : {
                                            kind: row.kind as "qq" | "kugou",
                                            id: row.id as string,
                                          };
                                    playNext(q);
                                  }}
                                  title={tr("下一首播放", "Play Next")}
                                >
                                  <Play size={13} className="text-[var(--ink-3)] hover:text-[var(--ink)]" />
                                </button>
                                <button
                                  className="btn-ghost w-7 h-7"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setPickerRows([row]);
                                  }}
                                  title={tr("加入播放列表", "Add to Playlist")}
                                >
                                  <ListPlus size={13.5} className="text-[var(--ink-3)] hover:text-[var(--ink)]" />
                                </button>
                                <button
                                  className="btn-ghost w-7 h-7"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void downloadOnline({
                                      kind: row.kind,
                                      id: row.id,
                                      name: row.name,
                                      artist: row.artist,
                                      album: row.album,
                                      cover: row.cover,
                                      durationMs: row.durationMs,
                                      mediaMid: row.mediaMid,
                                    });
                                  }}
                                  title={tr("下载到本地", "Download")}
                                >
                                  <Download size={13.5} className="text-[var(--ink-3)] hover:text-[var(--ink)]" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 识曲历史记录 */}
          {history.length > 0 && (
            <div className={`${cardSurface} p-4`}>
              <div className="flex items-center justify-between gap-2 pb-3 mb-2 border-b border-[var(--line)]">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--ink)]">
                  <History size={14} className="text-[var(--accent)]" />
                  {tr("识曲记录", "Recognition History")}
                  <span className="text-[11.5px] font-normal text-[var(--ink-3)] tabular-nums">
                    ({history.length})
                  </span>
                </div>
                <button
                  className="btn-ghost !py-1 !px-2 text-[11.5px] text-[var(--ink-3)] hover:text-red-400"
                  onClick={() => {
                    setHistory([]);
                    saveHistory([]);
                  }}
                >
                  <Trash2 size={12} />
                  {tr("清空", "Clear")}
                </button>
              </div>
              <div className="grid grid-cols-1 min-[960px]:grid-cols-2 gap-2">
                {history.map((h) => (
                  <div
                    key={h.id}
                    className="flex items-center gap-3 p-2 rounded-xl hover:bg-[var(--shade-hover)] transition-colors"
                  >
                    <CoverImg
                      src={h.cover}
                      seed={h.title}
                      small
                      className="w-10 h-10 rounded-lg shrink-0 shadow-sm"
                      iconSize={16}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-[var(--ink)] truncate">
                        {h.title}
                      </div>
                      <div className="text-[11.5px] text-[var(--ink-3)] truncate">
                        {h.artist} · {fmtRelativeTime(h.at, tr)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {(
                        [
                          { id: "netease", label: tr("网易", "NE") },
                          { id: "qq", label: "QQ" },
                          { id: "kugou", label: tr("酷狗", "KG") },
                        ] as const
                      ).map((src) => (
                        <button
                          key={src.id}
                          className="px-2 py-1 rounded-lg text-[11px] bg-[var(--shade)] hover:bg-[var(--accent-weak)] text-[var(--ink-2)] hover:text-[var(--accent-strong)] transition-colors cursor-pointer"
                          onClick={() => jumpSearchInSource(src.id, h.title, h.artist)}
                          title={tr(`去${src.label}搜索此曲`, `Search on ${src.label}`)}
                        >
                          {src.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </ViewShell>

      <PlaylistPickerModal rows={pickerRows} onClose={() => setPickerRows(null)} />
    </>
  );
}
