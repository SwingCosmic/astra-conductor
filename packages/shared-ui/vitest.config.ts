import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";
import { themePresetsPlugin } from "./src/theme/vite-plugin";

export default defineConfig({
  plugins: [vue(), themePresetsPlugin()],
  css: {
    preprocessorOptions: {
      scss: {
        api: "modern",
      },
    },
  },
  test: { environment: "happy-dom", include: ["test/**/*.test.ts"] },
});
