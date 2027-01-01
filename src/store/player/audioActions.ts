//! 音频控制动作（音量节流/防抖、睡眠定时、倍速、EQ/DSP、歌词加载、系统媒体控制响应）。
import { api } from "../../api";
import { tr } from "../../i18n";
import type { Store } from "../contract";
import { buildShuffleOrder, cycleTransport, isColdRestoredSession, persistPlaySession } from "../playSession";
import { pushDesktopLyrics } from "../util";

type SetFn = (partial: Partial<Store> | ((s: Store) => Partial<Store>)) => void;
type GetFn = () => Store;

let volumeTimer: ReturnType<typeof setTimeout> | null = null;
let volumeLiveTimer: ReturnType<typeof setTimeout> | null = null;
let lastVolumeLiveAt = 0;
let pendingVolumeLive: number | null = null;
let sleepTimerRef: ReturnType<typeof setTimeout> | null = null;
let sleepQueueTarget = 0;
let sleepQueueCount = 0;
let eqTimer: ReturnType<typeof setTimeout> | null = null;
let lyricsRequestGen = 0;
let localRestoreKey: string | null = null;

type AudioActionKeys =
  | "setVolume"
  | "setSleepTimer"
  | "setSleepMode"
  | "setSpeed"
  | "bumpSleepQueueCount"
  | "sleepQueueReached"
  | "setEq"
  | "setReplayGain"
  | "setPitchPreserve"
  | "loadLyricsByKey"
  | "loadLyrics"
  | "applyMediaControl";

