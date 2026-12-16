import type { ReactNode } from "react";
import { useStore } from "../store";
import type { UiTheme } from "../theme";
import { SheepHeaderScenic, SheepPanelCorners } from "./sheep/SheepArt";

interface ViewShellProps {
  uiTheme: UiTheme;
  header: ReactNode;
  children: ReactNode;
  headerClass?: string;
  liquidHeaderClass?: string;
  bottomPadding?: string;
  contentCardClass?: string;
  cardHeader?: ReactNode;
  extra?: ReactNode;
  /** 丁未祥羊页眉主景偏置样式（无右侧视图切换钮的页面可贴右更舒展） */
  sheepScenicOffset?: string;
}

/**
 * 页面级视图外壳（解决液态玻璃、丁未祥羊与标准/拟物主题的外层面板差异）：
 * - 液态玻璃（liquid）：右侧内容整卡顶边与侧边栏对齐，header 位于 liquid-panel 内部，外框 pl-3 pr-2 pt-2 pb-[90px]
 * - 丁未祥羊（sheep）：页眉留白天际区呈现定制工笔/漆画祥羊主景与题跋，内容卡采用漆瓷鎏金匣 .sheep-panel 与四隅如意回纹包角
 * - 标准与拟物（standard / skeuo）：header 浮在外部，内容卡片单独包裹在 glass rounded-3xl / skeuo-rack-panel 中
 */
export default function ViewShell({
  uiTheme,
  header,
  children,
  headerClass = "px-8 pt-7 pb-4 shrink-0",
  liquidHeaderClass = "px-5 pt-4 pb-4 shrink-0",
  bottomPadding,
  contentCardClass = "glass rounded-3xl",
  cardHeader,
  extra,
  sheepScenicOffset,
}: ViewShellProps) {
  const theme = useStore((s) => s.theme);
  const playing = useStore((s) => s.playing);
  const isSkeuo = uiTheme === "skeuo";
  const isSheep = uiTheme === "sheep";
  const resolvedBottomPadding = bottomPadding ?? (isSkeuo ? "pb-[96px]" : isSheep ? "pb-[92px]" : "pb-[86px]");

  if (uiTheme === "liquid") {
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        {extra}
        <div className="flex-1 min-h-0 flex flex-col pl-3 pr-2 pt-2 pb-[90px]">
          {cardHeader}
          <div className="relative liquid-panel flex-1 min-h-0 flex flex-col overflow-hidden">
            <header className={liquidHeaderClass}>{header}</header>
            {children}
          </div>
        </div>
      </div>
    );
  }

  const resolvedCardClass =
    isSkeuo && contentCardClass === "glass rounded-3xl"
      ? "skeuo-rack-panel rounded-2xl"
      : isSheep && contentCardClass === "glass rounded-3xl"
        ? "sheep-panel rounded-[22px]"
        : contentCardClass;

  const resolvedHeaderClass = isSheep
    ? `relative z-10 ${headerClass.replace(/\bpt-(5|6|7)\b/, "pt-9")}`
    : headerClass;

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      {isSheep && (
        <SheepHeaderScenic
          theme={theme}
          playing={playing}
          offsetClass={sheepScenicOffset ?? "right-[118px]"}
        />
      )}
      {extra}
      <header className={resolvedHeaderClass}>{header}</header>
      <div className={`relative z-10 flex-1 min-h-0 flex flex-col px-6 ${resolvedBottomPadding}`}>
        {cardHeader}
        <div
          className={`relative ${resolvedCardClass} flex-1 min-h-0 flex flex-col overflow-hidden`}
        >
          {isSheep && <SheepPanelCorners />}
          {children}
        </div>
      </div>
    </div>
  );
}
