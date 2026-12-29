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
    // Issues groups the Worker's errors, so that an alert can report them. A deploy turns it off when it isn't set here.
    observability: { enabled: true, issues: { enabled: true } },
  },
});
