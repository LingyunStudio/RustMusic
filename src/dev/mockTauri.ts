// 开发预览专用：在纯浏览器里模拟 Tauri IPC，让 UI 能脱离后端渲染。
// 仅用于界面设计预览（vite 打开 preview.html），不参与应用构建/打包。
import type { NetTypedSearchResult, Playlist, PlaylistEntryMeta } from "../types";

const TRACK_TITLES: [string, string, string, number][] = [
  ["Midnight Harbor", "Aria Chen", "City Lights", 214],
  ["Glass Cathedral", "Northern Lights", "Refraction", 257],
  ["Velvet Rain", "The Blue Hour", "Nocturne", 198],
  ["Paper Planes Home", "Ivy & Oak", "Small Hours", 236],
  ["Golden Hour Drive", "Sunset Express", "Highway Songs", 189],
  ["Static Bloom", "Neon Garden", "Chlorophyll", 244],
  ["Slow Tide", "Marina Vault", "Undertow", 301],
  ["Amber Static", "Field Notes", "Longwave", 175],
  ["Cirrus", "Altitude", "Weather Systems", 268],
  ["Low Light Quarter", "The Blue Hour", "Nocturne", 223],
  ["Neon Monsoon", "City Lights", "Chlorophyll", 210],
  ["Salt & Cedar", "Harbor Voices", "Driftwood", 256],
  ["Winter Bells", "Yuki Tanaka", "First Snow", 187],
  ["Echo Park '89", "Synth Drive", "Retrograde", 232],
  ["Copper Sky", "Sunset Express", "Highway Songs", 245],
];

const tracks = TRACK_TITLES.map(([title, artist, album, dur], i) => ({
  id: i + 1,
  path: `C:/Music/${artist}/${album}/${String(i + 1).padStart(2, "0")} ${title}.flac`,
  title,
  artist,
  album,
  albumArtist: artist,
  trackNo: i + 1,
  disc: 1,
  year: 2019 + (i % 6),
  duration: dur,
  format: "flac",
  bitrate: 986,
  sampleRate: 44100,
  bitDepth: 16,
  cover: "",
  hasLrc: true,
  size: dur * 120_000,
  mtime: Math.floor(Date.now() / 1000) - i * 86_400,
  liked: i % 4 === 0,
  playCount: (i * 7) % 31,
  lastPlayed: Math.floor(Date.now() / 1000) - i * 3_600,
  likedAt: i % 4 === 0 ? Math.floor(Date.now() / 1000) - i * 86_400 : 0,
  missing: false,
}));

const lyricResults = [
  "港湾的霓虹落在最后一班渡船上",
  "玻璃窗里，霓虹连成一座城",
  "细雨把霓虹晕成一抹深紫色",
  "沿着霓虹的倒影，折一架纸飞机",
  "街角的霓虹接住最后一缕夕阳",
  "霓虹悄悄穿过夜色，在屋顶开花",
].map((lyricSnippet, index) => {
  const { id, title, artist, album, duration } = tracks[index];
  return {
    song: { id, name: title, ar: [{ name: artist }], al: { name: album }, dt: duration * 1000, fee: 0 },
    lyricSnippet,
  };
});

const playlists: Playlist[] = [
  { id: 1, name: "深夜专注", trackIds: [1, 2, 3, 4], entries: [], entryCount: 4, entriesLoaded: true, cover: "", createdAt: Date.now() },
  { id: 2, name: "通勤快歌", trackIds: [5, 6, 7], entries: [], entryCount: 3, entriesLoaded: true, cover: "", createdAt: Date.now() },
  { id: 3, name: "雨天爵士", trackIds: [8, 9], entries: [], entryCount: 2, entriesLoaded: true, cover: "", createdAt: Date.now() },
];

let nextEntry = 1;
function localEntry(id: number): PlaylistEntryMeta {
  const { title, artist, album, cover, duration } = tracks[id - 1];
  return { rowid: nextEntry++, kind: "local", trackId: id, onlineId: null, title, artist, album, cover, duration };
}
for (const list of playlists) list.entries = list.trackIds.map(localEntry);

export const previewSettings = {
  volume: 0.72,
  speed: 1,
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  eqEnabled: false,
  eqPreamp: 0,
  eqAntiClip: true,
  replayGain: false,
  pitchPreserve: true,
  quality: "lossless",
  qualityNetease: "lossless",
  qualityQq: "lossless",
  qualityKugou: "lossless",
  cacheLimit: 2 * 1024 * 1024 * 1024,
  closeAction: "tray" as const,
  autoUpdate: false,
  wasapiExclusive: false,
};

const nowPlaying = {
  id: 1,
  kind: "track",
  path: tracks[0].path,
  title: tracks[0].title,
  artist: tracks[0].artist,
  album: tracks[0].album,
  cover: "",
  durationMs: tracks[0].duration * 1000,
  nid: null,
  qid: null,
  kgid: null,
  quality: "FLAC",
  playing: true,
  pos: 47_000,
  seq: 1,
};

type PreviewCommands = Record<string, (args: Record<string, unknown>) => unknown>;

