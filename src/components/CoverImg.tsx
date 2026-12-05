import { memo, useEffect, useRef, useState } from "react";
import { Music2 } from "lucide-react";
import { api, coverSrc } from "../api";
import { fetchRemoteCover, getCachedRemoteCover, gradientFor } from "../utils";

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
  const isRemote = !!src && (src.startsWith("http://") || src.startsWith("https://"));
  const syncHit = isRemote && src ? getCachedRemoteCover(src) : null;
  const [err, setErr] = useState(false);
  const [smallMissing, setSmallMissing] = useState(false);
  // 命中进程内同步缓存时首帧直出 <img>，避免虚拟滚动闪烁与二次渲染
  const [remoteLocal, setRemoteLocal] = useState<string | null>(syncHit);
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setErr(false);
    setSmallMissing(false);
    if (!isRemote || !src) {
      setRemoteLocal(null);
      return;
    }
    const cached = getCachedRemoteCover(src);
    if (cached) {
      setRemoteLocal(cached);
      return;
    }
    setRemoteLocal(null);
    let alive = true;
    const startFetch = () => {
      if (!alive) return;
      fetchRemoteCover(src, api.fetchCover).then((path) => {
        if (alive && path) setRemoteLocal(path);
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
  const useSmall = small && isLocal && !smallMissing && /\.(jpg|jpeg)$/i.test(src);
  const resolvedRemote = syncHit ?? remoteLocal;
  const url = src
    ? isLocal
      ? coverSrc(useSmall ? src.replace(/\.(jpg|jpeg)$/i, "_s.jpg") : src)
      : resolvedRemote
        ? coverSrc(resolvedRemote)
        : ""
    : "";
  if (url && !err) {
    return (
      <img
        src={url}
        alt=""
        draggable={false}
        // lazy：不在可视区附近的封面不发起加载（长列表滚动时按需解码，
        // 渲染进程的图片缓存不再随曲库规模线性增长）
        loading="lazy"
        decoding="async"
        // 不带 Referer：应用来源（tauri.localhost）会被 B 站等图床的
        // 防盗链拒绝（403），无 Referer 反而放行
        referrerPolicy="no-referrer"
        onError={() => {
          // 小图不存在（老库迁移完成前）：回退原图重试一次
          if (useSmall) setSmallMissing(true);
          else setErr(true);
        }}
        className={`object-cover object-center bg-[var(--shade)] ${className}`}
      />
    );
  }
  return (
    <div
      ref={hostRef}
      className={`flex items-center justify-center text-[var(--ink)]/40 ${className}`}
      style={{ background: gradientFor(seed) }}
    >
      <Music2 size={iconSize} strokeWidth={1.6} />
    </div>
  );
}

export default memo(CoverImg);
