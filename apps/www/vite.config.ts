import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { docs } from "./docs-md.ts";
import { articles } from "./mdx.ts";

export default defineConfig(({ command, isPreview }) => ({
  // Lets a phone on the same network open the dev server (`vite dev --host`) at the computer's .local name.
  server: { allowedHosts: [".local"] },
  plugins: [
    articles,
    docs(),
    tailwindcss(),
    // `viteEnvironment: { name: "ssr" }` hands TanStack Start's SSR/server-entry code to
    // the Cloudflare Workers runtime (workerd) instead of Node.
    // Only the dev server has a debugger. The build and the preview took its port too, so two builds at once on a computer
    // could want the same one, and then the first page, /sitemap.xml, failed.
    cloudflare({ viteEnvironment: { name: "ssr" }, inspectorPort: command === "build" || isPreview ? false : undefined }),
    // Statically prerender the marketing site: every route is crawled from `/` and emitted
    // as HTML at build time, then served from Workers static assets. The Worker (server
    // entry) stays as the fallback for anything not prerendered.
    tanstackStart({
      // The styles are part of the page, so the browser can draw it without waiting for another file.
      server: { build: { inlineCss: true } },
      // No page links to these.
      pages: [{ path: "/sitemap.xml" }, { path: "/feed.xml" }],
      prerender: {
        enabled: true,
        crawlLinks: true,
        // blog.html and not blog/index.html, so the address is /blog, without a slash at the end.
        autoSubfolderIndex: false,
        // The first is a file in public/, linked in the footer. The second is only for the dev server. A link to a part of the
        // homepage, such as /#start, is no page of its own.
        filter: ({ path }) => path !== "/index.md" && path !== "/library" && !path.includes("#"),
      },
    }),
    react(),
  ],
}));
