export interface TrackMeta {
  id: number;
  path: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  trackNo: number;
  disc: number;
  year: number;
  duration: number;
  format: string;
  bitrate: number;
  sampleRate: number;
  bitDepth: number;
  cover: string;
  hasLrc: boolean;
  size: number;
  mtime: number;
  liked: boolean;
  playCount: number;
  lastPlayed: number;
  /** 首次喜欢的时间（unix 秒，0 = 未喜欢过） */
  likedAt: number;
  /** 文件已不在任何监控目录（软删除：资料库隐藏，喜欢/最近播放保留记录） */
  missing: boolean;
}

export interface Folder {
  id: number;
  path: string;
}

export interface DropResult {
  foldersAdded: number;
  tracksAdded: TrackMeta[];
}

export interface PlaylistEntryMeta {
  rowid: number;
  kind: "local" | "netease" | "qq" | "kugou" | "bilibili" | "navidrome";
  trackId: number | null;
  onlineId: string | null;
  title: string;
  artist: string;
  album: string;
  cover: string;
  duration: number;
  /** QQ 在线条目的媒体 mid（播放/下载取链接需要） */
  mediaMid?: string;
  /** 在线条目是否 VIP */
  vip?: boolean;
  /** 最近播放时间（unix 秒，0 = 无记录） */
  lastPlayed?: number;
  /** 收藏时间（unix 秒，0 = 无记录） */
  likedAt?: number;
}

export interface Playlist {
  id: number;
  name: string;
  trackIds: number[];
  entries: PlaylistEntryMeta[];
  /** 摘要态总曲目数（未加载 entries 明细时直接读取该计数） */
  entryCount?: number;
  /** 明细 entries 是否已从后端按需拉取 */
  entriesLoaded?: boolean;
  cover: string;
  createdAt: number;
  /** 来源远程歌单标识（"netease"/"qq" + 远程歌单 id；空 = 普通本地列表）。
   *  重复导入时按它合并进已有列表 */
  remoteKind?: string;
  remotePid?: string;
  /** 原始导入名：改名后仍能认出来源（重导入合并 + 界面提示用） */
  originName?: string;
}

export interface SourceItem {
  id: number;
  url: string;
  title: string;
  createdAt: number;
}

export interface LyricWord {
  startMs: number;
  endMs: number;
  text: string;
}

export interface LyricLine {
  timeMs: number | null;
  text: string;
  /** 逐字时间戳（yrc/QRC/增强 LRC）；缺省时按文字长度加权推进 */
  words?: LyricWord[];
  /** 行级翻译（网易 tlyric），随当前行小字展示 */
  trans?: string;
}

export interface LyricsPayload {
  synced: boolean;
  lines: LyricLine[];
  /** 歌词来源标记（诊断用："逐字 KRC"/"逐字 YRC"/"行级 LRC"/"字幕 B站"…） */
  source?: string;
}

export interface TrackInfo {
  id: number | null;
  kind: "track" | "url" | "netease" | "qq" | "kugou" | "bilibili" | "navidrome";
  path: string;
  title: string;
  artist: string;
  album: string;
  cover: string;
  durationMs: number;
  nid?: number | null;
  qid?: string | null;
  kgid?: string | null;
  quality?: string | null;
}

export interface QqSong {
  id: string;
  name: string;
  singer: string;
  album: string;
  albumMid: string;
  mediaMid: string;
  durationMs: number;
  vip: boolean;
}

export interface KgSong {
  /** 歌曲 hash（酷狗唯一曲目标识，128k 档） */
  id: string;
  name: string;
  singer: string;
  album: string;
  durationMs: number;
  cover: string;
  vip: boolean;
  /** 专辑音频 ID / 专辑 ID：登录后按音质取链接用 */
  albumAudioId?: number;
  albumId?: number;
  /** 高音质文件 hash（搜索/榜单通道附带） */
  hqHash?: string;
  sqHash?: string;
  superHash?: string;
}

/** 酷狗官方榜单 */
export interface KgToplist {
  id: number;
  name: string;
  pic: string;
}

/** 酷狗公开歌单（global_collection_id） */
export interface KgPublicPlaylist {
  id: string;
  name: string;
  cover: string;
  playCount: number;
  creator: string;
  songs: KgSong[];
}

/** Navidrome（Subsonic）歌曲条目 */
export interface NdSong {
  id: string;
  title: string;
  artist: string;
  album: string;
  /** 秒 */
  duration: number;
  coverUrl: string;
}

/** Navidrome 专辑条目 */
export interface NdAlbum {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  songCount: number;
  duration: number;
}

/** B 站视频音频条目（rid = "BVxxx-cid"，与后端 qid/缓存键一致） */
export interface BiliTrack {
  rid: string;
  title: string;
  artist: string;
  album: string;
  cover: string;
  durationMs: number;
}

