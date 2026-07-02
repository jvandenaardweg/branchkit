import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

// `@pg-worktrees/core` exports raw .ts (its package exports map points at src/*.ts),
// so it must be bundled + transpiled into the main chunk, not externalized (Node
// can't require .ts). `electron-store` (v10+) is ESM-only while the main chunk is
// CJS, so it must be bundled too. Every other dependency (pg, electron-updater)
// stays external and is resolved from node_modules at runtime.
const CORE = "@pg-worktrees/core";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: [CORE, "electron-store"] })],
    build: {
      rollupOptions: {
        input: { index: resolve(import.meta.dirname, "src/main/index.ts") },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: [CORE] })],
    build: {
      rollupOptions: {
        input: { index: resolve(import.meta.dirname, "src/preload/index.ts") },
      },
    },
  },
  renderer: {
    root: resolve(import.meta.dirname, "src/renderer"),
    resolve: {
      alias: {
        "@renderer": resolve(import.meta.dirname, "src/renderer/src"),
        "@shared": resolve(import.meta.dirname, "src/shared"),
      },
    },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        input: { index: resolve(import.meta.dirname, "src/renderer/index.html") },
      },
    },
  },
});
