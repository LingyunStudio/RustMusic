import { useEffect, useState } from "react";
import { api, coverSrc } from "../api";
import { useStore } from "../store";
import { fetchRemoteCover, getCachedRemoteCover, isRemoteCover } from "../utils";

/** 背景和播放页共用取色来源。羊年主题使用固定配色，唱片封面由 CoverImg 单独显示。 */
export function usePlaybackCover() {
  const src = useStore((s) => s.uiTheme === "sheep" ? "" : s.current?.cover ?? "");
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
    cover: src,
    coverUrl: path ? coverSrc(path) : "",
    // 仅当落盘失败时才尝试原始地址取色。
    paletteSource: path || (settled ? src : ""),
  };
}
