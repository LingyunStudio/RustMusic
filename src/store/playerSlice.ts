//! 播放器域：播放队列、切歌/上一首/自动跳过失败项、进度与音量倍速、均衡器、歌词加载。
import type { StateCreator } from "zustand";
import { api } from "../api";
import { tr } from "../i18n";
import type { CurrentTrack, PlaylistEntryMeta, QueueItem } from "../types";
import type { Store } from "./contract";
import { capOnlineCache, pinnedIdsOf } from "./onlineCache";
import { pushDesktopLyrics } from "./util";

let playRequestGen = 0;
let seekRequestGen = 0;
let lyricsRequestGen = 0;

type Fields = Pick<
  Store,
  | "current"
  | "playing"
  | "pos"
  | "dur"
  | "playSeq"
  | "queue"
  | "qIndex"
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
  | "clearQueue"
  | "jumpTo"
  | "loadLyricsByKey"
  | "loadLyrics"
  | "applyMediaControl"
>;

let volumeTimer: ReturnType<typeof setTimeout> | null = null;
let sleepTimerRef: ReturnType<typeof setTimeout> | null = null;
/** 睡眠定时“播完列表”模式的已播计数与目标（启用时快照队列长度；
 *  随机播放不按序到尾、续页会追加——按计数判定才能保证触发） */
let sleepQueueTarget = 0;
let sleepQueueCount = 0;
/** 队列自动续页进行中：防止最后一条上的重复触发并发拉页 */
let queueExtendBusy = false;
/** 连续 VIP/权益类播放失败计数：会员过期是账号级持续状态，整队 VIP 歌
 *  逐首自动跳歌只是在逐首撞墙（每首还白付一次取链请求）——连跳 3 首即停 */
let vipFailStreak = 0;
/** 账号状态变化（重新登录成功）时清零 VIP 熔断计数：续费后重新扫码
 *  即刻恢复，无需等第一首歌播成功 */
export function resetVipFailStreak() {
  vipFailStreak = 0;
}
/** set_eq IPC 防抖定时器 */
let eqTimer: ReturnType<typeof setTimeout> | null = null;

/** 队列项显示名（失败提示用；取不到返回占位） */
function titleOfQueueItem(
  item: { kind: string; id: number | string },
  caches: Pick<
    Store,
    "tracks" | "neteaseCache" | "qqCache" | "kugouCache" | "biliCache" | "ndCache" | "sources"
  >
): string {
  if (item.kind === "track") {
    return caches.tracks.find((t) => t.id === item.id)?.title ?? tr(`曲目 #${item.id}`, `Track #${item.id}`);
  }
  if (item.kind === "netease") {
    return caches.neteaseCache[item.id as number]?.name ?? tr(`网易云 #${item.id}`, `NetEase #${item.id}`);
  }
  if (item.kind === "qq") {
    return caches.qqCache[item.id as string]?.name ?? tr(`QQ音乐 #${item.id}`, `QQ Music #${item.id}`);
  }
  if (item.kind === "kugou") {
    return caches.kugouCache[item.id as string]?.name ?? tr(`酷狗 #${item.id}`, `KuGou #${item.id}`);
  }
  if (item.kind === "navidrome") {
    return caches.ndCache[item.id as string]?.title ?? `Navidrome #${item.id}`;
  }
  if (item.kind === "bilibili") {
    return caches.biliCache[item.id as string]?.title ?? tr(`B站 #${item.id}`, `Bilibili #${item.id}`);
  }
  return caches.sources.find((s) => s.id === item.id)?.title ?? tr(`音源 #${item.id}`, `Source #${item.id}`);
}

/** 下一曲索引选择（纯函数，无副作用）：next() 与引擎预载共用同一套判定，
 *  逻辑只能改这里。返回 null = 队列按当前模式已尽（或单曲循环重播场景）。
 *  shuffle 在计划时掷骰——与推进时掷骰语义等价（预载路径下随机结果固定为
 *  计划值，队列/状态变化都会触发重算）。 */