/** 空间/单视频/搜索结果条目（rid 可为纯 bvid，播放时按需解析 cid） */
export interface BiliSpaceItem {
  rid: string;
  title: string;
  artist: string;
  /** UP 主 UID（搜索结果携带，点击可直达 UP 空间） */
  mid?: string;
  cover: string;
  durationMs: number;
  play: number;
  created: number;
}

export interface BiliCollection {
  id: number;
  kind: string;
  title: string;
  total: number;
}

/** 收藏的 UP 主（localStorage 持久化，在线音源页横排展示） */
export interface BiliFollow {
  mid: string;
  name: string;
  face: string;
}

export type BiliSearchOrder = "totalrank" | "click" | "pubdate" | "stow";

/** 在线音源页“当前结果”（存 store：切页返回不丢） */
export type SourcesResult =
  | { type: "video"; rows: BiliSpaceItem[] }
  | {
      type: "search";
      keyword: string;
      order: BiliSearchOrder;
      total: number;
      rows: BiliSpaceItem[];
      pn: number;
      hasMore: boolean;
      loadingMore: boolean;
    }
  | {
      type: "space";
      mid: string;
      name: string;
      face: string;
      fans: string;
      total: number;
      order: "pubdate" | "click" | "stow";
      rows: BiliSpaceItem[];
      pn: number;
      hasMore: boolean;
      loadingMore: boolean;
      collections: BiliCollection[];
      activeCollection: (BiliCollection & {
        rows: BiliSpaceItem[];
        pn: number;
        hasMore: boolean;
        loadingMore: boolean;
      }) | null;
    }
  | { type: "direct"; rows: (BiliSpaceItem & { sourceId: number })[] };

export interface NeteaseTrack {
  id: number;
  name: string;
  ar: { name: string }[];
  al: { name: string; picUrl?: string | null };
  dt: number;
  fee: number;
}

/** QQ 官方榜单（musicToplist.Toplist GetAll） */
export interface QqToplist {
  id: number;
  title: string;
  pic: string;
  updateTime: string;
}

/** 网易云官方榜单（榜单 ID 即歌单 ID） */
export interface NetToplist {
  id: number;
  name: string;
  cover: string;
  updateFrequency: string;
  trackCount: number;
}

/** QQ 随机公开歌单（歌单广场随机抽取） */
export interface QqRandomPlaylist {
  id: number;
  name: string;
  cover: string;
  listenNum: number;
  creator: string;
  songs: QqSong[];
}

/** 网易云随机推荐歌单（个性化推荐池随机抽取，榜单兜底） */
export interface NetRandomPlaylist {
  id: number;
  name: string;
  cover: string;
  playCount: number;
  creator: string;
  songs: NeteaseTrack[];
}

export interface PlayState extends TrackInfo {
  requestId?: number;
  preloadIndex?: number;
  playing: boolean;
  /** 后端“开播代次”（每次换曲 +1），用于区分开播与暂停/恢复 */
  seq?: number;
}

/** 播放状态快照（含进度）：WebView 挂起恢复后前端主动拉取用 */
export interface PlayStateSnapshot extends PlayState {
  pos: number;
}

export interface CurrentTrack extends TrackInfo {
  liked: boolean;
  quality?: string | null;
}

export type RepeatMode = "off" | "all" | "one";

export type QueueItemKind = "track" | "url" | "netease" | "qq" | "kugou" | "bilibili" | "navidrome";

export type QueueItem =
  | { kind: "track" | "netease" | "url"; id: number }
  | { kind: "qq" | "kugou"; id: string }
  | { kind: "bilibili"; id: string }
  | { kind: "navidrome"; id: string };

export type ViewName =
  | "library"
  | "liked"
  | "recent"
  | "sources"
  | "netease"
  | "qq"
  | "kugou"
  | "recognize"
  | "settings"
  | "playlist"
  | "folder"
  | "artist"
  | "album";

/** 在线搜索类别：单曲 / 歌手 / 歌词 / 专辑 / 歌单 */
export type OnlineSearchCategory = "song" | "artist" | "lyric" | "album" | "playlist";

/** 在线搜索：歌手条目（显式携带 source，三平台严格隔离） */
export interface OnlineArtistItem {
  source: OnlineSource;
  id: string;
  name: string;
  cover: string;
  alias: string;
  songCount: number;
  albumCount: number;
}

/** 在线搜索：专辑条目（显式携带 source） */
export interface OnlineAlbumItem {
  source: OnlineSource;
  id: string;
  name: string;
  artist: string;
  cover: string;
  publishTime: string;
  songCount: number;
}

