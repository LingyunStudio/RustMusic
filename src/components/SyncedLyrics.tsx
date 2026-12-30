import { useStore } from "../store";
import { memo, type MutableRefObject } from "react";
import type { LyricLine } from "../types";

// 暂停、收藏、封面取色和全屏切换不需要重新生成所有歌词行及回调。
export default memo(function SyncedLyrics({
  lines, lineRefs, showTrans, seek, renderFrameRef, skeuo = false,
}: {
  lines: LyricLine[];
  lineRefs: MutableRefObject<(HTMLDivElement | null)[]>;
  showTrans: boolean;
  seek: (ms: number) => void;
  renderFrameRef: MutableRefObject<() => void>;
  skeuo?: boolean;
}) {
  return lines.map((line, i) => {
    const text = line.text || "···";
    return (
      <div
        key={i}
        ref={(el) => { lineRefs.current[i] = el; }}
        onClick={() => {
          if (line.timeMs == null) return;
          seek(Math.max(0, line.timeMs - useStore.getState().lyricOffsetMs));
          renderFrameRef.current();
        }}
        className={`lyric-line lyric-fill break-words px-4 py-[9px] text-center cursor-pointer ${skeuo ? "select-none" : ""}`}
      >
        {skeuo ? <span className="inline-block max-w-full break-words transition-transform duration-300">{text}</span> : text}
        {showTrans && line.trans && (
          <div className={skeuo
            ? "text-[12.5px] leading-snug mt-1 opacity-70 font-normal tracking-normal break-words"
            : "text-[12.5px] leading-snug mt-0.5 opacity-80 break-words"}>
            {line.trans}
          </div>
        )}
        {/* 控制器只给当前行挂载逐字染色文本。 */}
        <div className="lyric-fill-ov" aria-hidden />
      </div>
    );
  });
});
