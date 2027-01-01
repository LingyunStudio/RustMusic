//! Store 完整契约：字段与方法集中声明，各 slice 文件以 Pick<Store, ...> 认领自己的领域。
import type {
  CurrentTrack,
  NdSong,
  OnlineNavSnapshot,
  OnlineRecState,
  OnlineSource,
  PlaylistEntryMeta,
  BatchDownloadState,
  BiliTrack,
  BiliFollow,
  DownloadState,
  Folder,
  ListSortPref,
  LyricsPayload,
  NeteaseTrack,
  OnlineDownloadRow,
  OnlineSearchCategory,
  OnlineTypedSearchState,
  PinnedFolder,
  QqSong,
  KgSong,
  Playlist,
  QueueItem,
  RepeatMode,
  ScanState,
  SortableList,
  SortKey,
  SourceItem,
  Toast,
  TrackMeta,
  ViewName,
} from "../types";
import type { DesktopLyricsColors } from "../theme";

export interface Store {
  ready: boolean;
  tracks: TrackMeta[];
  folders: Folder[];
  playlists: Playlist[];
  sources: SourceItem[];

  current: CurrentTrack | null;
  playing: boolean;
  pos: number;
  dur: number;
  /** 后端“开播代次”，用于区分换曲开播与暂停/恢复 */
  playSeq: number;
  loadingTrack: QueueItem | null;
  queue: QueueItem[];
  qIndex: number;
  /** 显式“下一首播放”插队计数：位于 (qIndex, qIndex + upNextCount] 的项无论是否开启随机播放都严格按序优先播放 */
  upNextCount: number;
  /** Fisher-Yates 预洗牌索引序列：确保随机播放一轮内零重复且前后可预测 */
  shuffleOrder: number[];
  history: number[];
  volume: number;
  speed: number;
  repeat: RepeatMode;
  shuffle: boolean;
  eqGains: number[];
  eqEnabled: boolean;
  eqPreamp: number;
  eqAntiClip: boolean;
  replayGain: boolean;
  pitchPreserve: boolean;

  view: ViewName;
  viewParam: number;
  /** 当前打开的“播放列表区本地目录”规范化键（view = "folder" 时有效） */
  activeFolderKey: string;
  /** 资料库页当前选中的目录分类键（null = 全部歌曲） */
  libraryFolderKey: string | null;
  /** 资料库左侧目录分类栏显隐偏好（null = 检测到子目录时自动展开） */
  libraryFolderRailOpen: boolean | null;
  /** 歌手/专辑详情页的名称（view = artist/album 时有效） */
  detailName: string;
  /** 详情页回退栈：openDetailPage 压入来源视图，popDetailPage 弹出恢复 */
  viewHistory: { view: ViewName; viewParam: number; detailName: string; activeFolderKey?: string }[];
  /** 在线曲库推荐视图（随便听听/榜单/每日推荐/私人FM），按源存放：
   *  放 store 里保证跳转歌手/专辑页后返回时还原当时的推荐列表 */
  onlineRec: Record<OnlineSource, OnlineRecState | null>;
  /** 在线曲库视图内导航栈（搜索/推荐切换前快照），跳转详情页往返后仍可逐步返回 */
  onlineNav: Record<OnlineSource, OnlineNavSnapshot[]>;
  /** 各源最近一次搜索词（返回在线曲库时还原搜索框） */
  lastKw: Record<OnlineSource, string>;
  search: string;
  nowPlayingOpen: boolean;
  /** 播放页无边框全屏（隐藏系统任务栏；播放条隐藏、hover 唤起） */
  fullscreen: boolean;
  queueOpen: boolean;
  /** 侧边栏折叠为窄图标导航轨（<1040px 自动折叠，也支持手动切换并持久化） */
  sidebarCollapsed: boolean;
  setSidebarCollapsed(v: boolean, persist?: boolean): void;
  /** 迷你独立小窗模式：主窗口收缩为桌面独立迷你悬浮窗（~360x92，带置顶、拖拽与完整播控，rustmusic.miniPlayer 持久化） */
  miniPlayer: boolean;
  scan: ScanState;
  download: DownloadState | null;
  /** 歌单批量下载实时状态（进行中时驱动底部进度条与防风控提示） */
  batchDownload: BatchDownloadState | null;
  toasts: Toast[];
  lyrics: LyricsPayload | null;
  lyricsLoading: boolean;
  lyricsFor: string | null;