export function peekNextIdx(
  s: {
    queue: QueueItem[];
    qIndex: number;
    repeat: "off" | "all" | "one";
    shuffle: boolean;
    unavailable: Record<string, string>;
    failStreak: number;
    current: CurrentTrack | null;
  },
  auto = false,
  bypassRepeatOne = false,
): number | null {
  const { queue, qIndex, repeat, shuffle, unavailable, failStreak, current } = s;
  if (!queue.length) return null;
  if (auto && !bypassRepeatOne && repeat === "one" && current) {
    // 单曲循环：重新播放当前曲目（qIndex 可能为 -1——当前项刚被删除，取 0）
    return Math.max(0, qIndex);
  }
  let idx: number;
  if (shuffle && queue.length > 1) {
    do {
      idx = Math.floor(Math.random() * queue.length);
    } while (idx === qIndex);
  } else {
    idx = qIndex + 1;
  }
  // 跳过已知失败的在线曲目（无版权/下架），最多检查一整圈防止死循环
  let guard = queue.length;
  while (guard-- > 0) {
    if (idx >= queue.length) {
      if (repeat === "all") idx = 0;
      else return null;
    }
    if (unavailable[`${queue[idx].kind}:${queue[idx].id}`] == null) return idx;
    idx++;
  }
  return null;
}

