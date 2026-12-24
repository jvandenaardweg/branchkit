import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Lets a phone on the same network open the dev server (`vite dev --host`) at the computer's .local name.
  server: { allowedHosts: [".local"] },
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
        // The first is a file in public/, linked in the footer. The second is only for the dev server.
        filter: ({ path }) => path !== "/index.md" && path !== "/library",
      },
    }),
    react(),
    {
      name: "reload-pages",
      // Visitors don't get React, so in the browser nothing notices that a page or its styles changed.
      hotUpdate({ modules, server }) {
        if (this.environment.name === "ssr" && modules.length > 0) {
          server.environments.client.hot.send({ type: "full-reload" });
        }
      },
    },
  ],
});