  // 网易云在线曲库
  neteaseResults: NeteaseTrack[];
  neteaseTotal: number;
  neteaseReqCount: number;
  neteaseSearching: boolean;
  neteaseSearched: boolean;
  neteaseLoggedIn: boolean;
  neteaseNickname: string;
  neteaseCache: Record<number, NeteaseTrack>;

  qqResults: QqSong[];
  qqSearching: boolean;
  qqSearched: boolean;
  /** 搜索分页页码（QQ 按页码翻页，不按结果数推算） */
  qqPage: number;
  qqHasMore: boolean;
  qqLoggedIn: boolean;
  qqNickname: string;
  qqCache: Record<string, QqSong>;

  /** 酷狗在线曲库（搜索/播放匿名；VIP 曲目需扫码登录） */
  kugouResults: KgSong[];
  kugouSearching: boolean;
  kugouSearched: boolean;
  kugouPage: number;
  kugouHasMore: boolean;
  kugouCache: Record<string, KgSong>;
  kugouLoggedIn: boolean;
  kugouNickname: string;

  /** 三大在线平台各自独立的多类型搜索状态桶（歌曲/歌手/歌词/专辑/歌单），严格按 source 隔离 */
  onlineTypedSearch: Record<OnlineSource, OnlineTypedSearchState>;
  setOnlineSearchCategory(source: OnlineSource, category: OnlineSearchCategory): void;
  restoreOnlineTypedSearch(source: OnlineSource, snapshot: OnlineTypedSearchState): void;
  searchOnlineTyped(
    source: OnlineSource,
    keyword: string,
    category?: OnlineSearchCategory,
    append?: boolean
  ): Promise<void>;

  /** B 站曲目元数据缓存（键 = rid "BVxxx-cid"，我喜欢/播放列表/队列条目用） */
  biliCache: Record<string, BiliTrack>;
  /** Navidrome 元数据缓存（键 = 歌曲 id，最近播放/队列恢复用） */
  ndCache: Record<
    string,
    { title: string; artist: string; album: string; cover: string; durationMs: number }
  >;

  /** B 站登录态（扫码；字幕功能依赖登录） */
  biliLoggedIn: boolean;
  biliNickname: string;
  /** 收藏的 UP 主（localStorage 持久化，在线音源页横排展示） */
  biliFollows: BiliFollow[];
  /** 收藏/取消收藏 UP 主 */
  biliToggleFollow(up: BiliFollow): void;
  /** 拖拽排序收藏的 UP 主（from/to 为数组下标；松手落位并持久化） */
  biliReorderFollows(from: number, to: number): void;

  /** 在线音源页“当前结果”（切页保留，换解析目标才替换） */
  sourcesResult: import("../types").SourcesResult | null;
  setSourcesResult(
    r:
      | import("../types").SourcesResult
      | null
      | ((cur: import("../types").SourcesResult | null) => import("../types").SourcesResult | null)
  ): void;
  /** 在线音源页当前音源页签（切页保留） */
  sourcesTab: "bilibili" | "navidrome" | "other" | "downloads";
  setSourcesTab(t: "bilibili" | "navidrome" | "other" | "downloads"): void;

