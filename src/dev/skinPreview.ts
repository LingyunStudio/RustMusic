import { installMockTauri, previewSettings } from "./mockTauri";

/** 复用正式页面，预览配色只保存在当前标签页，避免修改普通预览的偏好。 */
export async function previewSkin(openPicker: boolean) {
  const scene = new URLSearchParams(location.search).get("skin");
  const palette = scene === "menu" ? "menu" : "2";
  installMockTauri({ get_settings: () => ({ ...previewSettings, language: "zh" }) });
  Object.defineProperty(window, "localStorage", { value: sessionStorage });
  const { useStore } = await import("../store");

  if (sessionStorage.getItem("rustmusic.skin.preview") !== palette) {
    const { saveSkin, saveSkinOpacity, saveSkinTextTone } = await import("../skins");
    const { saveSkinColors } = await import("../skins/colors");
    const { saveAccent, saveCustomAccentHex, saveTheme, saveUiTheme } = await import("../theme");
    saveUiTheme("standard");
    saveTheme("light");
    saveSkin("neon");
    saveSkinOpacity(100);
    saveSkinTextTone("light");
    saveSkinColors(scene === "menu" ? {
      surface: "#101d47", opacity: 83, content: "#60ff90",
      playerSurface: "#291441", playerOpacity: 92, playerText: "#fff0f8",
      brand: "#ffb9ed", menu: "#ff68e0",
    } : {
      surface: "#211935", opacity: 82, content: "#f4f3ff",
      playerSurface: "#fff1de", playerOpacity: 94, playerText: "#352441",
      brand: "#ffd7ab", menu: "#dbd8ff",
    });
    saveCustomAccentHex("#ffab53");
    saveAccent("custom:#ffab53");
    // 将模拟播放中的第一首歌置于列表顶部，便于和底部控制条对照。
    useStore.getState().setListSort("library", "added", 1);
    sessionStorage.setItem("rustmusic.skin.preview", palette);
  }

  if (scene === "menu") {
    useStore.setState({ view: "netease" });
    useStore.getState().setLastKw("netease", "霓虹");
    await useStore.getState().searchOnlineTyped("netease", "霓虹", "lyric");
    // 仅在指定的演示入口打开首行菜单。用户关闭后不再自动弹出。
    const open = new URLSearchParams(location.search).get("open");
    if (open === "actions" || open === "playlist") {
      const observer = new MutationObserver(() => {
        const more = document.querySelector<HTMLButtonElement>('main button[title="更多选项"]');
        if (!more) return;
        observer.disconnect();
        more.click();
        if (open === "playlist") {
          requestAnimationFrame(() => {
            const buttons = document.querySelectorAll<HTMLButtonElement>("[data-list-menu] button");
            Array.from(buttons).find(b => b.textContent?.includes("添加到播放列表"))?.click();
          });
        }
      });
      observer.observe(document.getElementById("root")!, { childList: true, subtree: true });
    }
  }
  if (scene === "library" || scene === "menu") {
    await import("../main");
    return;
  }

  useStore.setState({ view: "settings" });
  // 设置页按需加载，等真实页脚挂载后仅定位一次，保留后续手动滚动行为。
  const observer = new MutationObserver(() => {
    const scroller = document.querySelector("main footer")?.closest<HTMLElement>(".overflow-y-auto");
    if (!scroller) return;
    observer.disconnect();
    scroller.scrollTop = scroller.scrollHeight;
    if (openPicker) document.querySelector<HTMLButtonElement>('aside button[title="皮肤"]')?.click();
  });
  observer.observe(document.getElementById("root")!, { childList: true, subtree: true });
  await import("../main");
}
