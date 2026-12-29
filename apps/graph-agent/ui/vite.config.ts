import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { themePresetsPlugin } from "@astra-conductor/shared-ui/vite";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };
const backend = process.env.GRAPH_AGENT_DEV_SERVER ?? "http://127.0.0.1:4878";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [vue(), themePresetsPlugin()],
  css: {
    preprocessorOptions: {
      scss: {
        api: "modern",
      },
    },
  },
  define: { "import.meta.env.VITE_APP_VERSION": JSON.stringify(version) },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // 小号 KaTeX 字体也要以同源文件加载，资源策略不允许 data: 字体。
    assetsInlineLimit: file => (file.endsWith(".woff2") ? false : undefined),
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", request => {
            if (request.hasHeader("origin"))
              request.setHeader("origin", new URL(backend).origin);
          });
        },
      },
    },
  },
});