export function installMockTauri(commands?: PreviewCommands) {
  const w = window as unknown as Record<string, unknown>;
  const listeners = new Map<number, string>();

  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_event: string, id: number) {
      listeners.delete(id);
      delete w[`_${id}`];
    },
  };
  w.__TAURI_INTERNALS__ = {
    transformCallback: (cb: unknown) => {
      const id = Math.floor(Math.random() * 1e9);
      w[`_${id}`] = cb;
      return id;
    },
    convertFileSrc: (filePath: string) => filePath,
    metadata: { currentWindow: { label: "main" }, currentWebview: {} },
    plugins: {},
    async invoke(cmd: string, args?: Record<string, unknown>) {
      if (commands && Object.prototype.hasOwnProperty.call(commands, cmd)) {
        return commands[cmd](args ?? {});
      }
      if (cmd === "plugin:event|listen") {
        const handler = (args as { handler?: number } | undefined)?.handler;
        if (commands && handler != null) listeners.set(handler, String(args?.event));
        if (handler != null && args?.event === "webview://resumed") {
          setTimeout(() => {
            const cb = w[`_${handler}`] as
              | ((p: unknown) => void)
              | undefined;
            cb?.({ event: "webview://resumed", id: handler, payload: null });
          }, 60);
        }
        return handler ?? 0;
      }
      switch (cmd) {
        case "get_settings":
          return previewSettings;
        case "list_tracks":
          return tracks;
        case "list_folders":
          return [{ id: 1, path: "C:/Music" }];
        case "list_playlists":
          return structuredClone(playlists);
        case "get_playlist_entries":
          return structuredClone(playlists.find(p => p.id === args?.playlistId)?.entries ?? []);
        case "create_playlist": {
          const id = playlists.length + 1;
          playlists.push({ id, name: String(args?.name), trackIds: [], entries: [], entryCount: 0,
            entriesLoaded: true, cover: "", createdAt: Date.now() });
          return id;
        }
        case "add_to_playlist":
        case "add_tracks_to_playlist":
        case "add_online_to_playlist":
        case "add_online_tracks_to_playlist": {
          const list = playlists.find(p => p.id === args?.playlistId);
          if (!list || !args) return 0;
          const before = list.entries.length;
          if (cmd.startsWith("add_online")) {
            const rows = (args.rows ?? [args]) as Parameters<typeof import("../api").api.addOnlineTracksToPlaylist>[1];
            for (const row of rows) {
              if (list.entries.some(e => e.kind === row.kind && e.onlineId === row.rid)) continue;
              list.entries.push({ ...row, kind: row.kind as PlaylistEntryMeta["kind"], rowid: nextEntry++,
                trackId: null, onlineId: row.rid, duration: row.durationMs / 1000 });
            }
          } else {
            for (const id of (args.trackIds ?? [args.trackId]) as number[]) {
              if (!tracks[id - 1] || list.trackIds.includes(id)) continue;
              list.trackIds.push(id);
              list.entries.push(localEntry(id));
            }
          }
          list.entryCount = list.entries.length;
          return list.entryCount - before;
        }
        case "list_sources":
          return [];
        case "netease_status":
        case "qq_status":
        case "bilibili_status":
        case "kugou_status":
          return { loggedIn: false, nickname: "" };
        case "get_play_state":
          return nowPlaying;
        case "get_scan_state":
          return { active: false, done: 0, total: 0 };
        case "desktop_lyrics_is_open":
          return false;
        case "liked_online_list":
        case "recent_online_list":
        case "downloaded_online_list":
          return [];
        case "cache_stats":
          return { bytes: 0, files: 0 };
        case "auto_check_update":
        case "check_update":
          return null;
        case "get_app_info":
          return { version: "1.0.0", dataDir: "C:/dev-preview", platform: "windows" };
        case "list_output_devices":
          return { devices: [{ name: "Speakers (Mock)", isDefault: true }], current: "Speakers (Mock)", preference: null };
        case "taskbar_lyrics_list_displays":
          return [{ id: "MONITOR-1", name: "Display 1", primary: true, has_taskbar: true }];
        case "get_lyrics":
          return {
            synced: false,
            lines: [],
          };
        case "netease_search":
        case "qq_search":
        case "kugou_search":
          return { songs: [], total: 0 };
        case "bilibili_search":
          return { items: [], total: 0 };
        case "netease_search_typed": {
          if (args?.searchType !== "lyric") return null;
          const keyword = String(args.keyword);
          const lyrics = lyricResults.filter((item) => item.lyricSnippet.includes(keyword));
          return {
            source: "netease", searchType: "lyric", total: lyrics.length, hasMore: false,
            songs: [], lyrics, artists: [], albums: [], playlists: [],
          } satisfies NetTypedSearchResult;
        }
        case "netease_search_suggest":
        case "qq_search_suggest":
        case "kugou_search_suggest":
          return { source: "netease", keyword: "", items: [] };
        case "dlyrics_get_state":
          return {};
        default:
          // 其余命令一律安全空返回：预览环境不产生副作用
          return null;
      }
    },
  };
  return (event: string, payload: unknown) => {
    for (const [id, name] of listeners) {
      if (name === event) {
        const callback = w[`_${id}`] as ((e: unknown) => void) | undefined;
        callback?.({ event, id, payload });
      }
    }
  };
}
