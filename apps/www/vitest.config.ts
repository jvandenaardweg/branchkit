import mdx from "@mdx-js/rollup";
import rehypeShiki from "@shikijs/rehype";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

import { highlight } from "./src/blog/highlight.ts";

export default defineConfig({
  // The articles are made into React as in vite.config.ts.
  plugins: [{ enforce: "pre", ...mdx({ rehypePlugins: [[rehypeShiki, highlight]] }) }, react()],
  test: {
    projects: [
      { extends: true, test: { name: "server", environment: "node", include: ["src/**/*.test.ts"] } },
      {
        extends: true,
        test: {
          name: "browser",
          include: ["src/**/*.browser.test.tsx"],
          // Chrome draws nothing in a page behind another one, so what waits to come into view would wait there.
          fileParallelism: false,
          browser: {
            enabled: true,
            headless: true,
            // The Chrome that is on the computer already. GitHub's runners have it too.
            provider: playwright({
              contextOptions: { permissions: ["clipboard-read", "clipboard-write"] },
              launchOptions: { channel: "chrome" },
            }),
            instances: [{ browser: "chromium" }],
            screenshotFailures: false,
            viewport: { width: 1280, height: 800 },
          },
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/routeTree.gen.ts"],
      reporter: process.env.CI ? ["text"] : ["text", "html"],
      thresholds: { 100: true },
    },
  },
});
