//! 播放器域：播放队列、切歌/上一首/自动跳过失败项、进度与音量倍速、均衡器、歌词加载。
import type { StateCreator } from "zustand";
import { api } from "../../api";
import { tr } from "../../i18n";
import type { CurrentTrack, PlaylistEntryMeta, QueueItem } from "../../types";
import type { Store } from "../contract";
import { capOnlineCache, pinnedIdsOf } from "../onlineCache";
import {
  advanceQueue,
  buildShuffleOrder,
  clearColdRestoredSession,
  maybeExtendQueue,
  incVipFailStreak,
  getPendingColdSeekMs,
  isColdRestoredSession,
  peekNextIdx,
  persistPlaySession,
  resetVipFailStreak,
  setColdRestoredSession,
  setPendingColdSeekMs,
  titleOfQueueItem,
} from "../playSession";
import { pushDesktopLyrics } from "../util";

let playRequestGen = 0;
let seekRequestGen = 0;

type Fields = Pick<
  Store,
  | "current"
  | "playing"
  | "pos"
  | "dur"
  | "playSeq"
  | "loadingTrack"
  | "queue"
  | "qIndex"
  | "upNextCount"
  | "shuffleOrder"
  | "history"
  | "volume"
  | "speed"
  | "repeat"
  | "shuffle"
  | "eqGains"
  | "eqEnabled"
  | "eqPreamp"
  | "eqAntiClip"
  | "replayGain"
  | "pitchPreserve"
  | "unavailable"
  | "failStreak"
  | "failToastId"
  | "playingSourceId"
  | "scrubbing"
  | "sleepAt"
  | "sleepStopAfterTrack"
  | "sleepStopAfterQueue"
  | "setSleepMode"
  | "bumpSleepQueueCount"
  | "sleepQueueReached"
  | "clearQueueFromCurrent"
  | "dedupeQueue"
  | "queueExtender"
  | "lyrics"
  | "lyricsLoading"
  | "lyricsFor"
  | "playTracks"
  | "enqueueAndPlay"
  | "playSourceItem"
  | "playEntries"
  | "playQueueIndex"
  | "setQueueExtender"
  | "reportPlaybackFailure"
  | "entryToQueueItem"
  | "togglePlay"
  | "queueFinished"
  | "next"
  | "prev"
  | "seek"
  | "seekForward"
  | "seekBackward"
  | "setScrubbing"
  | "setVolume"
  | "setSleepTimer"
  | "setSpeed"
  | "setRepeat"
  | "toggleShuffle"
  | "setEq"
  | "setReplayGain"
  | "setPitchPreserve"
  | "addToQueue"
  | "addManyToQueue"
  | "playNext"
  | "removeQueueItem"
  | "reorderQueue"
  | "saveQueueAsPlaylist"
  | "clearQueue"
  | "jumpTo"
  | "loadLyricsByKey"
  | "loadLyrics"
  | "applyMediaControl"
>;

import { createAudioActions } from "./audioActions";
import { createQueueActions } from "./queueActions";