  quality: string;
  /** 三源分别的播放音质（standard/high/lossless/hires，qq 另有 master=甄品母带） */
  qualities: { netease: string; qq: string; kugou: string };
  /** 关闭主窗口行为：tray = 最小化到托盘（默认）；exit = 直接退出应用 */
  closeAction: "tray" | "exit";
  /** 界面语言：auto = 自动检测系统语言（默认）；zh = 简体中文；en = English */
  language: import("../types").LanguagePref;
  /** 网络代理模式：auto = 自动跟随系统（默认）；custom = 自定义代理；direct = 不使用代理 */
  proxyMode: import("../types").ProxyMode;
  /** 自定义代理地址 */
  proxyUrl: string;
  setProxyConfig(mode: import("../types").ProxyMode, url: string): Promise<boolean>;
  /** 启动时自动检查 GitHub 更新（默认开启） */
  autoUpdate: boolean;
  /** WASAPI 独占模式（默认关闭；切换后下一首生效） */
  wasapiExclusive: boolean;
  /** 音源缓存上限（字节），0 = 不限制 */
  cacheLimit: number;
  /** 当前缓存占用（字节），null = 尚未查询 */
  cacheBytes: number | null;
  /** 播放失败的在线曲目（键 kind:id，值失败原因）：列表置灰 + 自动跳过 */
  unavailable: Record<string, string>;
  /** 连续播放失败计数（成功开播清零；达队列长度停止自动跳过） */
  failStreak: number;
  /** 播放中的音频下载失败（player://download-failed）计入连跳统计：
   *  与取链失败共用熔断逻辑（连续 N 首停止自动跳歌），否则断网时会
   *  无限"取链→下载失败→跳下一首"（issue#8-3） */
  reportPlaybackFailure(msg: string): void;
  /** 当前失败提示的 toast id：连跳期间只更新这一条，不堆叠刷屏 */
  failToastId: number | null;
  /** 歌手/专辑详情页的音源上下文（openDetailPage 写入；决定在线结果排序） */
  detailSource: "netease" | "qq" | "kugou" | null;
  /** 当前播放的自定义在线音源 id（SourcesView 高亮用；path 是缓存文件名，无法从 URL 判断） */
  playingSourceId: number | null;
  scrubbing: boolean;
  theme: "dark" | "light";
  /** 界面风格（标准/拟物/液态玻璃），驱动 html[data-ui] 与主题样式作用域 */
  uiTheme: import("../theme").UiTheme;
  accent: string;
  /** 软件全局字体缩放比例（0.85..1.20，1 = 默认标准大小） */
  uiFontScale: number;
  savedOnline: Record<string, boolean>;
  likedOnline: import("../types").PlaylistEntryMeta[];
  /** “最近播放”的在线曲目部分（含 lastPlayed 用于合并排序） */
  recentOnline: import("../types").PlaylistEntryMeta[];
  loadMoreLock: boolean;
  neteaseLiked: Record<number, boolean>;

  init(): Promise<void>;
  toast(msg: string, type?: Toast["type"]): number;
  dismissToast(id: number): void;
  setView(v: ViewName, param?: number): void;
  openFolderView(key: string): void;
  setLibraryFolderKey(key: string | null): void;
  setLibraryFolderRailOpen(open: boolean): void;
  setOnlineRec(source: OnlineSource, rec: OnlineRecState | null): void;
  pushOnlineNav(source: OnlineSource, snap: OnlineNavSnapshot): void;
  /** 弹出栈顶快照；栈空返回 null */
  popOnlineNav(source: OnlineSource): OnlineNavSnapshot | null;
  clearOnlineNav(source: OnlineSource): void;
  /** 一键重置指定在线音源回到初始默认发现界面（清空搜索词/结果/推荐详情/导航栈） */
  resetOnlineView(source: OnlineSource): void;
  setLastKw(source: OnlineSource, kw: string): void;
  /** 打开歌手/专辑详情页（聚合本地曲目与在线搜索结果），自带返回栈 */
  openDetailPage(kind: "artist" | "album", name: string, source?: "netease" | "qq" | "kugou" | null): void;
  popDetailPage(): void;
  setSearch(s: string): void;
  setNowPlayingOpen(v: boolean): void;
  /** 切换无边框全屏（退出时同时收起播放页） */
  toggleFullscreen(v?: boolean): void;
  setQueueOpen(v: boolean): void;
  setMiniPlayer(on: boolean): void;