export const createPlayerSlice: StateCreator<Store, [], [], Fields> = (set, get) => ({
  current: null,
  playing: false,
  pos: 0,
  dur: 0,
  queueFinished: false,
  playSeq: 0,
  scrubbing: false,
  queue: [],
  queueExtender: null,
  qIndex: 0,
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
    vipFailStreak = 0;
    const queue: QueueItem[] = tracks.map((t) => ({ kind: "track", id: t.id }));
    const target = Math.max(0, Math.min(idx, queue.length - 1));
    set(() => ({
      queue,
      qIndex: target,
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
    set({
      tracks: mergedTracks,
      queue: [...queue, ...newItems],
      qIndex: target,
      history: [...history.slice(-50), qIndex],
      failStreak: 0,
      failToastId: null,
    });
    get().playQueueIndex(target);
  },
  playSourceItem(s) {
    const queue: QueueItem[] = [{ kind: "url", id: s.id }];
    set(() => ({
      playingSourceId: s.id,
      queue,
      qIndex: 0,
      history: [],
      failStreak: 0,
      failToastId: null,
      queueExtender: null,
    }));
    api
      .playSource(s.id)
      .catch((e) => get().toast(tr(`播放音源失败：${e}`, `Failed to play source: ${e}`), "error"));
  },
  playEntries(entries: PlaylistEntryMeta[], idx: number) {
    vipFailStreak = 0;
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
  },

  /** 播放中的音频下载失败（player://download-failed → ended）计入连跳统计。
   *  与 playQueueIndex 内部的 fail() 同一套分类与熔断：登录过期只提示；
   *  无版权/下架置灰；VIP 连续失败熔断；一般失败连跳达上限即停止。 */
  reportPlaybackFailure(msg) {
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
    if (needRelogin) return;
    if (vipRelated) {
      vipFailStreak += 1;
      if (vipFailStreak >= 3) {
        api.stop().catch(() => {});
        set({ playing: false, pos: 0 });
        get().toast(
          tr(
            `已连续 ${vipFailStreak} 首 VIP/付费曲目无法播放——账号会员可能已过期，已停止自动跳歌`,
            `${vipFailStreak} VIP/paid tracks failed in a row — membership may have expired, auto-skip stopped`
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
      set({ playing: false, pos: 0 });
      get().toast(
        tr(
          `已连续 ${streak} 首无法播放——已停止自动跳歌，请检查网络或登录状态后重试`,
          `${streak} tracks failed to play — auto-skip stopped; check your network or login status and retry`
        ),
        "error"
      );
    }
  },
  playQueueIndex(i) {
    const { queue } = get();
    const item = queue[i];
    if (!item) return;
    const myPlayGen = ++playRequestGen;
    // 任何一次开播都解除“队列已播完”标记
    if (get().queueFinished) set({ queueFinished: false });

    // 自动续页：播到队列最后一条时，若来源（搜索/在线榜单）还有下一页，
    // 后台加载并追加进队列——最后一首自然播完后无缝继续，代替人工点
    // "加载更多"。extender 由列表视图注册；返回 null（无更多/上下文失效）
    // 即注销。busy 防同一首上的重复触发并发拉页。
    if (i === queue.length - 1 && !queueExtendBusy && get().failStreak === 0) {
      const extender = get().queueExtender;
      if (extender) {
        queueExtendBusy = true;
        extender()
          .then((items) => {
            // 若在途期间用户已切换到其他歌单/队列，丢弃过期续页结果
            if (get().queueExtender !== extender) return;
            if (items && items.length) {
              set((s) => ({ queue: [...s.queue, ...items] }));
              // 续页对用户可见化：这是“最后一首播完继续播下一页”的来源，
              // 不提示的话表现为“不知道在播什么”
              get().toast(
                tr(
                  `已自动加载下一页，队列追加 ${items.length} 首（当前列表播完后继续播放）`,
                  `Loaded next page automatically: appended ${items.length} track(s) to queue`
                ),
                "info"
              );
            } else {
              set({ queueExtender: null });
            }
          })
          .catch(() => {})
          .finally(() => {
            queueExtendBusy = false;
          });
      }
    }
    // 维护“正在播放的自定义音源 id”（供 SourcesView 高亮；非 url 播放时清除）
    if (item.kind === "url") set({ playingSourceId: item.id });
    else if (get().playingSourceId != null) set({ playingSourceId: null });

    /** 播放失败统一处理：提示 + 按需标记不可用（列表置灰）+ 自动跳下一首。
     *  只有真永久失败（无版权/下架/信息失效）才置灰；
     *  VIP/权益不足随登录与会员状态可恢复，网络错误是瞬时的——都不标记，
     *  下次仍会尝试。登录过期则整个队列都会失败：立即停止并提示重新登录，
     *  不再连跳刷屏。 */
    const fail = (msg: string) => {
      // 用户已切到更新的曲目：忽略旧曲目的延迟失败，避免误跳新曲
      if (myPlayGen !== playRequestGen) return;
      const needRelogin =
        /登录已过期|请重新登录|未登录|session expired|not logged in|please log in|sign in/i.test(
          msg
        );
      const permanent =
        !needRelogin &&
        /无版权|下架|已失效|信息失效|copyright|unavailable|removed|taken down/i.test(
          msg
        );
      // VIP/权益类失败与登录过期同级对待的信号：会员过期后队列里的
      // VIP 歌会全部逐首失败，不能像坏歌那样一路跳下去
      const vipRelated =
        !needRelogin &&
        /VIP|会员|付费|权益|membership|entitlement|paid|purchase|premium/i.test(
          msg
        );
      const key = `${item.kind}:${item.id}`;
      set((s) => ({
        unavailable: permanent
          ? { ...s.unavailable, [key]: msg }
          : s.unavailable,
        failStreak: s.failStreak + 1,
      }));
      // 失败提示只保留一条、原地更新（连跳多少首都只占一个位置，不刷屏）：
      // 首次失败报具体原因，连跳时滚动显示累计数与最近一首；登录过期
      // 则整条提示就是原因本身，手动再点别的歌也只更新这一条
      const streak = get().failStreak;
      const title = titleOfQueueItem(item, get());
      const text = needRelogin
        ? msg
        : streak > 1
          ? tr(
              `已连续跳过 ${streak} 首无法播放的歌曲（最近：「${title}」${msg}）`,
              `Skipped ${streak} unplayable tracks in a row (latest: "${title}" ${msg})`
            )
          : tr(
              `跳过「${title}」：${msg}`,
              `Skipped "${title}": ${msg}`
            );
      const prev = get().failToastId;
      if (prev != null) get().dismissToast(prev);
      set({ failToastId: get().toast(text, "error") });
      // 登录过期：整个队列都会失败，停止继续尝试即可。
      // 注意：失败的只是"切歌尝试"，引擎里可能仍在放换队列前的歌
      // （如在线曲目失败回落的场景），绝不能动 playing——按钮和进度
      // 一律以引擎的 player://nowplaying 事件为准。
      if (needRelogin) return;
      // VIP/权益失败熔断：连续 3 首即停止自动跳歌（会员过期不是曲目问题，
      // 跳完整个队列也一首都播不出，反而每首都浪费一次取链请求）
      if (vipRelated) {
        vipFailStreak += 1;
        if (vipFailStreak >= 3) {
          api.stop().catch(() => {});
          set({ playing: false, pos: 0 });
          get().toast(
            tr(
              `已连续 ${vipFailStreak} 首 VIP/付费曲目无法播放——账号会员可能已过期，已停止自动跳歌（续费或换免费曲目后继续）`,
              `${vipFailStreak} VIP/paid tracks failed in a row — membership may have expired, auto-skip stopped (renew or switch to free tracks)`
            ),
            "error"
          );
          return;
        }
      }
      // 连跳上限：队列长度与 8 取小——自动续页会让队列越跳越长，
      // 只按长度上限会表现为"无限跳下一首"（issue#8-3）
      if (streak < Math.min(queue.length, 8)) {
        // 失败自动跳歌必须绕过单曲循环：repeat-one 下 next(true) 会重播
        // 刚失败的同一首，坏歌被反复重试直到 failStreak 追平队列长度
        get().next(true, false, true);
      } else {
        api.stop().catch(() => {});
        set({ playing: false, pos: 0 });
        get().toast(
          tr(
            `已连续 ${streak} 首无法播放——已停止自动跳歌，请检查网络或登录状态后重试`,
            `${streak} tracks failed to play — auto-skip stopped; check your network or login status and retry`
          ),
          "error"
        );
      }
    };
    // 开播成功则清零连跳计数（含 VIP 熔断计数），并自愈清除本曲历史置灰标记
    //（元数据后补/状态恢复后同一曲目仍可正常播放，kugou 等无登录态
    // 刷新路径的来源也由此恢复；登录刷新的前缀清理只作兜底）
    const ok = () => {
      if (myPlayGen !== playRequestGen) return;
      vipFailStreak = 0;
      set((s) => {
        const key = `${item.kind}:${item.id}`;
        if (s.unavailable[key] == null)
          return { failStreak: 0, failToastId: null };
        const { [key]: _cleared, ...rest } = s.unavailable;
        return { unavailable: rest, failStreak: 0, failToastId: null };
      });
    };

    if (item.kind === "track") {
      api.playTrack(item.id).then(ok).catch((e) => fail(String(e)));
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
        .then(ok)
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
        .then(ok)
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
        .then(ok)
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
        .then(ok)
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
        .then(ok)
        .catch((e) => fail(String(e)));
    } else if (item.kind === "url") {
      api.playSource(item.id).then(ok).catch((e) => fail(String(e)));
    }
  },
  togglePlay() {
    const { current, queue, qIndex, tracks } = get();
    if (!current) {
      if (queue.length) {
        // qIndex=-1（当前播放项刚被删除）时 playQueueIndex(-1) 会静默
        // 返回，播放按钮彻底无响应——夹回 0 从队首开播
        get().playQueueIndex(Math.max(0, qIndex));
      } else if (tracks.length) {
        get().playTracks(tracks, 0);
      }
      return;
    }
    // 队列已自然播完：按“播放”= 从队列第一首重新开始（可见、可理解），
    // 不再走引擎的 resume()——那条路径会无声重播最后一首
    if (get().queueFinished && queue.length) {
      set({ qIndex: 0 });
      get().playQueueIndex(0);
      return;
    }
    api.playPause().catch((e) => get().toast(String(e), "error"));
  },

  next(auto = false, ended = false, bypassRepeatOne = false) {
    const { queue } = get();
    if (!queue.length) return;

    const idx = peekNextIdx(get(), auto, bypassRepeatOne);
    if (idx == null) {
      // 引擎可能仍在放换队列前的歌（在线播放失败场景），此时不能
      // 把 playing/pos 一把清掉；引擎空闲时该分支本就是幂等复位。
      // ended=true 表示由"自然播完"事件驱动、引擎已空闲：立即复位，
      // 不必等看门狗数秒后纠正（否则按钮卡"播放中"、进度冻结）
      if (ended || !get().playing) set({ playing: false, pos: 0 });
      if (ended) {
        // 自然播完：彻底收停引擎（stopped=true、清流式关联、SMTC 同步）。
        // 此前引擎停在"空闲但未停"的暧昧态——媒体键/系统浮窗的"播放"
        // 会让 resume() 无声无息把最后一首从头重播（用户感知就是
        // "歌单明明播完了还在响，界面又没在放什么"）
        set({ queueFinished: true });
        api.stop().catch(() => {});
      }
      return;
    }
    set((s) => ({ qIndex: idx, history: [...s.history.slice(-50), s.qIndex] }));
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
          set({ qIndex: last, history: h });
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
    set((s) => ({ qIndex: idx, history: [...s.history.slice(-50), s.qIndex] }));
    get().playQueueIndex(idx);
  },

  setScrubbing(v) {
    if (v) seekRequestGen += 1;
    set({ scrubbing: v });
  },

  seek(ms) {
    const mySeekGen = ++seekRequestGen;
    // scrubbing 保持锁定直到本次后端 seek 完成（FLAC 重建耗时数百 ms）；
    // 若期间开始了新一轮拖动，旧请求的 finally 不会误解新锁
    set({ pos: ms });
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

  setVolume(v) {
    const vol = Math.max(0, Math.min(1, v));
    set({ volume: vol });
    if (volumeTimer) clearTimeout(volumeTimer);
    volumeTimer = setTimeout(() => {
      api.setVolume(vol).catch(() => {});
    }, 300);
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
      const rem = Math.max(1, get().queue.length - Math.max(0, get().qIndex));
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

  setRepeat(m) {
    set({ repeat: m });
  },

  toggleShuffle() {
    set((s) => ({ shuffle: !s.shuffle }));
  },
  addToQueue(item) {
    set((s) => ({ queue: [...s.queue, item] }));
    get().toast(tr("已加入播放队列", "Added to queue"), "success");
  },

  addManyToQueue(items) {
    if (!items.length) return;
    set((s) => ({ queue: [...s.queue, ...items] }));
    get().toast(
      tr(
        `已把 ${items.length} 首加入队列`,
        `Added ${items.length} ${items.length === 1 ? "track" : "tracks"} to queue`,
      ),
      "success",
    );
  },

  playNext(item) {
    set((s) => {
      const q = [...s.queue];
      q.splice(s.qIndex + 1, 0, item);
      return { queue: q };
    });
    get().toast(tr("将在当前曲目后播放", "Playing next"), "success");
  },

  removeQueueItem(i) {
    set((s) => {
      const q = s.queue.filter((_, idx) => idx !== i);
      // 删除当前播放项（i === qIndex）时 qIndex 回退一位（可为 -1），
      // 使播完后的 next() 恰好落在原下一首上，避免跳歌；同步修正 history 下标
      let qIndex = s.qIndex;
      if (i <= s.qIndex) qIndex = Math.max(-1, qIndex - 1);
      const history = s.history
        .filter((h) => h !== i)
        .map((h) => (h > i ? h - 1 : h));
      return { queue: q, qIndex, history };
    });
  },

  clearQueue() {
    const { current } = get();
    const keep = current ? [get().queue[get().qIndex]] : [];
    set({
      queue: keep.filter(Boolean),
      qIndex: 0,
      history: [],
      queueExtender: null,
    });
    get().toast(tr("已清空播放队列（保留正在播放的曲目）", "Queue cleared (kept current track)"), "info");
  },

  /** 睡眠“播完列表”已播计数（ended 事件每次消费时 +1；uiSlice 调用） */
  bumpSleepQueueCount() {
    sleepQueueCount += 1;
  },
  /** 睡眠“播完列表”是否已到目标 */
  sleepQueueReached(): boolean {
    return sleepQueueTarget > 0 && sleepQueueCount >= sleepQueueTarget;
  },

  clearQueueFromCurrent() {
    const { queue, qIndex } = get();
    if (qIndex >= queue.length - 1) {
      get().toast(tr("当前曲目之后没有待播放项", "No upcoming tracks after current"), "info");
      return;
    }
    const removed = queue.length - 1 - qIndex;
    set({ queue: queue.slice(0, qIndex + 1) });
    get().toast(
      tr(`已清除当前之后的 ${removed} 首队列项`, `Cleared ${removed} upcoming track(s)`),
      "info"
    );
  },

  dedupeQueue() {
    const { queue, qIndex } = get();
    const cur = queue[qIndex];
    const seen = new Set<string>();
    const firstIdxOf = new Map<string, number>();
    const next: typeof queue = [];
    const idxMap: number[] = [];
    queue.forEach((q) => {
      const key = `${q.kind}:${q.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        firstIdxOf.set(key, next.length);
        idxMap.push(next.length);
        next.push(q);
      } else {
        idxMap.push(-1);
      }
    });
    if (next.length === queue.length) {
      get().toast(tr("队列中没有重复项", "No duplicates in queue"), "info");
      return;
    }
    const removed = queue.length - next.length;
    // 当前曲目的新位置：保留了原项则用落点；原项是重复项（未保留）
    // 则落到同曲目的首次出现位置
    const newQIndex = cur
      ? idxMap[qIndex] >= 0
        ? idxMap[qIndex]
        : (firstIdxOf.get(`${cur.kind}:${cur.id}`) ?? 0)
      : 0;
    set({ queue: next, qIndex: newQIndex });
    get().toast(tr(`已去重：移除 ${removed} 首重复项`, `Deduplicated: removed ${removed} item(s)`), "success");
  },

  jumpTo(i) {
    vipFailStreak = 0;
    set({ qIndex: i, history: [...get().history.slice(-50), get().qIndex] });
    get().playQueueIndex(i);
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

  async loadLyricsByKey(key) {
    // 同 key 且已在加载/已加载：跳过（防止 pos 事件高频触发重复请求）；
    // 用单调代际号消除 A→B→A 切歌时的 ABA 竞态
    if (get().lyricsFor === key) return;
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
                  : await api.getLyrics(Number(id));
      if (myGen === lyricsRequestGen && get().lyricsFor === key) {
        set({ lyrics: payload, lyricsLoading: false });
        pushDesktopLyrics(get());
      }
    } catch {
      // lyricsFor 一并清空：留着 key 会把后续所有重试拦在
      // "if (get().lyricsFor === key) return" 上——一次网络抖动，
      // 这首歌的歌词直到切歌都出不来
      if (myGen === lyricsRequestGen && get().lyricsFor === key)
        set({ lyricsLoading: false, lyrics: null, lyricsFor: null });
    }
  },

  async loadLyrics(trackId) {
    get().loadLyricsByKey(`track-${trackId}`);
  },

  applyMediaControl(action, value) {
    const s = get();
    switch (action) {
      case "play":
        if (!s.playing) {
          // 与 togglePlay 同语义：队列播完后的“播放”从第一首重开
          if (s.queueFinished && s.queue.length) {
            set({ qIndex: 0 });
            s.playQueueIndex(0);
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
});
