import { memo, useEffect, useRef, useState } from "react";
import { Music2 } from "lucide-react";
import { api, coverSrc } from "../api";
import {
  evictRemoteCover,
  fetchRemoteCover,
  getCachedRemoteCover,
  gradientFor,
  hashStr,
  isRemoteCover,
} from "../utils";

// 共享单个 IntersectionObserver：未虚拟化网格中的远程封面滚入视口附近（240px）才触发后端下载 IPC
const coverListeners = new WeakMap<Element, () => void>();
let sharedCoverObserver: IntersectionObserver | null = null;
function getCoverObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedCoverObserver) {
    sharedCoverObserver = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            const cb = coverListeners.get(e.target);
            if (cb) {
              sharedCoverObserver?.unobserve(e.target);
              coverListeners.delete(e.target);
              cb();
            }
          }
        }
      },
      { rootMargin: "240px" }
    );
  }
  return sharedCoverObserver;
}

interface CoverImgProps {
  src?: string;
  seed: string;
  className?: string;
  iconSize?: number;
  /**
   * 列表小图档：本地 .jpg 封面优先加载 160px 缩略图（<hash>_s.jpg），
   * 缺失（旧库未迁移）时回退原图。64px 行高用不到 600px 解码位图，
   * 小图把列表滚动的解码缓存从 ~1.4MB/张 压到 ~100KB/张
   */
  small?: boolean;
}

function CoverImg({ src, seed, className = "", iconSize = 18, small = false }: CoverImgProps) {
  const isRemote = isRemoteCover(src);
  const syncHit = isRemote && src ? getCachedRemoteCover(src) : null;
  const [err, setErr] = useState(false);
  const [smallMissing, setSmallMissing] = useState(false);
  const [retriedRemote, setRetriedRemote] = useState(false);
  // 绑定 src 一起存，避免 src 切换首帧闪现上一首的本地缓存路径
  const [remoteState, setRemoteState] = useState<{ src: string; path: string } | null>(
    syncHit && src ? { src, path: syncHit } : null
  );
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setErr(false);
    setSmallMissing(false);
    setRetriedRemote(false);
    if (!isRemote || !src) {
      setRemoteState(null);
      return;
    }
    const cached = getCachedRemoteCover(src);
    if (cached) {
      setRemoteState({ src, path: cached });
      return;
    }
    setRemoteState(null);
    let alive = true;
    const startFetch = () => {
      if (!alive) return;
      fetchRemoteCover(src, api.fetchCover).then((path) => {
        if (alive && path) setRemoteState({ src, path });
      });
    };
    const el = hostRef.current;
    const obs = el ? getCoverObserver() : null;
    if (el && obs) {
      coverListeners.set(el, startFetch);
      obs.observe(el);
      return () => {
        alive = false;
        obs.unobserve(el);
        coverListeners.delete(el);
      };
    }
    startFetch();
    return () => {
      alive = false;
    };
  }, [src, isRemote]);

  const isLocal = !!src && !isRemote;
  const resolvedRemote = syncHit ?? (remoteState && remoteState.src === src ? remoteState.path : null);
  const effectiveLocalPath = isLocal ? src : resolvedRemote;
  // 本地封面与已落盘远程封面（fetch_cover_task 同步生成 _s.jpg）均优先走 160px 缩略图
  const useSmall =
    small && !!effectiveLocalPath && !smallMissing && /\.(jpg|jpeg|png)$/i.test(effectiveLocalPath);
  const url = effectiveLocalPath
    ? coverSrc(
        useSmall
          ? effectiveLocalPath.replace(/\.(jpg|jpeg|png)$/i, "_s.jpg")
          : effectiveLocalPath
      )
    : "";
  if (url && !err) {
    return (
      <img
        src={url}
        alt=""
        draggable={false}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => {
          // 1) 小图不存在：回退原图重试一次
          if (useSmall) {
            setSmallMissing(true);
            return;
          }
          // 2) 远程缓存文件被清理/LRU 淘汰：驱逐内存缓存并重下一次自愈
          if (isRemote && src && !retriedRemote) {
            evictRemoteCover(src);
            setRetriedRemote(true);
            setRemoteState(null);
            fetchRemoteCover(src, api.fetchCover).then((path) => {
              if (path) setRemoteState({ src, path });
              else setErr(true);
            });
            return;
          }
          setErr(true);
        }}
        className={`object-cover object-center bg-[var(--shade)] ${className}`}
      />
    );
  }
  // 用乘法散列的高位选择九宫格，分散相近曲名的默认封面。
  const scene = (Math.imul(hashStr(seed), 0x9e3779b1) >>> 16) % 9;
  return (
    <div
      ref={hostRef}
      className={`cover-placeholder flex items-center justify-center text-[var(--ink)]/40 ${className}`}
      data-scene={scene}
      style={{ backgroundImage: gradientFor(seed) }}
    >
      <Music2 size={iconSize} strokeWidth={1.6} />
    </div>
  );
}

export default memo(CoverImg);