  refreshTracks(): Promise<void>;
  refreshFolders(): Promise<void>;
  refreshPlaylists(): Promise<void>;
  ensurePlaylistEntries(pid: number): Promise<PlaylistEntryMeta[]>;
  refreshSources(): Promise<void>;

  playTracks(tracks: TrackMeta[], idx: number): void;
  /** 追加本地曲目进队列并立即开始播放第一首（拖拽音频文件用） */
  enqueueAndPlay(tracks: TrackMeta[]): void;
  playSourceItem(s: SourceItem): void;
  playNetease(list: NeteaseTrack[], idx: number): void;
  /** Navidrome 全部歌曲列表播放（整表入队，支持自动续页） */
  playNdList(songs: NdSong[], idx: number): void;
  playQq(list: QqSong[], idx: number): void;
  playKugou(list: KgSong[], idx: number): void;
  playEntries(entries: PlaylistEntryMeta[], idx: number): void;
  playQueueIndex(i: number, resume?: boolean): void;
  /** 队列自动续页：列表视图注册"加载下一页并返回新增队列项"的回调；
      播到队列最后一条时 store 自动触发并追加（无更多/上下文失效返回 null） */
  setQueueExtender(fn: (() => Promise<QueueItem[] | null>) | null): void;
  /** 在线条目（网易云/QQ/酷狗）转可播放的队列项；无元数据时返回 null */
  entryToQueueItem(e: PlaylistEntryMeta): QueueItem | null;
  togglePlay(): void;
  /** 队列已自然播完（ended 且无下一首）：此后按“播放”从队列第一首重开，
   *  而不是引擎侧无声重播最后一首（媒体键误触时的“莫名继续播放”） */
  queueFinished: boolean;
  next(auto?: boolean, ended?: boolean, bypassRepeatOne?: boolean): void;
  prev(): void;
  seek(ms: number): void;
  seekForward(stepMs?: number): void;
  seekBackward(stepMs?: number): void;
  setScrubbing(v: boolean): void;
  setVolume(v: number): void;
  /** 定时停止播放：min=null 取消；到点停止引擎并复位 UI */
  sleepAt: number | null;
  setSleepTimer(min: number | null): void;
  /** 睡眠定时“播完当前歌曲后停止”（一次性，ended 事件消费） */
  sleepStopAfterTrack: boolean;
  /** 睡眠定时“播完当前列表后停止”（队列耗尽/循环回绕时停止） */
  sleepStopAfterQueue: boolean;
  /** 设置睡眠定时模式：track=播完当前曲 / queue=播完列表 / null=取消模式 */
  setSleepMode(mode: "track" | "queue" | null): void;
  /** 睡眠“播完列表”已播计数 +1（ended 事件消费；内部实现） */
  bumpSleepQueueCount(): void;
  /** 睡眠“播完列表”是否已达目标（内部实现） */
  sleepQueueReached(): boolean;
  setSpeed(v: number): void;
  setRepeat(m: RepeatMode): void;
  toggleShuffle(): void;

  /** 桌面歌词：开关状态 + 打开/关闭/解锁动作 */
  desktopLyricsOn: boolean;
  desktopLyricsLock: boolean;
  openDesktopLyrics(): Promise<void>;
  closeDesktopLyrics(): Promise<void>;
  unlockDesktopLyrics(): Promise<void>;
  /** 桌面歌词三色（已唱/未唱/下一句） */
  dlyricsColors: DesktopLyricsColors;
  setDlyricsColors(c: DesktopLyricsColors): void;
  /** 桌面歌词下一句相对主行字号比例（0.58..1.0，1.0 = 与正在播放的歌词等大） */
  dlyricsSubScale: number;
  setDlyricsSubScale(scale: number): void;
  /** 菜单栏歌词（Linux/GNOME 顶栏）：独立于悬浮歌词窗口的显示位 */
  menubarLyricsOn: boolean;
  setMenubarLyrics(v: boolean): void;
  /** 任务栏歌词（Windows，托盘折叠图标左侧）：独立于悬浮歌词窗口的显示位 */
  taskbarLyricsOn: boolean;
  setTaskbarLyrics(v: boolean, confirm?: boolean): Promise<boolean>;

