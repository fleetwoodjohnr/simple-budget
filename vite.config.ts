/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import type { Plugin } from "vite";

// The app runs with Tauri's freezePrototype on, so assigning `constructor` to a plain object throws
// (the "override mistake"). ECharts' scheduler does exactly that when it mocks its model's methods;
// skip that one name. The build fails if ECharts changes this code, so the patch can't go stale.
const echartsFrozenPrototype = {
  name: "echarts-frozen-prototype",
  enforce: "pre",
  transform(code, id) {
    if (!id.replace(/\\/g, "/").endsWith("echarts/lib/core/Scheduler.js")) return;
    const from = "target[name_1] = noop;";
    if (!code.includes(from)) throw new Error("echarts Scheduler.js changed: review the frozen-prototype patch in vite.config.ts");
    return code.replace(from, "if (name_1 !== 'constructor') target[name_1] = noop;");
  },
} satisfies Plugin;

// Tauri expects a fixed dev port and handles its own screen output.
export default defineConfig({
  plugins: [echartsFrozenPrototype, react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1440,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"] },
  },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 1500 },
  // `vite dev` pre-bundles dependencies without the plugins above; patch there too.
  optimizeDeps: { rolldownOptions: { plugins: [echartsFrozenPrototype] } },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
