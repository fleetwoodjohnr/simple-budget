/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import type { Plugin } from "vite";

// Patches that let libraries run in this app's locked-down window. Tauri's freezePrototype is on, so assigning a
// name Object.prototype already has (`constructor`, `toString`, `valueOf`) to an object that only inherits it throws
// (the "override mistake"): those patches define the property instead, or skip it. The CSP allows no eval: that
// patch replaces a generated function with a plain one. The build fails if a library changes the patched code, so
// no patch can go stale.
const own = (obj: string, name: string, fn: string) => `Object.defineProperty(${obj}, '${name}', { value: ${fn}, writable: true, enumerable: true, configurable: true });`;
const FROZEN_PATCHES: { file: string; from: string; to: string }[] = [
  // ECharts' scheduler mocks its model's methods, `constructor` among them: skip that one name.
  { file: "echarts/lib/core/Scheduler.js", from: "target[name_1] = noop;", to: "if (name_1 !== 'constructor') target[name_1] = noop;" },
  // Arrow's big numbers (dashboard engine results): methods on BigNum, then copied onto its three kinds.
  ...[
    ["valueOf", "function (scale) { return bigNumToNumber(this, scale); }"],
    ["toString", "function () { return bigNumToString(this); }"],
  ].map(([name, fn]) => ({ file: "apache-arrow/util/bn.mjs", from: `BigNum.prototype.${name} = ${fn};`, to: own("BigNum.prototype", name, fn) })),
  ...["SignedBigNum", "UnsignedBigNum", "DecimalBigNum"].map((k) => ({
    file: "apache-arrow/util/bn.mjs",
    from: `Object.assign(${k}.prototype, BigNum.prototype,`,
    to: `Object.defineProperties(${k}.prototype, Object.getOwnPropertyDescriptors(BigNum.prototype)); Object.assign(${k}.prototype,`,
  })),
  // Arrow's builders compile their null test with new Function: the same test, as a closure (includes() differs
  // from the generated switch's === only for NaN, which that function also treats as null).
  { file: "apache-arrow/builder/valid.mjs", from: "return new Function(`x`, `${fnBody}\\nreturn true;`);", to: "return (x) => !nullValues.includes(x);" },
];
const frozenPrototype = {
  name: "frozen-prototype",
  enforce: "pre",
  transform(code, id) {
    const path = id.replace(/\\/g, "/");
    const patches = FROZEN_PATCHES.filter((p) => path.endsWith(p.file));
    for (const p of patches) {
      if (!code.includes(p.from)) throw new Error(`${p.file} changed: review its frozen-prototype patch in vite.config.ts`);
      code = code.replace(p.from, p.to);
    }
    return patches.length ? code : undefined;
  },
} satisfies Plugin;

// Tauri expects a fixed dev port and handles its own screen output.
export default defineConfig({
  plugins: [frozenPrototype, react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1440,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"] },
  },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 1500 },
  // `vite dev` pre-bundles dependencies without the plugins above; patch there too.
  optimizeDeps: { rolldownOptions: { plugins: [frozenPrototype] } },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