/** 在线搜索：歌单条目（显式携带 source） */
export interface OnlinePlaylistItem {
  source: OnlineSource;
  id: string;
  name: string;
  creator: string;
  cover: string;
  trackCount: number;
  playCount: number;
  description: string;
}

export interface NetLyricItem {
  song: NeteaseTrack;
  lyricSnippet: string;
}

export interface QqLyricItem {
  song: QqSong;
  lyricSnippet: string;
}

export interface KgLyricItem {
  song: KgSong;
  lyricSnippet: string;
}

export interface NetTypedSearchResult {
  source: "netease";
  searchType: OnlineSearchCategory;
  total: number;
  hasMore: boolean;
  songs: NeteaseTrack[];
  lyrics: NetLyricItem[];
  artists: OnlineArtistItem[];
  albums: OnlineAlbumItem[];
  playlists: OnlinePlaylistItem[];
}

export interface QqTypedSearchResult {
  source: "qq";
  searchType: OnlineSearchCategory;
  total: number;
  hasMore: boolean;
  songs: QqSong[];
  lyrics: QqLyricItem[];
  artists: OnlineArtistItem[];
  albums: OnlineAlbumItem[];
  playlists: OnlinePlaylistItem[];
}

export interface KgTypedSearchResult {
  source: "kugou";
  searchType: OnlineSearchCategory;
  total: number;
  hasMore: boolean;
  songs: KgSong[];
  lyrics: KgLyricItem[];
  artists: OnlineArtistItem[];
  albums: OnlineAlbumItem[];
  playlists: OnlinePlaylistItem[];
}

export interface NetCollectionDetail {
  id: number;
  name: string;
  cover: string;
  subtitle: string;
  songs: NeteaseTrack[];
}

export interface QqCollectionDetail {
  id: string;
  name: string;
  cover: string;
  subtitle: string;
  songs: QqSong[];
  hasMore: boolean;
}

export interface KgCollectionDetail {
  id: string;
  name: string;
  cover: string;
  subtitle: string;
  songs: KgSong[];
  hasMore: boolean;
}

/** 单一音源（网易云 / QQ / 酷狗）的独立分类搜索状态桶 */
export interface OnlineTypedSearchState {
  category: OnlineSearchCategory;
  keyword: string;
  searching: boolean;
  searched: boolean;
  page: number;
  offset: number;
  total: number;
  hasMore: boolean;
  neteaseLyrics: NetLyricItem[];
  qqLyrics: QqLyricItem[];
  kugouLyrics: KgLyricItem[];
  artists: OnlineArtistItem[];
  albums: OnlineAlbumItem[];
  playlists: OnlinePlaylistItem[];
}

/** 在线曲库"推荐/合集视图"状态（随便听听/榜单/每日推荐/私人FM/歌手/专辑/歌单详情），按源存放：
 *  存在 store 里保证跳转页再返回时能还原当时的列表 */
export interface OnlineRecState {
  /** 来源：换一批/翻页按来源处理 */
  origin: "random" | "top" | "daily" | "fm" | "artist" | "album" | "playlist";
  title: string;
  cover: string;
  subtitle: string;
  /** 榜单分页：榜单 ID + 已加载页码 + 是否还有更多（列表底部"加载更多"） */
  topId?: number;
  /** 歌手/专辑分页详情 ID（用于翻页加载更多） */
  collectionId?: string | number;
  recPage?: number;
  recHasMore?: boolean;
  /** 可整单收藏时：远程歌单 ID（netease 榜单/歌单、QQ 公开歌单、
   *  酷狗 global_collection_id 字符串或 sid:...） */
  playlistId?: number | string;
  netease?: NeteaseTrack[];
  qq?: QqSong[];
  kugou?: KgSong[];
}

export type OnlineSource = "netease" | "qq" | "kugou";

/** 在线曲库视图内导航快照（搜索/推荐切换前的完整状态），按源存 store，
 *  跳转详情页往返后依然可以逐步返回 */
export interface OnlineNavSnapshot {
  rec: OnlineRecState | null;
  kw: string;
  category?: OnlineSearchCategory;
  typedState?: OnlineTypedSearchState;
  neteaseResults: NeteaseTrack[];
  neteaseTotal: number;
  neteaseReqCount: number;
  neteaseSearched: boolean;
  qqResults: QqSong[];
  qqSearched: boolean;
  qqPage: number;
  qqHasMore: boolean;
  kugouResults: KgSong[];
  kugouSearched: boolean;
  kugouPage: number;
  kugouHasMore: boolean;
}

export interface ScanState {
  active: boolean;
  done: number;
  total: number;
}

export interface DownloadState {
  title: string;
  pct: number;
}

export type LanguagePref = "auto" | "zh" | "en";
export type ProxyMode = "auto" | "custom" | "direct";