export const createPlayerSlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  current: null,
  playing: false,
  pos: 0,
  dur: 0,
  queueFinished: false,
  playSeq: 0,
  loadingTrack: null,
  scrubbing: false,
  queue: [],
  queueExtender: null,
  qIndex: 0,
  upNextCount: 0,
  shuffleOrder: [],
  history: [],
  volume: 0.8,
  sleepAt: null,
  sleepStopAfterTrack: false,
  sleepStopAfterQueue: false,
  speed: 1,
  repeat: "off",
  shuffle: false,
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  eqEnabled: false,
  eqPreamp: 0,
  eqAntiClip: true,
  replayGain: false,
  pitchPreserve: true,
  lyrics: null,
  lyricsLoading: false,
  lyricsFor: null,
  unavailable: {},
  failStreak: 0,
  failToastId: null,
  playingSourceId: null,
  // ---------- 播放 ----------

  playTracks(tracks, idx) {
    if (!tracks.length) return;
    clearColdRestoredSession();
    resetVipFailStreak();
    const queue: QueueItem[] = tracks.map((t) => ({ kind: "track", id: t.id }));
    const target = Math.max(0, Math.min(idx, queue.length - 1));
    set((s) => ({
      queue,
      qIndex: target,
      upNextCount: 0,
      shuffleOrder: s.shuffle ? buildShuffleOrder(queue.length, target) : [],
      history: [],
      failStreak: 0,
      failToastId: null,
      // 队列被整体替换：此前在线列表注册的续页器上下文已失效，必须注销
      //（其尾部校验依赖旧队列尾条，巧合匹配时会把无关歌曲续进新队列）
      queueExtender: null,
    }));
    get().playQueueIndex(target);
  },
  enqueueAndPlay(tracks) {
    if (!tracks.length) return;
    clearColdRestoredSession();
    const newItems: QueueItem[] = tracks.map((t) => ({ kind: "track", id: t.id }));
    const { queue, qIndex, history, tracks: existingTracks } = get();

    // 补齐 tracks 缓存，确保播放器/列表能显示元数据
    const existingIds = new Set(existingTracks.map((t) => t.id));
    const mergedTracks = [...existingTracks];
    for (const t of tracks) {
      if (!existingIds.has(t.id)) {
        mergedTracks.push(t);
        existingIds.add(t.id);
      }
    }

    const target = queue.length;
    const nextQueue = [...queue, ...newItems];
    set((s) => ({
      tracks: mergedTracks,
      queue: nextQueue,
      qIndex: target,
      upNextCount: 0,
      shuffleOrder: s.shuffle ? buildShuffleOrder(nextQueue.length, target) : [],
      history: [...history.slice(-50), qIndex],
      failStreak: 0,
      failToastId: null,
    }));
    get().playQueueIndex(target);
  },
  playSourceItem(s) {
    resetVipFailStreak();
    clearColdRestoredSession();
    const queue: QueueItem[] = [{ kind: "url", id: s.id }];
    set(() => ({
      playingSourceId: s.id,
      queue,
      qIndex: 0,
      upNextCount: 0,
      shuffleOrder: [0],
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    get().playQueueIndex(0);
  },
  playEntries(entries: PlaylistEntryMeta[], idx: number) {
    clearColdRestoredSession();
    resetVipFailStreak();
    const queue: QueueItem[] = [];
    // 按需懒克隆：纯本地列表不克隆/淘汰 5 份在线元数据缓存，避免无谓的 GC 与对象拷贝
    let neteaseCache: Store["neteaseCache"] | null = null;
    let qqCache: Store["qqCache"] | null = null;
    let kugouCache: Store["kugouCache"] | null = null;
    let biliCache: Store["biliCache"] | null = null;
    let ndCache: Store["ndCache"] | null = null;
    const st0 = get();
    for (const e of entries) {
      if (e.kind === "local" && e.trackId != null) {
        queue.push({ kind: "track", id: e.trackId });
      } else if (e.kind === "netease" && e.onlineId) {
        const idNum = Number(e.onlineId);
        if (!neteaseCache) neteaseCache = { ...st0.neteaseCache };
        neteaseCache[idNum] = {
          id: idNum,
          name: e.title,
          ar: [{ name: e.artist }],
          al: { name: e.album, picUrl: e.cover },
          dt: Math.round(e.duration * 1000),
          fee: e.vip ? 1 : 0,
        };
        queue.push({ kind: "netease", id: idNum });
      } else if (e.kind === "qq" && e.onlineId) {
        // e.cover 为完整封面 URL，最后一段即 albumMid
        const albumMid = e.cover.match(/M000([0-9A-Za-z]+)\.jpg?/)?.[1] ?? "";
        if (!qqCache) qqCache = { ...st0.qqCache };
        qqCache[e.onlineId] = {
          id: e.onlineId,
          name: e.title,
          singer: e.artist,
          album: e.album,
          albumMid,
          mediaMid: e.mediaMid ?? "",
          durationMs: Math.round(e.duration * 1000),
          vip: e.vip ?? false,
        };
        queue.push({ kind: "qq", id: e.onlineId });
      } else if (e.kind === "kugou" && e.onlineId) {
        if (!kugouCache) kugouCache = { ...st0.kugouCache };
        kugouCache[e.onlineId] = {
          id: e.onlineId,
          name: e.title,
          singer: e.artist,
          album: e.album,
          durationMs: Math.round(e.duration * 1000),
          cover: e.cover,
          vip: e.vip ?? false,
          // media_mid 列存专辑音频 ID（播放/导入时写入），恢复播放可用
          albumAudioId: Number(e.mediaMid) || 0,
        };
        queue.push({ kind: "kugou", id: e.onlineId });
      } else if (e.kind === "bilibili" && e.onlineId) {
        if (!biliCache) biliCache = { ...st0.biliCache };
        biliCache[e.onlineId] = {
          rid: e.onlineId,
          title: e.title,
          artist: e.artist,
          album: e.album,
          cover: e.cover,
          durationMs: Math.round(e.duration * 1000),
        };
        queue.push({ kind: "bilibili", id: e.onlineId });
      } else if (e.kind === "navidrome" && e.onlineId) {
        if (!ndCache) ndCache = { ...st0.ndCache };
        ndCache[e.onlineId] = {
          title: e.title,
          artist: e.artist,
          album: e.album,
          cover: e.cover,
          durationMs: Math.round(e.duration * 1000),
        };
        queue.push({ kind: "navidrome", id: e.onlineId });
      }
    }
    let target = Math.max(0, Math.min(idx, queue.length - 1));
    // 双击已知失败的曲目：从点击处向后找第一个可播项（全是坏项则停在原地提示）
    const avail = queue.findIndex(
      (q, i) => i >= target && st0.unavailable[`${q.kind}:${q.id}`] == null
    );
    if (avail >= 0) target = avail;
    const pinOf = (kind: string) =>
      pinnedIdsOf(kind, { queue, likedOnline: st0.likedOnline });
    set((s) => ({
      ...(neteaseCache
        ? { neteaseCache: capOnlineCache("netease", neteaseCache, s.neteaseCache, pinOf("netease")) }
        : {}),
      ...(qqCache ? { qqCache: capOnlineCache("qq", qqCache, s.qqCache, pinOf("qq")) } : {}),
      ...(kugouCache
        ? { kugouCache: capOnlineCache("kugou", kugouCache, s.kugouCache, pinOf("kugou")) }
        : {}),
      ...(ndCache ? { ndCache: capOnlineCache("nd", ndCache, s.ndCache, pinOf("navidrome")) } : {}),
      ...(biliCache
        ? { biliCache: capOnlineCache("bili", biliCache, s.biliCache, pinOf("bilibili")) }
        : {}),
      queue,
      qIndex: target,
      upNextCount: 0,
      shuffleOrder: s.shuffle ? buildShuffleOrder(queue.length, target) : [],
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    if (queue.length) get().playQueueIndex(target);
  },

  entryToQueueItem(e) {
    if (e.kind === "local" && e.trackId != null) {
      return { kind: "track", id: e.trackId };
    }
    if (e.kind === "netease" && e.onlineId) {
      const idNum = Number(e.onlineId);
      if (!Number.isFinite(idNum) || idNum <= 0) return null;
      const neteaseCache = { ...get().neteaseCache };
      neteaseCache[idNum] = {
        id: idNum,
        name: e.title,
        ar: [{ name: e.artist }],
        al: { name: e.album, picUrl: e.cover },
        dt: Math.round(e.duration * 1000),
        fee: e.vip ? 1 : 0,
      };
      set({ neteaseCache: capOnlineCache("netease", neteaseCache, get().neteaseCache, pinnedIdsOf("netease", get())) });
      return { kind: "netease", id: idNum };
    }
    if (e.kind === "qq" && e.onlineId) {
      const albumMid = e.cover.match(/M000([0-9A-Za-z]+)\.jpg?/)?.[1] ?? "";
      const qqCache = { ...get().qqCache };
      qqCache[e.onlineId] = {
        id: e.onlineId,
        name: e.title,
        singer: e.artist,
        album: e.album,
        albumMid,
        mediaMid: e.mediaMid ?? "",
        durationMs: Math.round(e.duration * 1000),
        vip: e.vip ?? false,
      };
      set({ qqCache: capOnlineCache("qq", qqCache, get().qqCache, pinnedIdsOf("qq", get())) });
      return { kind: "qq", id: e.onlineId };
    }
    if (e.kind === "kugou" && e.onlineId) {
      const kugouCache = { ...get().kugouCache };
      kugouCache[e.onlineId] = {
        id: e.onlineId,
        name: e.title,
        singer: e.artist,
        album: e.album,
        durationMs: Math.round(e.duration * 1000),
        cover: e.cover,
        vip: e.vip ?? false,
        albumAudioId: Number(e.mediaMid) || 0,
      };
      set({ kugouCache: capOnlineCache("kugou", kugouCache, get().kugouCache, pinnedIdsOf("kugou", get())) });
      return { kind: "kugou", id: e.onlineId };
    }
    if (e.kind === "bilibili" && e.onlineId) {
      const biliCache = { ...get().biliCache };
      biliCache[e.onlineId] = {
        rid: e.onlineId,
        title: e.title,
        artist: e.artist,
        album: e.album,
        cover: e.cover,
        durationMs: Math.round(e.duration * 1000),
      };
      set({ biliCache: capOnlineCache("bili", biliCache, get().biliCache, pinnedIdsOf("bilibili", get())) });
      return { kind: "bilibili", id: e.onlineId };
    }
    if (e.kind === "navidrome" && e.onlineId) {
      const ndCache = { ...get().ndCache };
      ndCache[e.onlineId] = {
        title: e.title,
        artist: e.artist,
        album: e.album,
        cover: e.cover,
        durationMs: Math.round(e.duration * 1000),
      };
      set({ ndCache: capOnlineCache("nd", ndCache, get().ndCache, pinnedIdsOf("navidrome", get())) });
      return { kind: "navidrome", id: e.onlineId };
    }
    return null;
  },

  setQueueExtender(fn) {
    set({ queueExtender: fn });
    if (fn) maybeExtendQueue(set, get);
  },

  /** 播放中的音频下载失败（player://download-failed → ended）计入连跳统计。
   *  与 playQueueIndex 内部的 fail() 同一套分类与熔断：登录过期只提示；
   *  无版权/下架置灰；VIP 连续失败熔断；一般失败连跳达上限即停止。 */
  reportPlaybackFailure(msg) {
    const retryCold = getPendingColdSeekMs() != null && !get().playing;
    set({ loadingTrack: null });
    clearColdRestoredSession();
    const st = get();
    const i = st.qIndex;
    const item = st.queue[i];
    if (!item) return;
    const needRelogin =
      /登录已过期|请重新登录|未登录|session expired|not logged in|please log in|sign in/i.test(
        msg
      );
    const permanent =
      !needRelogin &&
      /无版权|下架|已失效|信息失效|copyright|unavailable|removed|taken down/i.test(
        msg
      );
    const vipRelated =
      !needRelogin &&
      /VIP|会员|付费|权益|membership|entitlement|paid|purchase|premium/i.test(
        msg
      );
    const key = `${item.kind}:${item.id}`;
    set((s) => ({
      unavailable: permanent ? { ...s.unavailable, [key]: msg } : s.unavailable,
      failStreak: s.failStreak + 1,
    }));
    const streak = get().failStreak;
    const title = titleOfQueueItem(item, get());
    const text = needRelogin
      ? msg
      : streak > 1
        ? tr(
            `已连续 ${streak} 首播放失败（最近：「${title}」${msg}）`,
            `${streak} tracks failed in a row (latest: "${title}" ${msg})`
          )
        : tr(
            `「${title}」播放失败：${msg}`,
            `Failed to play "${title}": ${msg}`
          );
    const prev = get().failToastId;
    if (prev != null) get().dismissToast(prev);
    set({ failToastId: get().toast(text, "error") });
    if (needRelogin) {
      if (!st.playing) setColdRestoredSession(true);
      return;
    }
    if (vipRelated) {
      const vipStreak = incVipFailStreak();
      if (vipStreak >= 3) {
        api.stop().catch(() => {});
        set({ playing: false, pos: retryCold ? st.pos : 0 });
        setColdRestoredSession(true);
        get().toast(
          tr(
            `已连续 ${vipStreak} 首 VIP/付费曲目无法播放——账号会员可能已过期，已停止自动跳歌`,
            `${vipStreak} VIP/paid tracks failed in a row — membership may have expired, auto-skip stopped`
          ),
          "error"
        );
        return;
      }
    }
    if (streak < Math.min(get().queue.length, 8)) {
      get().next(true, false, true);
    } else {
      api.stop().catch(() => {});
      set({ playing: false, pos: retryCold ? st.pos : 0 });
      setColdRestoredSession(true);
      get().toast(
        tr(
          `已连续 ${streak} 首无法播放——已停止自动跳歌，请检查网络或登录状态后重试`,
          `${streak} tracks failed to play — auto-skip stopped; check your network or login status and retry`
        ),
        "error"
      );
    }
  },
  playQueueIndex(i, resume = false) {
    if (!resume) clearColdRestoredSession();
    const { queue } = get();
    const item = queue[i];
    if (!item) return;
    const myPlayGen = ++playRequestGen;
    set({ loadingTrack: item });
    // 任何一次开播都解除“队列已播完”标记
    if (get().queueFinished) set({ queueFinished: false });

    maybeExtendQueue(set, get);
    // 维护“正在播放的自定义音源 id”（供 SourcesView 高亮；非 url 播放时清除）
    if (item.kind === "url") set({ playingSourceId: item.id });
    else if (get().playingSourceId != null) set({ playingSourceId: null });

    // IPC 返回仅表示已受理。真正开播由 player://state 确认。
    const fail = (msg: string) => {
      if (myPlayGen === playRequestGen && get().loadingTrack === item && msg !== "PLAY_SUPERSEDED" && get().queue[get().qIndex] === item) {
        get().reportPlaybackFailure(msg);
      }
    };

    if (item.kind === "track") {
      api.playTrack(item.id).catch((e) => fail(String(e)));
    } else if (item.kind === "netease") {
      const t = get().neteaseCache[item.id];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      api
        .neteasePlay({
          id: t.id,
          title: t.name,
          artist: t.ar.map((a) => a.name).join(" / "),
          album: t.al?.name ?? "",
          cover: t.al?.picUrl ?? "",
          durationMs: t.dt,
        })
        .catch((e) => fail(String(e)));
    } else if (item.kind === "qq") {
      const t = get().qqCache[item.id];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      api
        .qqPlay({
          songmid: t.id,
          title: t.name,
          artist: t.singer,
          album: t.album,
          albumMid: t.albumMid,
          mediaMid: t.mediaMid,
          durationMs: t.durationMs,
          vip: t.vip ?? false,
        })
        .catch((e) => fail(String(e)));
    } else if (item.kind === "kugou") {
      const t = get().kugouCache[item.id];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      api
        .kugouPlay({
          hash: t.id,
          title: t.name,
          artist: t.singer,
          album: t.album,
          cover: t.cover,
          durationMs: t.durationMs,
          vip: t.vip ?? false,
          albumAudioId: t.albumAudioId ?? 0,
          albumId: t.albumId ?? 0,
          hqHash: t.hqHash ?? "",
          sqHash: t.sqHash ?? "",
          superHash: t.superHash ?? "",
        })
        .catch((e) => fail(String(e)));
    } else if (item.kind === "navidrome") {
      const t = get().ndCache[item.id as string];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      const server = localStorage.getItem("navidrome.ui.server") ?? "";
      const username = localStorage.getItem("navidrome.ui.username") ?? "";
      api
        .navidromePlay(server, username, {
          id: item.id as string,
          title: t.title,
          artist: t.artist,
          album: t.album,
          cover: t.cover,
          durationMs: t.durationMs,
        })
        .catch((e) => fail(String(e)));
    } else if (item.kind === "bilibili") {
      const t = get().biliCache[item.id as string];
      if (!t) {
        fail(tr("曲目信息缺失，请重试", "Missing track metadata, please retry"));
        return;
      }
      api
        .bilibiliPlay({
          rid: t.rid,
          title: t.title,
          artist: t.artist,
          album: t.album,
          cover: t.cover,
          durationMs: t.durationMs,
        })
        .catch((e) => fail(String(e)));
    } else if (item.kind === "url") {
      api.playSource(item.id).catch((e) => fail(String(e)));
    }
  },
  togglePlay() {
    const { current, queue, qIndex, tracks } = get();
    if (!current) {
      if (queue.length) {
        const target = Math.max(0, Math.min(qIndex, queue.length - 1));
        if (target !== qIndex) set({ qIndex: target });
        get().playQueueIndex(target);
      } else if (tracks.length) {
        get().playTracks(tracks.filter((t) => !t.missing), 0);
      }
      return;
    }
    // 冷启动恢复的上次听歌现场：后端引擎尚未装载音频流，首次点播放直接按当前索引装载并跳转至上次进度
    if (isColdRestoredSession() && !get().playing && queue.length) {
      setColdRestoredSession(false);
      const savedPos = get().pos;
      setPendingColdSeekMs(savedPos > 1000 ? savedPos : null);
      get().playQueueIndex(Math.max(0, Math.min(qIndex, queue.length - 1)), true);
      return;
    }
    // 队列已自然播完：按“播放”= 从队列第一首（随机模式为洗牌首项）重新开始
    if (get().queueFinished && queue.length) {
      const st = get();
      const firstIdx =
        st.shuffle && queue.length > 1
          ? buildShuffleOrder(queue.length, -1, st.qIndex)[0] ?? 0
          : 0;
      set((s) => ({
        qIndex: firstIdx,
        shuffleOrder: s.shuffle ? buildShuffleOrder(queue.length, firstIdx) : [],
      }));
      get().playQueueIndex(firstIdx);
      return;
    }
    api.playPause().catch((e) => get().toast(String(e), "error"));
  },

  next(auto = false, ended = false, bypassRepeatOne = false) {
    const st0 = get();
    const { queue } = st0;
    if (!queue.length) return;

    const idx = peekNextIdx(st0, auto, bypassRepeatOne);
    if (idx == null) {
      if (!ended && !bypassRepeatOne) return;
      set({ playing: false, pos: 0, queueFinished: true });
      api.stop().catch(() => {});
      return;
    }
    clearColdRestoredSession();
    set((s) => advanceQueue(s, idx));
    get().playQueueIndex(idx);
  },
  prev() {
    const { queue, qIndex, shuffle, history } = get();
    if (!queue.length) return;
    // shuffle：按播放历史回跳——history 是每次切歌记录的"来时的位置"，
    // 逐个弹出直到找到可播项；历史耗尽再走常规回绕（此后 prev 继续回绕）
    if (shuffle && history.length > 0) {
      let h = [...history];
      let guard = h.length;
      while (guard-- > 0) {
        const last = h[h.length - 1];
        h = h.slice(0, -1);
        const item = last >= 0 ? queue[last] : undefined;
        if (
          item &&
          get().unavailable[`${item.kind}:${item.id}`] == null
        ) {
          set({ qIndex: last, history: h, upNextCount: 0 });
          get().playQueueIndex(last);
          return;
        }
      }
    }
    // 直接切到上一曲（到列表头则回绕到最后一首），跳过已知失败项
    let idx = qIndex > 0 ? qIndex - 1 : queue.length - 1;
    let guard = queue.length;
    while (guard-- > 0) {
      const q = queue[idx];
      if (get().unavailable[`${q.kind}:${q.id}`] == null) break;
      idx = idx > 0 ? idx - 1 : queue.length - 1;
    }
    if (get().unavailable[`${queue[idx].kind}:${queue[idx].id}`] != null) return;
    set((s) => ({ qIndex: idx, upNextCount: 0, history: [...s.history.slice(-50), s.qIndex] }));
    get().playQueueIndex(idx);
  },

  setScrubbing(v) {
    if (v) seekRequestGen += 1;
    set({ scrubbing: v });
  },

  seek(ms) {
    if (isColdRestoredSession()) {
      // 冷恢复暂停态下用户先拖了进度条：更新待恢复起点，点播放时直达新位置
      setPendingColdSeekMs(Math.max(0, Math.round(ms)));
      set({ pos: ms, scrubbing: false });
      pushDesktopLyrics(get());
      persistPlaySession(get());
      return;
    }
    // 冷启恢复加载中途若用户主动拖动/跳转进度，取消旧的待恢复定位，避免 player://state 到达后回弹旧点
    setPendingColdSeekMs(null);
    const mySeekGen = ++seekRequestGen;
    // scrubbing 保持锁定直到本次后端 seek 完成（FLAC 重建耗时数百 ms）；
    // 若期间开始了新一轮拖动，旧请求的 finally 不会误解新锁
    set({ pos: ms, scrubbing: true });
    // 暂停中拖动进度条不会有后续 pos 事件帧（引擎只在播放中发）：
    // 主动推一帧，否则桌面歌词停在旧行不动
    pushDesktopLyrics(get());
    api
      .seek(Math.round(ms))
      .catch((e) => get().toast(tr(`跳转失败：${e}`, `Seek failed: ${e}`), "error"))
      .finally(() => {
        if (mySeekGen === seekRequestGen) set({ scrubbing: false });
      });
  },

  seekForward(stepMs = 5000) {
    if (!get().current) return;
    const { pos, dur } = get();
    const maxDur = dur || (pos + stepMs);
    const target = Math.min(pos + stepMs, maxDur);
    get().seek(target);
  },

  seekBackward(stepMs = 5000) {
    if (!get().current) return;
    const { pos } = get();
    const target = Math.max(0, pos - stepMs);
    get().seek(target);
  },

  ...createQueueActions(set, get),
  ...createAudioActions(set, get),
});