export function createAudioActions(set: SetFn, get: GetFn): Pick<Store, AudioActionKeys> {
  return {
  setVolume(v) {
    const vol = Math.max(0, Math.min(1, v));
    set({ volume: vol });
    // 1) 实时音频增益：30ms 节流（首尾双触发），拖动滑块与长按快捷键期间音量实时丝滑跟随，零 SQLite 锁竞争
    const now = performance.now();
    const elapsed = now - lastVolumeLiveAt;
    if (elapsed >= 30) {
      lastVolumeLiveAt = now;
      pendingVolumeLive = null;
      if (volumeLiveTimer) {
        clearTimeout(volumeLiveTimer);
        volumeLiveTimer = null;
      }
      api.setVolumeLive(vol).catch(() => {});
    } else {
      pendingVolumeLive = vol;
      if (!volumeLiveTimer) {
        volumeLiveTimer = setTimeout(() => {
          volumeLiveTimer = null;
          lastVolumeLiveAt = performance.now();
          if (pendingVolumeLive != null) {
            const target = pendingVolumeLive;
            pendingVolumeLive = null;
            api.setVolumeLive(target).catch(() => {});
          }
        }, 30 - elapsed);
      }
    }
    // 2) SQLite 持久化：400ms 尾部防抖落盘，仅在停止拖动后写一次数据库
    if (volumeTimer) clearTimeout(volumeTimer);
    volumeTimer = setTimeout(() => {
      volumeTimer = null;
      api.setVolume(vol).catch(() => {});
    }, 400);
  },

  setSleepTimer(min) {
    if (sleepTimerRef) {
      clearTimeout(sleepTimerRef);
      sleepTimerRef = null;
    }
    if (min == null) {
      set({ sleepAt: null, sleepStopAfterTrack: false, sleepStopAfterQueue: false });
      api.sleepTimerSet(0).catch(() => {});
      return;
    }
    const deadline = Date.now() + min * 60000;
    set({ sleepStopAfterTrack: false, sleepStopAfterQueue: false, sleepAt: deadline });
    // 同步截止时间给后端 monitor 线程，确保主窗口托盘挂起期间也能准时停播
    api.sleepTimerSet(deadline).catch(() => {});
    sleepTimerRef = setTimeout(() => {
      sleepTimerRef = null;
      if (get().sleepAt == null) return;
      set({ sleepAt: null, playing: false, pos: 0 });
      api.sleepTimerSet(0).catch(() => {});
      api.stop().catch(() => {});
      get().toast(tr("定时时间到，已停止播放", "Sleep timer ended, playback stopped"), "info");
    }, min * 60000);
  },

  setSleepMode(mode) {
    if (mode === "track") {
      // 两种模式互斥；到点模式也一并取消（用户显式选择了新模式）
      if (sleepTimerRef) {
        clearTimeout(sleepTimerRef);
        sleepTimerRef = null;
      }
      api.sleepTimerSet(0).catch(() => {});
      set({ sleepStopAfterTrack: true, sleepStopAfterQueue: false, sleepAt: null });
      get().toast(tr("将在播完当前歌曲后停止", "Will stop after current track"), "info");
    } else if (mode === "queue") {
      if (sleepTimerRef) {
        clearTimeout(sleepTimerRef);
        sleepTimerRef = null;
      }
      api.sleepTimerSet(0).catch(() => {});
      // 快照当前剩余待播曲数作为目标（而非整队长度），避免中间开启时多播一整圈
      const s = get();
      const order = s.shuffle && s.shuffleOrder.length === s.queue.length
        ? s.shuffleOrder : s.queue.map((_, i) => i);
      const rem = Math.max(1, order.slice(Math.max(0, order.indexOf(s.qIndex))).filter(i => {
        const q = s.queue[i];
        return i === s.qIndex || (q && s.unavailable[`${q.kind}:${q.id}`] == null);
      }).length);
      sleepQueueTarget = get().queue.length > 0 ? rem : 0;
      sleepQueueCount = 0;
      set({ sleepStopAfterTrack: false, sleepStopAfterQueue: true, sleepAt: null });
      get().toast(
        sleepQueueTarget > 0
          ? tr(
              `将在播完当前列表（剩 ${sleepQueueTarget} 首）后停止`,
              `Will stop after current queue (${sleepQueueTarget} tracks left)`
            )
          : tr("将在播完当前列表后停止", "Will stop after current queue"),
        "info"
      );
    } else {
      set({ sleepStopAfterTrack: false, sleepStopAfterQueue: false });
    }
  },

  setSpeed(v) {
    set({ speed: v });
    api.setSpeed(v).catch(() => {});
  },

  /** 睡眠“播完列表”已播计数（ended 事件每次消费时 +1；uiSlice 调用） */
  bumpSleepQueueCount() {
    sleepQueueCount += 1;
  },
  /** 睡眠“播完列表”是否已到目标 */
  sleepQueueReached(): boolean {
    return sleepQueueTarget > 0 && sleepQueueCount >= sleepQueueTarget;
  },

  setEq(gains, enabled, preamp, antiClip) {
    const nextPreamp = preamp ?? get().eqPreamp;
    const nextAntiClip = antiClip ?? get().eqAntiClip;
    set({
      eqGains: [...gains],
      eqEnabled: enabled,
      eqPreamp: nextPreamp,
      eqAntiClip: nextAntiClip,
    });
    // 拖动滑块每个中间值都会调到这里：防抖 150ms 只发最后一帧，
    // 避免一次拖动发几十次 set_eq IPC（后端每帧都要重算滤波器）
    if (eqTimer) clearTimeout(eqTimer);
    eqTimer = setTimeout(() => {
      eqTimer = null;
      api.setEq(gains, enabled, nextPreamp, nextAntiClip).catch(() => {});
    }, 150);
  },

  setReplayGain(enabled) {
    const prev = get().replayGain;
    set({ replayGain: enabled });
    api.setAudioDsp({ replayGain: enabled }).catch((e) => {
      set({ replayGain: prev });
      get().toast(String(e), "error");
    });
  },

  setPitchPreserve(enabled) {
    const prev = get().pitchPreserve;
    set({ pitchPreserve: enabled });
    api.setAudioDsp({ pitchPreserve: enabled }).catch((e) => {
      set({ pitchPreserve: prev });
      get().toast(String(e), "error");
    });
  },
  // ---------- 歌词 ----------

  async loadLyricsByKey(key, localOnly = false) {
    // 同 key 且已在加载/已加载：跳过（防止 pos 事件高频触发重复请求）；
    // 用单调代际号消除 A→B→A 切歌时的 ABA 竞态
    if (get().lyricsFor === key && !(get().lyricsLoading && !localOnly && localRestoreKey === key)) return;
    localRestoreKey = localOnly ? key : null;
    const myGen = ++lyricsRequestGen;
    set({ lyricsLoading: true, lyricsFor: key, lyrics: null });
    const [kind, ...rest] = key.split("-");
    const id = rest.join("-");
    try {
      const payload =
        kind === "net"
          ? await api.neteaseLyric(Number(id))
          : kind === "qq"
            ? await api.qqLyric(id)
            : kind === "kug"
              ? await api.kugouLyric(id)
              : kind === "nd"
                ? await api.navidromeLyric(id)
                : kind === "bili"
                  ? await api.biliLyric(id)
                  : await api.getLyrics(Number(id), localOnly);
      if (myGen === lyricsRequestGen && get().lyricsFor === key) {
        set({ lyrics: payload, lyricsLoading: false, lyricsFor: localOnly && !payload.lines.length ? null : key });
        pushDesktopLyrics(get());
      }
    } catch {
      // lyricsFor 一并清空：留着 key 会把后续所有重试拦在
      // "if (get().lyricsFor === key) return" 上——一次网络抖动，
      // 这首歌的歌词直到切歌都出不来
      if (myGen === lyricsRequestGen && get().lyricsFor === key) {
        set({ lyricsLoading: false, lyrics: null, lyricsFor: null });
        void pushDesktopLyrics(get());
      }
    }
  },

  async loadLyrics(trackId) {
    get().loadLyricsByKey(`track-${trackId}`);
  },

  applyMediaControl(action, value) {
    const s = get();
    switch (action) {
      case "cycle_transport": {
        const next = cycleTransport(s);
        set({
          ...next,
          shuffleOrder: next.shuffle
            ? (s.shuffle ? s.shuffleOrder : buildShuffleOrder(s.queue.length, s.qIndex))
            : [],
        });
        persistPlaySession(get());
        break;
      }
      case "dock_lyrics":
        void s.setTaskbarLyrics(true, true).then((ready) => {
          if (ready && get().taskbarLyricsOn) void get().closeDesktopLyrics();
        });
        break;
      case "float_lyrics":
        void s.openDesktopLyrics().then(() => {
          if (get().desktopLyricsOn) void get().setTaskbarLyrics(false);
        });
        break;
      case "taskbar_lyrics_off":
        void s.setTaskbarLyrics(false);
        break;
      case "play":
        if (!s.playing) {
          if (!s.current || isColdRestoredSession() || (s.queueFinished && s.queue.length)) {
            s.togglePlay();
          } else {
            api.resume().catch(() => {});
          }
        }
        break;
      case "pause":
        if (s.playing) api.pause().catch(() => {});
        break;
      case "toggle":
        s.togglePlay();
        break;
      case "next":
        s.next(false);
        break;
      case "prev":
        s.prev();
        break;
      case "stop":
        api.stop().catch(() => {});
        break;
      case "seek_fwd":
        s.seekForward(value ?? 5000);
        break;
      case "seek_back":
        s.seekBackward(value ?? 5000);
        break;
      case "set_pos":
        if (value != null) s.seek(value);
        break;
      case "show":
        break;
      case "volume_sync":
        if (value != null && Number.isFinite(value)) {
          set({ volume: Math.max(0, Math.min(1, value)) });
        }
        break;
      case "like_current": {
        const cur = s.current;
        if (!cur) break;
        if (cur.kind === "track" && cur.id != null) {
          s.toggleLike(cur.id);
        } else if (cur.kind === "netease" && cur.nid != null) {
          void s.toggleLikeOnline({
            kind: "netease",
            id: cur.nid,
            name: cur.title,
            artist: cur.artist,
            album: cur.album,
            cover: cur.cover,
            durationMs: cur.durationMs,
          });
        } else if (cur.kind === "qq" && cur.qid != null) {
          void s.toggleLikeOnline({
            kind: "qq",
            id: cur.qid,
            name: cur.title,
            artist: cur.artist,
            album: cur.album,
            cover: cur.cover,
            durationMs: cur.durationMs,
          });
        } else if (cur.kind === "kugou" && cur.kgid != null) {
          void s.toggleLikeOnline({
            kind: "kugou",
            id: cur.kgid,
            name: cur.title,
            artist: cur.artist,
            album: cur.album,
            cover: cur.cover,
            durationMs: cur.durationMs,
          });
        } else if ((cur.kind === "bilibili" || cur.kind === "navidrome") && cur.qid != null) {
          void s.toggleLikeOnline({
            kind: cur.kind,
            id: cur.qid,
            name: cur.title,
            artist: cur.artist,
            album: cur.album,
            cover: cur.cover,
            durationMs: cur.durationMs,
          });
        }
        break;
      }
      case "dlyrics_toggle":
        if (!s.desktopLyricsOn) {
          s.openDesktopLyrics();
        } else if (s.desktopLyricsLock) {
          s.unlockDesktopLyrics();
        } else {
          s.closeDesktopLyrics();
        }
        break;
    }
  },
  };
}
