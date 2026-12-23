import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    // `viteEnvironment: { name: "ssr" }` hands TanStack Start's SSR/server-entry code to
    // the Cloudflare Workers runtime (workerd) instead of Node.
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    // Statically prerender the marketing site: every route is crawled from `/` and emitted
    // as HTML at build time, then served from Workers static assets. The Worker (server
    // entry) stays as the fallback for anything not prerendered.
    tanstackStart({
      prerender: {
        enabled: true,
        crawlLinks: true,
        // A file in public/, linked in the footer.
        filter: ({ path }) => path !== "/index.md",
      },
    }),
    react(),
  ],
});