  toggleLike(id: number): void;
  addToQueue(item: QueueItem): void;
  addManyToQueue(items: QueueItem[]): void;
  playNext(item: QueueItem): void;
  removeQueueItem(i: number): void;
  reorderQueue(from: number, to: number): void;
  saveQueueAsPlaylist(name: string): Promise<void>;
  clearQueue(): void;
  /** 清除当前曲目之后的所有队列项（保留当前与已播过的） */
  clearQueueFromCurrent(): void;
  /** 队列去重：保留每首歌的首次出现，当前播放位置保持指向原曲目 */
  dedupeQueue(): void;
  /** 取消排队中的批量下载（正在执行的一个无法中断），返回取消数量 */
  cancelDownloadQueue(): number;
  /** 批量添加本地曲目到歌单（多选场景，单事务提交） */
  addTracksToPlaylist(pid: number, tids: number[]): Promise<void>;
  /** 导出歌单为 .m3u8 文件（path 为前端对话框选定的完整路径） */
  exportPlaylistM3u(pid: number, path: string): Promise<void>;
  /** 从 .m3u/.m3u8 导入歌单 */
  importPlaylistM3u(name: string, path: string): Promise<void>;
  jumpTo(i: number): void;
  queueExtender: (() => Promise<QueueItem[] | null>) | null;
  /** 歌词页：是否显示翻译（持久化） */
  lyricsShowTrans: boolean;
  setLyricsShowTrans(v: boolean): void;
  /** 歌词页：字号缩放（0.85~1.4，持久化） */
  lyricsFontScale: number;
  setLyricsFontScale(v: number): void;
  /** 歌词时间偏移（ms，-1000~1000，持久化；负值延后歌词、正值提前歌词） */
  lyricOffsetMs: number;
  setLyricOffsetMs(ms: number): void;

  createPlaylist(name: string): Promise<number>;
  deletePlaylist(id: number): Promise<void>;
  deletePlaylists(ids: number[]): Promise<void>;
  renamePlaylist(id: number, name: string): Promise<void>;
  addToPlaylist(pid: number, tid: number): Promise<void>;
  removeFromPlaylist(pid: number, tid: number): Promise<void>;

  addFolderByDialog(): Promise<void>;
  removeFolder(id: number): Promise<void>;
  rescan(): void;
  deleteTrack(id: number): Promise<void>;
  deleteTracks(ids: number[]): Promise<void>;
  addSource(url: string, title: string): Promise<void>;
  deleteSource(id: number): Promise<void>;
  /** 解析 B 站视频加入在线音源（多P全部加入） */
  addBilibili(input: string): Promise<void>;
  biliSetLogin(loggedIn: boolean, nickname: string): void;
  biliLogout(): Promise<void>;
  /** 播放一条 B 站曲目（空间/单视频结果区）：rid 可为纯 bvid */
  playBilibili(row: {
    rid: string;
    title: string;
    artist: string;
    cover: string;
    durationMs: number;
  }): void;
  /** 整个结果列表进队列、从第 idx 首开始播（播完自动下一首） */
  playBilibiliList(
    rows: {
      rid: string;
      title: string;
      artist: string;
      cover: string;
      durationMs: number;
    }[],
    idx: number
  ): void;
  /** 按 id 播放直链音源（结果区展示用） */
  playSourceId(id: number): void;
  /** UP 主空间：信息 + 投稿第一页 + 合集列表 */
  biliSpace(
    input: string,
    order: string
  ): Promise<{
    mid: string;
    name: string;
    face: string;
    fans: string;
    total: number;
    hasMore: boolean;
    items: import("../types").BiliSpaceItem[];
    collections: { id: number; kind: string; title: string; total: number }[];
  }>;
  biliSpaceMore(
    mid: string,
    order: string,
    pn: number
  ): Promise<{ total: number; hasMore: boolean; items: import("../types").BiliSpaceItem[] }>;
  biliSpaceCollection(
    mid: string,
    id: number,
    kind: string
  ): Promise<{ total: number; hasMore: boolean; items: import("../types").BiliSpaceItem[] }>;
  biliSpaceCollectionMore(
    mid: string,
    id: number,
    kind: string,
    pn: number
  ): Promise<{ total: number; hasMore: boolean; items: import("../types").BiliSpaceItem[] }>;
  biliFavFolders(): Promise<{
    folders: { id: number; title: string; total: number }[];
    name: string;
    face: string;
  }>;
  biliVideoInfo(input: string): Promise<import("../types").BiliSpaceItem[]>;
  setEq(gains: number[], enabled: boolean, preamp?: number, antiClip?: boolean): void;
  setReplayGain(enabled: boolean): void;
  setPitchPreserve(enabled: boolean): void;
  clearCache(): Promise<void>;

