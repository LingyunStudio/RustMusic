import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function scaleCssFontSizes(css: string): string {
  return css.replace(
    /((?:font-size|--text-(?:xs|sm|base|lg|[2-9]?xl))\s*:\s*)([^;}]+)/gi,
    (full, prefix: string, rawVal: string) => {
      if (rawVal.includes("--ui-font-scale")) return full;
      const nextVal = rawVal.replace(
        /(?<![-\w.])(\d+(?:\.\d+)?|\.\d+)(px|rem)\b/gi,
        "calc($1$2 * var(--ui-font-scale, 1))",
      );
      return nextVal === rawVal ? full : `${prefix}${nextVal}`;
    },
  );
}

/** 将界面 CSS 的 px/rem 字号声明统一乘以 --ui-font-scale，不改变 1rem 布局间距与虚拟列表行高。 */
function uiFontScalePlugin(): Plugin {
  return {
    name: "rustmusic-ui-font-scale",
    enforce: "post",
    transform(code, id) {
      const cleanId = id.split("?")[0].replace(/\\/g, "/");
      if (!cleanId.endsWith(".css") || cleanId.includes("desktop-lyrics")) {
        return null;
      }
      const next = scaleCssFontSizes(code);
      return next === code ? null : { code: next, map: null };
    },
    generateBundle(_, bundle) {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (
          item.type === "asset" &&
          fileName.endsWith(".css") &&
          !fileName.includes("desktop-lyrics") &&
          typeof item.source === "string"
        ) {
          item.source = scaleCssFontSizes(item.source);
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), uiFontScalePlugin()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "es2021",
    minify: "esbuild",
    sourcemap: false,
    outDir: "dist",
    rollupOptions: {
      input: {
        main: "index.html",
        "desktop-lyrics": "desktop-lyrics.html",
        compact: "compact.html",
      },
    },
  },
});