export interface SettingsPayload {
  volume: number;
  speed: number;
  eqGains: number[];
  eqEnabled: boolean;
  eqPreamp?: number;
  eqAntiClip?: boolean;
  replayGain?: boolean;
  pitchPreserve?: boolean;
  quality: string;
  qualityNetease: string;
  qualityQq: string;
  qualityKugou: string;
  cacheLimit: number;
  /** 关闭主窗口行为：tray = 最小化到托盘（默认）；exit = 直接退出应用 */
  closeAction: "tray" | "exit";
  /** 启动时自动检查 GitHub 更新（默认开启） */
  autoUpdate: boolean;
  /** WASAPI 独占模式（默认关闭；切换后下一首生效） */
  wasapiExclusive: boolean;
  /** 界面语言：auto = 跟随系统（默认）；zh = 简体中文；en = English */
  language?: LanguagePref;
  /** 网络代理模式：auto = 自动跟随系统（默认）；custom = 自定义代理；direct = 不使用代理 */
  proxyMode?: ProxyMode;
  /** 自定义代理地址 */
  proxyUrl?: string;
}

/** GitHub 最新 release 的更新信息（asset 为本平台安装包） */
export interface UpdateInfo {
  /** 最新版本号（不含 v 前缀） */
  version: string;
  /** release notes（markdown 原文） */
  notes: string;
  /** 本平台安装包附件；release 没有本平台附件时为 null */
  assetName: string | null;
  assetUrl: string | null;
  assetSize: number;
  /** 附件 SHA-256（GitHub 返回 "sha256:<hex>"；缺省 = 无法校验） */
  assetDigest: string | null;
  /** 签名附件（<安装包>.sig，ed25519）；缺失时应用内更新被拒绝 */
  assetSigUrl: string | null;
  publishedAt: string;
  /** 当前安装方式能否应用内自动更新（false → 弹窗引导前往发布页） */
  canInstall: boolean;
}

export interface UserPlaylistMeta {
  id: number;
  name: string;
  trackCount: number;
}

export interface Toast {
  id: number;
  msg: string;
  type: "info" | "error" | "success";
}

/** 资料库 / 我喜欢 / 最近播放的排序键 */
export type SortKey = "manual" | "title" | "artist" | "album" | "duration" | "added";

/** 需要持久化排序偏好的列表视图（最近播放保持时间线语义，不持久化） */
export type SortableList = "library" | "liked";

export interface ListSortPref {
  key: SortKey;
  dir: 1 | -1;
}

/** 批量下载单条在线曲目描述（歌单整单下载 / 批量多选下载共用） */
export interface OnlineDownloadRow {
  kind: string;
  id: string | number;
  name: string;
  artist: string;
  album: string;
  cover: string;
  durationMs: number;
  mediaMid?: string;
  albumAudioId?: number;
  hqHash?: string;
  sqHash?: string;
  superHash?: string;
}

/** 歌单批量下载实时进度（驱动播放条顶部进度与取消入口） */
export interface BatchDownloadState {
  playlistName: string;
  subDir: string;
  total: number;
  done: number;
  succeeded: number;
  skipped: number;
  failed: number;
  currentTitle: string;
  /** 节流等待 / 限流冷却等状态提示，空串表示正在下载当前曲 */
  statusText: string;
}

/** 听歌识曲识别到的原曲元数据 */
export interface RecognizedMeta {
  title: string;
  artist: string;
  album: string;
  cover: string;
}

/** 听歌识曲最终结果（识别元数据 + 三大音源各自独立的可播匹配条目） */
export interface RecognizeResult {
  recognized: RecognizedMeta;
  netease: NeteaseTrack[];
  qq: QqSong[];
  kugou: KgSong[];
  capturedMs: number;
}

/** 听歌识曲实时事件载荷（recognize://tick） */
export interface RecognizeTickEvent {
  phase: "listening" | "identifying" | "matching";
  level: number;
  elapsedMs: number;
  activeMs: number;
  hasSignal: boolean;
  recognized?: RecognizedMeta;
}

/** 在线搜索联想建议条目 */
export interface OnlineSuggestItem {
  kind: "keyword" | "song" | "artist" | "album" | "playlist";
  text: string;
  subtitle?: string;
  id?: string;
  cover?: string;
}

export interface OnlineSearchSuggest {
  source: OnlineSource;
  keyword: string;
  items: OnlineSuggestItem[];
}

/** 用户添加到侧边栏“播放列表”区的本地目录（实时同步该目录及子目录下的本地歌曲） */
export interface PinnedFolder {
  /** 规范化目录路径键（用于去重与前缀匹配） */
  key: string;
  /** 原始目录完整路径（打开文件管理器 / tooltip 用） */
  path: string;
  /** 侧边栏展示名称（默认目录名，可单独重命名而不改磁盘目录） */
  name: string;
}
