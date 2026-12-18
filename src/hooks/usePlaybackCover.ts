import { useEffect, useState } from "react";
import { api, coverSrc } from "../api";
import { fetchRemoteCover, getCachedRemoteCover, isRemoteCover } from "../utils";

/** 播放条、背景和播放页共用落盘请求，以同一路径取色，避免原图重复下载和解码。 */
export function usePlaybackCover(src = "") {
  const remote = isRemoteCover(src);
  const [result, setResult] = useState<{ src: string; path: string | null } | null>(null);
  useEffect(() => {
    if (!remote) return;
    const controller = new AbortController();
    const { signal } = controller;
    fetchRemoteCover(src, api.fetchCover, signal, true).then((path) => {
      if (!signal.aborted) setResult({ src, path });
    });
    return () => controller.abort();
  }, [src, remote]);

  const settled = result?.src === src;
  const path = remote ? (settled ? result.path : getCachedRemoteCover(src)) : src;
  return {
    coverUrl: path ? coverSrc(path) : "",
    // 仅当落盘失败时才尝试原始地址取色。
    paletteSource: path || (settled ? src : ""),
  };
}