  neteaseSearch(kw: string, append?: boolean): Promise<void>;
  neteaseRefreshStatus(): Promise<void>;
  neteaseSetLogin(loggedIn: boolean, nickname: string): void;
  neteaseSyncLikes(): Promise<void>;
  neteaseToggleLike(id: number): void;
  neteaseLogout(): Promise<void>;

  qqSearch(kw: string, append?: boolean): Promise<void>;
  kugouSearch(kw: string, append?: boolean): Promise<void>;
  kugouRefreshStatus(): Promise<void>;
  kugouSetLogin(loggedIn: boolean, nickname: string): void;
  kugouLogout(): Promise<void>;
  /** 收藏在线发现的酷狗歌单为本地播放列表（global_collection_id） */
  importKugouPlaylist(remotePid: string, name: string, opts?: { quiet?: boolean }): Promise<number | null>;
  qqRefreshStatus(): Promise<void>;
  qqSetLogin(loggedIn: boolean, nickname: string): void;
  qqLogout(): Promise<void>;
  playQq(list: QqSong[], idx: number): void;

  setQuality(q: string): void;
  setSourceQuality(kind: "netease" | "qq" | "kugou", q: string): void;
  setCloseAction(a: "tray" | "exit"): void;
  setLanguage(lang: import("../types").LanguagePref): void;
  setAutoUpdate(enabled: boolean): void;
  setWasapiExclusive(enabled: boolean): void;
  setCacheLimit(bytes: number): void;
  refreshCacheBytes(): Promise<void>;
  setTheme(t: "dark" | "light"): void;
  setUiTheme(t: import("../theme").UiTheme): void;
  setAccent(key: string): void;
  setUiFontScale(scale: number): void;
  /** 当前皮肤 key（"default" = 内置氛围背景） */
  skin: string;
  setSkin(key: string): void;
  /** 皮肤音频律动开关（跟随播放频谱；仅对带律动层的皮肤生效） */
  fxAudio: boolean;
  setFxAudio(on: boolean): void;
  toggleLikeOnline(row: {
    kind: string;
    id: string | number;
    name: string;
    artist: string;
    album: string;
    cover: string;
    durationMs: number;
    mediaMid?: string;
    vip?: boolean;
  }): Promise<void>;
  downloadOnline(
    row: OnlineDownloadRow,
    opts?: { subDir?: string; quiet?: boolean }
  ): Promise<boolean>;
  /** 整张歌单批量下载：自动建不重名子目录 + 串行随机间隔防风控 + 限流退避与熔断保护 */
  downloadPlaylistBatch(
    playlistName: string,
    rows: OnlineDownloadRow[],
    opts?: { skippedLocal?: number }
  ): Promise<void>;
  /** 立即取消正在进行的歌单批量下载（含节流等待与剩余队列） */
  cancelBatchDownload(): void;
  refreshLikedOnline(): Promise<void>;
  refreshRecentOnline(): Promise<void>;
  addOnlineToPlaylist(
    pid: number,
    row: {
      kind: string;
      id: string | number;
      name: string;
      artist: string;
      album: string;
      cover: string;
      durationMs: number;
      mediaMid?: string;
      vip?: boolean;
    }
  ): Promise<void>;
  addOnlineTracksToPlaylist(
    pid: number,
    rows: {
      kind: string;
      id: string | number;
      name: string;
      artist: string;
      album: string;
      cover: string;
      durationMs: number;
      mediaMid?: string;
      vip?: boolean;
    }[]
  ): Promise<void>;
  removePlaylistEntryRow(rowid: number): Promise<void>;
  removePlaylistEntryRows(rowids: number[]): Promise<void>;
  importNeteasePlaylist(remotePid: number, name: string, opts?: { quiet?: boolean }): Promise<number | null>;
  importQqPlaylist(remotePid: number, name: string, opts?: { quiet?: boolean }): Promise<number | null>;
  /** 三个平台共用的导入实现：返回本次新增数，失败返回 null。
   *  酷狗用 global_collection_id（字符串）作为远程歌单 ID */
  importOnline(
    source: "netease" | "qq" | "kugou",
    remotePid: number | string,
    name: string,
    opts?: { quiet?: boolean }
  ): Promise<number | null>;
  /** 依次导入账号下全部歌单（quiet 逐个导入，结束时统一刷新 + 汇总提示） */
  importAllPlaylists(
    source: "netease" | "qq" | "kugou",
    list: { id: number | string; name: string; trackCount: number }[],
    onProgress?: (p: { done: number; total: number; name: string }) => void
  ): Promise<{ added: number; failed: number }>;

