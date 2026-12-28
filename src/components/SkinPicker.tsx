import { useEffect, useRef, useState } from "react";
import { Check, ImagePlus, RefreshCw, X } from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import Modal from "./Modal";
import PaletteEditor from "./PaletteEditor";
import { useI18n } from "../i18n";
import { scheduleMemoryTrim, useStore } from "../store";
import { api } from "../api";
import {
  activeCustomImage,
  applySkin,
  CUSTOM_SKIN,
  DEFAULT_SKIN,
  DEFAULT_SKIN_OPACITY,
  loadCustomImages,
  loadCustomSkinSettings,
  loadSkinOpacity,
  loadSkinTextTone,
  pruneSkinUriCache,
  saveCustomImages,
  saveCustomSkinSettings,
  saveSkinOpacity,
  saveSkinTextTone,
  setActiveCustomImage,
  skinDesc,
  skinName,
  SKINS,
  skinSupportsFx,
  skinThumbUri,
  type CustomFill,
  type CustomSkinSettings,
  type SkinTextTone,
} from "../skins";

/** 皮肤选择弹窗：背景场景缩略卡片网格，即时切换、选中高亮 */
export default function SkinPicker({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const skin = useStore((s) => s.skin);
  const setSkin = useStore((s) => s.setSkin);
  const fxAudio = useStore((s) => s.fxAudio);
  const setFxAudio = useStore((s) => s.setFxAudio);
  const uiTheme = useStore((s) => s.uiTheme);
  const theme = useStore((s) => s.theme);
  const isLiquid = uiTheme === "liquid";
  const isSkeuo = uiTheme === "skeuo";
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [custom, setCustom] = useState<CustomSkinSettings>(loadCustomSkinSettings);
  const [builtinOpacity, setBuiltinOpacity] = useState<number>(loadSkinOpacity);
  const [builtinText, setBuiltinText] = useState<SkinTextTone>(loadSkinTextTone);
  const [customImgs, setCustomImgs] = useState<string[]>(loadCustomImages);
  const [activeImg, setActiveImg] = useState<string>(activeCustomImage);
  const wasOpenRef = useRef(false);

  // 关闭皮肤选择器后立刻清理未选中的 13 套预览 SVG 缓存并回收 WebView2 工作集
  useEffect(() => {
    if (wasOpenRef.current && !open) {
      pruneSkinUriCache(skin);
      scheduleMemoryTrim(500);
    }
    wasOpenRef.current = open;
  }, [open, skin]);

  const update = (next: CustomSkinSettings) => {
    setCustom(next);
    saveCustomSkinSettings(next);
    // 自定义皮肤启用中：设置变化即时生效
    if (skin === CUSTOM_SKIN) applySkin(CUSTOM_SKIN);
  };

  const pickImage = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const sel = await open({
        multiple: true,
        title: tr("添加皮肤图片", "Add Skin Image"),
        filters: [
          {
            name: tr("图片", "Images"),
            extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"],
          },
        ],
      });
      const paths = typeof sel === "string" ? [sel] : (sel ?? []);
      if (!paths.length) return;
      // 大图先换屏幕级压缩副本（失败/动图/小图原样返回），
      // 避免原始分辨率壁纸整图解码后常驻渲染进程图片缓存
      const prepared = await Promise.all(
        paths.map((p) =>
          api
            .prepareSkinImage(p)
            .catch(() => p)
        )
      );
      const list = [...customImgs, ...prepared.filter((p) => !customImgs.includes(p))];
      setCustomImgs(list);
      saveCustomImages(list);
      // asset 协议作用域默认不含用户任意目录：选图后逐个放行（原图需放行，压缩副本在应用数据目录内已默认可见）
      for (const p of paths) {
        await api.assetScopeAllow(p).catch(() => {});
      }
      setActiveCustomImage(prepared[prepared.length - 1]);
      setActiveImg(prepared[prepared.length - 1]);
      setSkin(CUSTOM_SKIN);
      useStore.getState().toast(
        tr(`已添加 ${paths.length} 张皮肤图片`, `Added ${paths.length} skin image(s)`),
        "success"
      );
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    }
  };

  const removeImage = (path: string) => {
    const list = customImgs.filter((p) => p !== path);
    setCustomImgs(list);
    saveCustomImages(list);
    api.removeSkinImage(path).catch(() => {});
    if (activeImg === path) {
      // 删除的是当前启用的图片：切回默认皮肤
      setActiveCustomImage("");
      setActiveImg("");
      setSkin(DEFAULT_SKIN);
    }
  };

  const defaultCardBg =
    uiTheme === "liquid"
      ? theme === "light"
        ? "radial-gradient(circle at 22% 24%, rgba(37,99,235,0.44) 0%, transparent 56%), radial-gradient(circle at 82% 76%, rgba(236,72,153,0.42) 0%, transparent 56%), radial-gradient(circle at 58% 30%, rgba(6,182,212,0.34) 0%, transparent 52%), linear-gradient(145deg, #d7e4f4 0%, #c3d6ec 100%)"
        : "radial-gradient(circle at 22% 24%, rgba(59,130,246,0.58) 0%, transparent 56%), radial-gradient(circle at 82% 76%, rgba(236,72,153,0.50) 0%, transparent 56%), radial-gradient(circle at 56% 32%, rgba(6,182,212,0.38) 0%, transparent 52%), linear-gradient(145deg, #0d1326 0%, #050811 100%)"
      : uiTheme === "skeuo"
        ? theme === "light"
          ? "radial-gradient(ellipse 110% 70% at 50% -10%, #ffffff 0%, transparent 62%), linear-gradient(180deg, #f0eee8 0%, #e4e0d7 58%, #d6d1c6 100%)"
          : "radial-gradient(ellipse 110% 70% at 50% -10%, rgba(217,130,43,0.24) 0%, transparent 62%), linear-gradient(180deg, #252421 0%, #171615 58%, #10100f 100%)"
        : uiTheme === "sheep"
          ? theme === "light"
            ? "radial-gradient(circle at 82% 24%, rgba(226,166,76,0.44) 0%, transparent 56%), radial-gradient(circle at 18% 72%, rgba(164,36,34,0.68) 0%, transparent 52%), linear-gradient(145deg, #fbf4e7 0%, #eedbc0 100%)"
            : "radial-gradient(circle at 78% 22%, rgba(86,203,177,0.42) 0%, transparent 54%), radial-gradient(circle at 22% 80%, rgba(230,195,122,0.34) 0%, transparent 52%), linear-gradient(145deg, #132839 0%, #080d14 100%)"
          : theme === "light"
            ? "radial-gradient(ellipse 120% 100% at 50% -20%, #d9e2f2 0%, #ebf0f7 56%, #f4f6fa 100%)"
            : "radial-gradient(ellipse 120% 100% at 50% -20%, #3a2a18 0%, #1c140c 55%, #0f0c09 100%)";

  const controlDeckClass = isLiquid
    ? "mt-3 p-4 rounded-2xl liquid-panel"
    : isSkeuo
      ? "mt-3 p-4 rounded-xl skeuo-well"
      : "mt-3 p-4 rounded-xl bg-[var(--shade)] border border-[var(--line)]";

  const card = (key: string, name: string, desc: string, bg: React.CSSProperties) => {
    const selected = skin === key;
    return (
      <button
        key={key}
        onClick={() => setSkin(key)}
        // pt-[56.25%] 撑出 16:9（aspect-ratio 在 WebKitGTK 的 button 上不可靠，
        // 高度会塌陷成 0 导致卡片内容相互叠压）；百分比 padding 全引擎行为一致
        className={`relative w-full pt-[56.25%] ${
          isLiquid ? "rounded-2xl" : "rounded-xl"
        } overflow-hidden text-left transition-all duration-200 hover:scale-[1.025] ${
          selected
            ? "ring-2 ring-[var(--accent)] shadow-[0_6px_20px_-4px_var(--accent-soft)]"
            : "ring-1 ring-[var(--line)] hover:shadow-lg"
        }`}
        style={bg}
        title={desc}
      >
        {/* 底部文字保护渐变：覆盖下半区，确保亮色/粉彩皮肤（樱雨、水墨、初雪等）白字同样锐利清晰 */}
        <div className="absolute inset-x-0 bottom-0 h-[58%] bg-gradient-to-t from-black/82 via-black/44 to-transparent pointer-events-none" />
        <div className="absolute inset-x-2.5 bottom-1.5 min-w-0">
          <div className="text-[12.5px] text-white font-semibold leading-tight drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]">
            {name}
          </div>
          <div className="text-[10px] text-white/85 truncate drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]">
            {desc}
          </div>
        </div>
        {selected && (
          <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[var(--accent)] text-[var(--accent-on)] flex items-center justify-center shadow">
            <Check size={12} strokeWidth={3} />
          </span>
        )}
      </button>
    );
  };

  if (!open) return null;
  return (
    <Modal open={open} onClose={onClose} title={tr("皮肤", "Skins")} width={720} fixedPalette>
      <div className="skin-picker-body">
        <div className="skin-tabs">
          <button type="button" aria-pressed={!paletteOpen} onClick={() => setPaletteOpen(false)}>
            {tr("壁纸", "Wallpaper")}
          </button>
          <button type="button" aria-pressed={paletteOpen} onClick={() => setPaletteOpen(true)}>
            {tr("配色", "Colors")}
          </button>
        </div>
        {paletteOpen ? <PaletteEditor /> : <>
      <div className="grid grid-cols-3 gap-3 max-h-[54vh] overflow-y-auto p-0.5 pr-1">
        {card(
          DEFAULT_SKIN,
          tr("默认", "Default"),
          tr("主题氛围 · 无背景图", "Theme Ambience · No Background Image"),
          {
            background: defaultCardBg,
          }
        )}
        {SKINS.map((s) =>
          card(s.key, skinName(s), skinDesc(s), {
            backgroundImage: skinThumbUri(s.key) ?? undefined,
            backgroundSize: "cover",
            backgroundPosition: "center",
          })
        )}
        {/* 自定义图片图库（多张，hover 出删除） */}
        {customImgs.map((img) => {
          const active = skin === CUSTOM_SKIN && activeImg === img;
          return (
            <div
              key={img}
              onClick={() => {
                setActiveCustomImage(img);
                setActiveImg(img);
                setSkin(CUSTOM_SKIN);
              }}
              className={`group relative w-full pt-[56.25%] ${
                isLiquid ? "rounded-2xl" : "rounded-xl"
              } overflow-hidden cursor-pointer transition-all duration-200 hover:scale-[1.025] hover:shadow-lg ${
                active
                  ? "ring-2 ring-[var(--accent)] shadow-[0_6px_20px_-4px_var(--accent-soft)]"
                  : "ring-1 ring-[var(--line)] opacity-85 hover:opacity-100"
              }`}
              style={{
                backgroundImage: `url(${JSON.stringify(convertFileSrc(img))})`,
                backgroundSize: "var(--skin-fill, cover)",
                backgroundPosition: "center",
              }}
              title={tr("使用这张图片", "Use this image")}
            >
              {active && (
                <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[var(--accent)] text-[var(--accent-on)] flex items-center justify-center shadow">
                  <Check size={12} strokeWidth={3} />
                </span>
              )}
              <span
                className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-black/55 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-500/80"
                onClick={(e) => {
                  e.stopPropagation();
                  removeImage(img);
                }}
                title={tr("删除", "Delete")}
              >
                <X size={11} strokeWidth={3} />
              </span>
              <div className="absolute inset-x-0 bottom-0 h-[54%] bg-gradient-to-t from-black/82 via-black/40 to-transparent pointer-events-none" />
              <div className="absolute inset-x-2.5 bottom-1.5 min-w-0">
                <div className="text-[12.5px] text-white font-semibold leading-tight drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]">
                  {tr("自定义图片", "Custom Image")}
                </div>
              </div>
            </div>
          );
        })}
        {/* 添加图片 */}
        <button
          onClick={pickImage}
          className={`relative w-full pt-[56.25%] ${
            isLiquid ? "rounded-2xl" : "rounded-xl"
          } overflow-hidden border border-dashed border-[var(--line)] transition-all duration-200 hover:scale-[1.025] hover:border-[var(--accent)]`}
          style={{ background: "var(--shade)" }}
          title={tr("添加图片", "Add Image")}
        >
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-[var(--ink-2)]">
            <ImagePlus size={20} />
            <span className="text-[11.5px] font-medium">{tr("添加图片", "Add Image")}</span>
          </div>
        </button>
      </div>
      {/* 自带皮肤调节区：透明度（默认 70%，柔和↔通透）+ 表面与文字色系（跟随主题/浅字/深字） */}
      {skin !== DEFAULT_SKIN && skin !== CUSTOM_SKIN && (
        <div className={`${controlDeckClass} flex flex-col gap-3`}>
          <div className="flex items-center gap-3">
            <span className="text-[12.5px] text-[var(--ink-2)] min-w-[72px] shrink-0">
              {tr("透明度", "Transparency")}
            </span>
            <span className="text-[11px] text-[var(--ink-3)] shrink-0">
              {tr("柔和", "Soft")}
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={builtinOpacity}
              onChange={(e) => {
                const v = Number(e.target.value);
                setBuiltinOpacity(v);
                saveSkinOpacity(v);
              }}
              className="flex-1 accent-[var(--accent)]"
            />
            <span className="text-[11px] text-[var(--ink-3)] shrink-0">
              {tr("通透", "Clear")}
            </span>
            <span className="text-[12px] text-[var(--ink-2)] tabular-nums w-9 text-right shrink-0">
              {builtinOpacity}%
            </span>
            {builtinOpacity !== DEFAULT_SKIN_OPACITY && (
              <button
                type="button"
                onClick={() => {
                  setBuiltinOpacity(DEFAULT_SKIN_OPACITY);
                  saveSkinOpacity(DEFAULT_SKIN_OPACITY);
                }}
                className="btn-secondary !py-1 !px-2.5 !text-[11px] shrink-0 whitespace-nowrap"
                title={tr(`恢复默认 (${DEFAULT_SKIN_OPACITY}%)`, `Reset to default (${DEFAULT_SKIN_OPACITY}%)`)}
              >
                {tr("重置", "Reset")}
              </button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[12.5px] text-[var(--ink-2)] min-w-[72px] shrink-0">
              {tr("文字色系", "Text Tone")}
            </span>
            <div className={isSkeuo ? "skeuo-segmented" : "flex gap-1"}>
              {(
                [
                  ["auto", tr("跟随主题", "Default")],
                  ["light", tr("浅色文字", "Light Text")],
                  ["dark", tr("深色文字", "Dark Text")],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setBuiltinText(k);
                    saveSkinTextTone(k);
                  }}
                  className={
                    isSkeuo
                      ? `skeuo-segmented-btn ${builtinText === k ? "active" : ""}`
                      : `px-3 py-1 rounded-full text-[12px] transition-colors ${
                          builtinText === k
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-[var(--ink-3)] ml-auto truncate">
              {tr("仅调整文字颜色，不改变深/浅色主题", "Adjusts text tone only; keeps dark/light theme")}
            </span>
          </div>
        </div>
      )}
      {/* 自定义皮肤设置区 */}
      {skin === CUSTOM_SKIN && activeImg && (
        <div className={`${controlDeckClass} flex flex-col gap-3.5`}>
          <div className="flex items-center gap-3">
            <span className="text-[12.5px] text-[var(--ink-2)] min-w-[82px] shrink-0">
              {tr("填充方式", "Fill Mode")}
            </span>
            <div className={isSkeuo ? "skeuo-segmented" : "flex gap-1"}>
              {(
                [
                  ["cover", tr("封面", "Cover")],
                  ["contain", tr("包含", "Contain")],
                  ["stretch", tr("拉伸", "Stretch")],
                  ["tile", tr("平铺", "Tile")],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => update({ ...custom, fill: k as CustomFill })}
                  className={
                    isSkeuo
                      ? `skeuo-segmented-btn ${custom.fill === k ? "active" : ""}`
                      : `px-3 py-1 rounded-full text-[12px] transition-colors ${
                          custom.fill === k
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              className="ml-auto btn-ghost w-8 h-8 text-[var(--ink-2)]"
              onClick={pickImage}
              title={tr("更换图片", "Change Image")}
            >
              <RefreshCw size={14} />
            </button>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[12.5px] text-[var(--ink-2)] min-w-[82px] shrink-0">
              {tr("透明度", "Transparency")}
            </span>
            <span className="text-[11px] text-[var(--ink-3)] shrink-0">
              {tr("柔和", "Soft")}
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={custom.scrim}
              onChange={(e) => update({ ...custom, scrim: Number(e.target.value) })}
              className="flex-1 accent-[var(--accent)]"
            />
            <span className="text-[11px] text-[var(--ink-3)] shrink-0">
              {tr("通透", "Clear")}
            </span>
            <span className="text-[12px] text-[var(--ink-2)] tabular-nums w-10 text-right shrink-0">
              {custom.scrim}%
            </span>
            {custom.scrim !== DEFAULT_SKIN_OPACITY && (
              <button
                type="button"
                onClick={() => update({ ...custom, scrim: DEFAULT_SKIN_OPACITY })}
                className="btn-secondary !py-1 !px-2.5 !text-[11px] shrink-0 whitespace-nowrap"
                title={tr(`恢复默认 (${DEFAULT_SKIN_OPACITY}%)`, `Reset to default (${DEFAULT_SKIN_OPACITY}%)`)}
              >
                {tr("重置", "Reset")}
              </button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[12.5px] text-[var(--ink-2)] min-w-[82px] shrink-0">
              {tr("文字色系", "Text Tone")}
            </span>
            <div className={isSkeuo ? "skeuo-segmented" : "flex gap-1"}>
              {(
                [
                  ["auto", tr("跟随主题", "Default")],
                  ["light", tr("浅色文字", "Light Text")],
                  ["dark", tr("深色文字", "Dark Text")],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => update({ ...custom, text: k })}
                  className={
                    isSkeuo
                      ? `skeuo-segmented-btn ${custom.text === k ? "active" : ""}`
                      : `px-3 py-1 rounded-full text-[12px] transition-colors ${
                          custom.text === k
                            ? "bg-[var(--accent-weak)] text-[var(--accent-strong)] font-semibold"
                            : "text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--shade-hover)]"
                        }`
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {/* 音频律动开关：仅支持律动的皮肤（带基座版）显示 */}
      {skinSupportsFx(skin) && (
        <div className={`${controlDeckClass} flex items-center gap-3`}>
          <span className="text-[12.5px] text-[var(--ink-2)] shrink-0">
            {tr("音频律动", "Audio FX")}
          </span>
          <span className="text-[11.5px] text-[var(--ink-3)] flex-1 leading-snug">
            {tr(
              "频谱柱、涟漪与光晕跟随正在播放的歌曲实时起伏（引擎 FFT，两种输出模式均生效）",
              "Spectrum bars, ripples, and glow pulse to the playing track in real time (engine FFT, both output modes)"
            )}
          </span>
          {isSkeuo ? (
            <button
              className={`skeuo-switch ${fxAudio ? "active" : ""}`}
              onClick={() => setFxAudio(!fxAudio)}
              title={fxAudio ? tr("关闭音频律动", "Disable Audio FX") : tr("开启音频律动", "Enable Audio FX")}
            >
              <span className="skeuo-switch-thumb" />
            </button>
          ) : (
            <button
              className={`relative w-10 h-[22px] rounded-full transition-colors shrink-0 ${
                fxAudio ? "bg-[var(--accent)]" : "bg-[var(--shade-strong)]"
              }`}
              onClick={() => setFxAudio(!fxAudio)}
              title={fxAudio ? tr("关闭音频律动", "Disable Audio FX") : tr("开启音频律动", "Enable Audio FX")}
            >
              <span
                className={`absolute top-[3px] w-4 h-4 rounded-full bg-white shadow transition-all ${
                  fxAudio ? "left-[21px]" : "left-[3px]"
                }`}
              />
            </button>
          )}
        </div>
      )}
        </>}
      </div>
    </Modal>
  );
}
