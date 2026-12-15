//! 当前播放曲目的跨源“喜欢/收藏”统一 Hook：
//! 供 `PlayerBar`、`MiniPlayer`、`NowPlaying`、`NowPlaying.skeuo` 四处共享，
//! 彻底消除 5 份重复的 6 音源喜欢分支代码（本地 / 网易云 / QQ / 酷狗 / B 站 / Navidrome）。

import { useCallback, useMemo } from "react";
import { useStore } from "../store";

export function useCurrentTrackLike() {
  const current = useStore((s) => s.current);
  const neteaseLiked = useStore((s) => s.neteaseLiked);
  const savedOnline = useStore((s) => s.savedOnline);
  const likedOnline = useStore((s) => s.likedOnline);
  const toggleLike = useStore((s) => s.toggleLike);
  const neteaseToggleLike = useStore((s) => s.neteaseToggleLike);
  const toggleLikeOnline = useStore((s) => s.toggleLikeOnline);

  const canLike =
    current != null &&
    ((current.kind === "track" && current.id != null) ||
      (current.kind === "netease" && current.nid != null) ||
      (current.kind === "qq" && current.qid != null) ||
      (current.kind === "kugou" && current.kgid != null) ||
      (current.kind === "bilibili" && current.qid != null) ||
      (current.kind === "navidrome" && current.qid != null));

  const isLiked = useMemo(() => {
    if (!current) return false;
    if (current.kind === "track" && current.id != null) return !!current.liked;
    if (current.kind === "netease" && current.nid != null) {
      return !!(savedOnline[`netease-${current.nid}`] || neteaseLiked[current.nid]);
    }
    if (current.kind === "qq" && current.qid != null) {
      return (
        !!savedOnline[`qq-${current.qid}`] ||
        likedOnline.some((e) => e.kind === "qq" && e.onlineId === current.qid)
      );
    }
    if (current.kind === "kugou" && current.kgid != null) {
      return (
        !!savedOnline[`kugou-${current.kgid}`] ||
        likedOnline.some((e) => e.kind === "kugou" && e.onlineId === current.kgid)
      );
    }
    if (current.kind === "bilibili" && current.qid != null) {
      return (
        !!savedOnline[`bilibili-${current.qid}`] ||
        likedOnline.some((e) => e.kind === "bilibili" && e.onlineId === current.qid)
      );
    }
    if (current.kind === "navidrome" && current.qid != null) {
      return (
        !!savedOnline[`navidrome-${current.qid}`] ||
        likedOnline.some((e) => e.kind === "navidrome" && e.onlineId === current.qid)
      );
    }
    return false;
  }, [current, neteaseLiked, savedOnline, likedOnline]);

  const handleToggleLike = useCallback(() => {
    const st = useStore.getState();
    const cur = st.current;
    if (!cur) return;
    if (cur.kind === "track" && cur.id != null) {
      toggleLike(cur.id);
    } else if (cur.kind === "netease" && cur.nid != null) {
      const nid = cur.nid;
      if (!st.savedOnline[`netease-${nid}`] && st.neteaseLiked[nid]) {
        neteaseToggleLike(nid);
      } else {
        toggleLikeOnline({
          kind: "netease",
          id: nid,
          name: cur.title,
          artist: cur.artist,
          album: cur.album,
          cover: cur.cover,
          durationMs: cur.durationMs,
          mediaMid: "",
          vip: false,
        });
      }
    } else if (cur.kind === "qq" && cur.qid != null) {
      const entry = [...st.likedOnline, ...st.recentOnline].find(
        (e) => e.kind === "qq" && e.onlineId === cur.qid
      );
      toggleLikeOnline({
        kind: "qq",
        id: cur.qid,
        name: cur.title,
        artist: cur.artist,
        album: cur.album,
        cover: cur.cover,
        durationMs: cur.durationMs,
        mediaMid: entry?.mediaMid ?? "",
        vip: entry?.vip ?? false,
      });
    } else if (cur.kind === "kugou" && cur.kgid != null) {
      const entry = [...st.likedOnline, ...st.recentOnline].find(
        (e) => e.kind === "kugou" && e.onlineId === cur.kgid
      );
      toggleLikeOnline({
        kind: "kugou",
        id: cur.kgid,
        name: cur.title,
        artist: cur.artist,
        album: cur.album,
        cover: cur.cover,
        durationMs: cur.durationMs,
        mediaMid: entry?.mediaMid ?? "",
        vip: entry?.vip ?? false,
      });
    } else if (cur.kind === "bilibili" && cur.qid != null) {
      toggleLikeOnline({
        kind: "bilibili",
        id: cur.qid,
        name: cur.title,
        artist: cur.artist,
        album: cur.album,
        cover: cur.cover,
        durationMs: cur.durationMs,
        mediaMid: "",
        vip: false,
      });
    } else if (cur.kind === "navidrome" && cur.qid != null) {
      toggleLikeOnline({
        kind: "navidrome",
        id: cur.qid,
        name: cur.title,
        artist: cur.artist,
        album: cur.album,
        cover: cur.cover,
        durationMs: cur.durationMs,
        mediaMid: "",
        vip: false,
      });
    }
  }, [toggleLike, neteaseToggleLike, toggleLikeOnline]);

  return { canLike, isLiked, handleToggleLike };
}
