import { useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { useI18n } from "../../i18n";
import { useStore } from "../../store";
import type {
  NeteaseTrack,
  OnlineAlbumItem,
  OnlineArtistItem,
  OnlinePlaylistItem,
  OnlineRecState,
  QqSong,
  QueueItem,
} from "../../types";
import type { Source } from "../../utils/online";
import {
  cacheRecSongs,
  fetchSourceToplists,
  mergeUniqueById,
  type ToplistBrief,
} from "./mappers";

export async function fetchChart(source: Source, t: ToplistBrief, page: number, subtitle: string, prev?: OnlineRecState) {
  let next: OnlineRecState;
  if (source === "netease") {
    const r = await api.neteaseToplistTracks(t.id, page);
    next = {
      origin: "top",
      title: t.name,
      cover: t.cover,
      subtitle,
      playlistId: t.id,
      topId: t.id,
      recPage: page,
      recHasMore: r.hasMore,
      netease: mergeUniqueById(prev?.netease, r.songs as NeteaseTrack[]),
    };
  } else if (source === "qq") {
    const r = await api.qqToplistTracks(t.id, page);
    next = {
      origin: "top",
      title: t.name,
      cover: t.cover,
      subtitle,
      topId: t.id,
      recPage: page,
      recHasMore: r.hasMore,
      qq: mergeUniqueById(prev?.qq, r.songs as QqSong[]),
    };
  } else {
    const r = await api.kugouToplistTracks(t.id, page);
    next = {
      origin: "top",
      title: t.name,
      cover: t.cover,
      subtitle,
      topId: t.id,
      recPage: page,
      recHasMore: r.hasMore,
      kugou: mergeUniqueById(prev?.kugou, r.songs),
    };
  }
  const prevLen =
    source === "netease"
      ? prev?.netease?.length ?? 0
      : source === "qq"
        ? prev?.qq?.length ?? 0
        : prev?.kugou?.length ?? 0;
  const merged =
    source === "netease" ? next.netease : source === "qq" ? next.qq : next.kugou;
  const fresh = (merged ?? []).slice(prevLen).map((item) => ({ kind: source, id: item.id }) as QueueItem);
  return { next, fresh };
}

/** 封装在线曲库的榜单/随机歌单/每日推荐/私人FM 以及歌手/专辑/歌单详情拉取逻辑 */
export function useOnlineBrowse({
  source,
  sourceName,
  neteaseLoggedIn,
  pushNav,
}: {
  source: Source;
  sourceName: string;
  neteaseLoggedIn: boolean;
  pushNav: () => void;
}) {
  const { tr } = useI18n();
  const rec = useStore((s) => s.onlineRec[source]);
  const importNeteasePlaylist = useStore((s) => s.importNeteasePlaylist);
  const importQqPlaylist = useStore((s) => s.importQqPlaylist);
  const importKugouPlaylist = useStore((s) => s.importKugouPlaylist);
  const toast = useStore((s) => s.toast);

  const setRec = (r: OnlineRecState | null) => useStore.getState().setOnlineRec(source, r);
  const [recLoading, setRecLoading] = useState(false);
  const recGenRef = useRef(0);
  const [toplists, setToplists] = useState<ToplistBrief[]>([]);

  useEffect(() => {
    return () => {
      recGenRef.current += 1;
    };
  }, [source]);

  useEffect(() => {
    let dead = false;
    fetchSourceToplists(source)
      .then((list) => {
        if (!dead) setToplists(list);
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [source]);

  const cancelPendingRec = () => {
    recGenRef.current += 1;
    setRecLoading(false);
  };

  const loadRandom = async () => {
    if (recLoading) return;
    const gen = ++recGenRef.current;
    setRecLoading(true);
    try {
      let next: OnlineRecState;
      if (source === "netease") {
        const r = await api.neteaseRandomPlaylist();
        if (gen !== recGenRef.current) return;
        next = {
          origin: "random",
          title: r.name,
          cover: r.cover,
          subtitle: r.creator,
          playlistId: r.id,
          netease: r.songs,
        };
      } else if (source === "qq") {
        const r = await api.qqRandomPlaylist();
        if (gen !== recGenRef.current) return;
        next = {
          origin: "random",
          title: r.name,
          cover: r.cover,
          subtitle: r.creator,
          playlistId: r.id,
          qq: r.songs,
        };
      } else {
        const r = await api.kugouRandomPlaylist();
        if (gen !== recGenRef.current) return;
        next = {
          origin: "random",
          title: r.name,
          cover: r.cover,
          subtitle: r.creator,
          playlistId: r.id,
          kugou: r.songs,
        };
      }
      cacheRecSongs(next);
      setRec(next);
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  const loadToplist = async (t: ToplistBrief, page = 1): Promise<QueueItem[]> => {
    if (recLoading) return [];
    const gen = ++recGenRef.current;
    setRecLoading(true);
    try {
      const prev = page > 1 && rec?.origin === "top" && rec.topId === t.id ? rec : undefined;
      const { next, fresh } = await fetchChart(source, t, page, tr(`${sourceName}官方榜单`, `${sourceName} Top Charts`), prev);
      if (gen !== recGenRef.current) return [];
      cacheRecSongs(next);
      setRec(next);
      return fresh;
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
      return [];
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  const loadNeteaseFeed = async (
    kind: "daily" | "fm",
    loader: () => Promise<{ songs: NeteaseTrack[] }>,
  ) => {
    if (recLoading) return;
    if (!neteaseLoggedIn) {
      toast(
        tr(
          "请先扫码登录网易云账号",
          "Please sign in to NetEase Cloud Music via QR code first",
        ),
        "error",
      );
      return;
    }
    setRecLoading(true);
    const gen = ++recGenRef.current;
    try {
      const r = await loader();
      if (gen !== recGenRef.current) return;
      const next: OnlineRecState =
        kind === "daily"
          ? {
              origin: "daily",
              title: tr("每日推荐", "Daily Mix"),
              cover: "",
              subtitle: tr("根据你的听歌口味生成", "Curated from your listening taste"),
              netease: r.songs,
            }
          : {
              origin: "fm",
              title: tr("私人 FM", "Personal FM"),
              cover: "",
              subtitle: tr("换个批次继续听", "Refresh for another batch"),
              netease: r.songs,
            };
      cacheRecSongs(next);
      setRec(next);
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  const saveRecPlaylist = async () => {
    if (!rec?.playlistId || recLoading) return;
    try {
      if (source === "netease") await importNeteasePlaylist(rec.playlistId as number, rec.title);
      else if (source === "qq") await importQqPlaylist(rec.playlistId as number, rec.title);
      else await importKugouPlaylist(String(rec.playlistId), rec.title);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const openSearchedArtist = async (artist: OnlineArtistItem, page = 1) => {
    if (artist.source !== source || recLoading) return;
    const gen = ++recGenRef.current;
    const append = page > 1 && rec?.origin === "artist" && String(rec.collectionId) === artist.id;
    if (!append) pushNav();
    setRecLoading(true);
    try {
      let next: OnlineRecState;
      if (source === "netease") {
        const r = await api.neteaseArtistTracks(Number(artist.id));
        if (gen !== recGenRef.current) return;
        next = {
          origin: "artist",
          title: artist.name || r.name,
          cover: artist.cover || r.cover,
          subtitle: tr("网易云歌手热门歌曲", "NetEase Artist Top Tracks"),
          collectionId: artist.id,
          recPage: 1,
          recHasMore: false,
          netease: r.songs,
        };
      } else if (source === "qq") {
        const r = await api.qqSingerTracks(artist.id, page);
        if (gen !== recGenRef.current) return;
        next = {
          origin: "artist",
          title: artist.name || r.name,
          cover: artist.cover || r.cover,
          subtitle: tr("QQ 音乐歌手热门歌曲", "QQ Music Artist Top Tracks"),
          collectionId: artist.id,
          recPage: page,
          recHasMore: r.hasMore,
          qq: mergeUniqueById(append ? rec?.qq : undefined, r.songs),
        };
      } else {
        const r = await api.kugouSingerTracks(Number(artist.id), page);
        if (gen !== recGenRef.current) return;
        next = {
          origin: "artist",
          title: artist.name || r.name,
          cover: artist.cover || r.cover,
          subtitle: tr("酷狗歌手热门歌曲", "KuGou Artist Top Tracks"),
          collectionId: artist.id,
          recPage: page,
          recHasMore: r.hasMore,
          kugou: mergeUniqueById(append ? rec?.kugou : undefined, r.songs),
        };
      }
      cacheRecSongs(next);
      setRec(next);
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  const openSearchedAlbum = async (album: OnlineAlbumItem, page = 1) => {
    if (album.source !== source || recLoading) return;
    const gen = ++recGenRef.current;
    const append = page > 1 && rec?.origin === "album" && String(rec.collectionId) === album.id;
    if (!append) pushNav();
    setRecLoading(true);
    try {
      let next: OnlineRecState;
      if (source === "netease") {
        const r = await api.neteaseAlbumTracks(Number(album.id));
        if (gen !== recGenRef.current) return;
        next = {
          origin: "album",
          title: album.name || r.name,
          cover: album.cover || r.cover,
          subtitle: album.artist || r.subtitle || tr("网易云专辑", "NetEase Album"),
          collectionId: album.id,
          recPage: 1,
          recHasMore: false,
          netease: r.songs,
        };
      } else if (source === "qq") {
        const r = await api.qqAlbumTracks(album.id);
        if (gen !== recGenRef.current) return;
        next = {
          origin: "album",
          title: album.name || r.name,
          cover: album.cover || r.cover,
          subtitle: album.artist || r.subtitle || tr("QQ 音乐专辑", "QQ Music Album"),
          collectionId: album.id,
          recPage: 1,
          recHasMore: false,
          qq: r.songs,
        };
      } else {
        const r = await api.kugouAlbumTracks(Number(album.id), page);
        if (gen !== recGenRef.current) return;
        next = {
          origin: "album",
          title: album.name || r.name,
          cover: album.cover || r.cover,
          subtitle: album.artist || r.subtitle || tr("酷狗专辑", "KuGou Album"),
          collectionId: album.id,
          recPage: page,
          recHasMore: r.hasMore,
          kugou: mergeUniqueById(append ? rec?.kugou : undefined, r.songs),
        };
      }
      cacheRecSongs(next);
      setRec(next);
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  const openSearchedPlaylist = async (pl: OnlinePlaylistItem) => {
    if (pl.source !== source || recLoading) return;
    const gen = ++recGenRef.current;
    pushNav();
    setRecLoading(true);
    try {
      let next: OnlineRecState;
      if (source === "netease") {
        const pid = Number(pl.id);
        const r = await api.neteasePlaylistTracks(pid);
        if (gen !== recGenRef.current) return;
        next = {
          origin: "playlist",
          title: pl.name,
          cover: pl.cover,
          subtitle: pl.creator || tr("网易云歌单", "NetEase Playlist"),
          playlistId: pid,
          netease: r.songs,
        };
      } else if (source === "qq") {
        const pid = Number(pl.id);
        const r = await api.qqPlaylistTracks(pid);
        if (gen !== recGenRef.current) return;
        next = {
          origin: "playlist",
          title: pl.name || r.name,
          cover: pl.cover || r.cover,
          subtitle: pl.creator || r.creator || tr("QQ 音乐歌单", "QQ Music Playlist"),
          playlistId: pid,
          qq: r.songs,
        };
      } else {
        const r = await api.kugouPlaylistTracks(pl.id);
        if (gen !== recGenRef.current) return;
        next = {
          origin: "playlist",
          title: pl.name || r.name,
          cover: pl.cover || r.cover,
          subtitle: pl.creator || r.creator || tr("酷狗歌单", "KuGou Playlist"),
          playlistId: pl.id,
          kugou: r.songs,
        };
      }
      cacheRecSongs(next);
      setRec(next);
    } catch (e) {
      if (gen === recGenRef.current) toast(String(e), "error");
    } finally {
      if (gen === recGenRef.current) setRecLoading(false);
    }
  };

  return {
    rec,
    setRec,
    recLoading,
    toplists,
    cancelPendingRec,
    loadRandom,
    loadToplist,
    loadNeteaseFeed,
    saveRecPlaylist,
    openSearchedArtist,
    openSearchedAlbum,
    openSearchedPlaylist,
  };
}
