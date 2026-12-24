import { cloudflare } from "@cloudflare/vite-plugin";
import mdx from "@mdx-js/rollup";
import rehypeShiki from "@shikijs/rehype";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { highlight } from "./src/guides/highlight.ts";

export default defineConfig({
  // Lets a phone on the same network open the dev server (`vite dev --host`) at the computer's .local name.
  server: { allowedHosts: [".local"] },
  plugins: [
    // The guides are text with a few components in it. This turns them into React before the other plugins see them.
    { enforce: "pre", ...mdx({ rehypePlugins: [[rehypeShiki, highlight]] }) },
    // `viteEnvironment: { name: "ssr" }` hands TanStack Start's SSR/server-entry code to
    // the Cloudflare Workers runtime (workerd) instead of Node.
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    // Statically prerender the marketing site: every route is crawled from `/` and emitted
    // as HTML at build time, then served from Workers static assets. The Worker (server
    // entry) stays as the fallback for anything not prerendered.
    tanstackStart({
      // The styles are part of the page, so the browser can draw it without waiting for another file.
      server: { build: { inlineCss: true } },
      prerender: {
        enabled: true,
        crawlLinks: true,
        // guides.html and not guides/index.html, so the address is /guides, without a slash at the end.
        autoSubfolderIndex: false,
        // The first is a file in public/, linked in the footer. The second is only for the dev server.
        filter: ({ path }) => path !== "/index.md" && path !== "/library",
      },
    }),
    react(),
  ],
});
