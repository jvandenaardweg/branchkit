import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "branchkit-www",
    compatibilityDate: "2026-01-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/worker.ts",
    // Only the homepage: it answers in HTML or markdown. Everything else is served without the Worker.
    assets: { runWorkerFirst: ["/"] },
    env: { ASSETS: bindings.assets() },
    // The first deploy puts the site live here: Cloudflare adds the DNS record and certificate.
    domains: ["branchkit.dev"],
    observability: { enabled: true },
  },
});