  /** 行 key（unavailable 同款：track:<id> / netease:<rid> / qq:<rid>） */
  rowKeyOf(e: { kind: string; trackId?: number | null; onlineId?: string | null }): string;
  /** “资料库/我喜欢”手动排序（整份顺序全量覆盖，乐观更新本地 state） */
  saveManualOrder(list: "library" | "liked", keys: string[]): Promise<void>;
  /** 手动序号缓存（list → row_key → pos；排序时用，0 = 无记录排最后） */
  manualOrder: Record<string, Record<string, number>>;
  /** 各列表的手动序号是否已从 SQLite 加载完成（防启动竞态下误判为空并覆盖） */
  manualOrderLoaded: Record<string, boolean>;
  loadManualOrder(list: "library" | "liked"): Promise<void>;
  /** “资料库 / 我喜欢”当前激活的排序方式（localStorage 持久化；最近播放不持久化） */
  listSort: Record<SortableList, ListSortPref>;
  setListSort(list: SortableList, key: SortKey, dir: 1 | -1): void;
  /** 用户添加到侧边栏“播放列表”区的自定义本地目录（localStorage 持久化，实时同步目录曲目） */
  pinnedFolders: PinnedFolder[];
  pinFolderToPlaylists(path: string, name?: string): void;
  unpinFolderFromPlaylists(key: string): void;
  renamePinnedFolder(key: string, name: string): void;
  /** 将指定本地目录内的歌曲另存为一个可自由编辑的普通播放列表 */
  convertFolderToPlaylist(path: string, name: string): Promise<void>;
  /** 播放列表条目手动排序（按 rowid 序列重写 position） */
  reorderPlaylist(pid: number, rowids: number[]): Promise<void>;
  /** 侧边栏播放列表手动排序（按 id 序列重写 sort_pos，乐观更新本地 state） */
  reorderPlaylists(ids: number[]): Promise<void>;

  loadLyricsByKey(key: string, localOnly?: boolean): Promise<void>;
  loadLyrics(trackId: number): Promise<void>;
  applyMediaControl(action: string, value?: number): void;
}
