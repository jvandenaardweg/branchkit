import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "branchkit-www",
    compatibilityDate: "2026-01-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/worker.ts",
    // The pages: they answer in HTML or markdown. Don't exclude their .md files with "!": then the dev server can't make those,
    // and a wrong address gets an empty answer.
    assets: { runWorkerFirst: ["/", "/about", "/blog*", "/docs*"] },
    env: { ASSETS: bindings.assets() },
    // The first deploy puts the site live here: Cloudflare adds the DNS record and certificate.
    domains: ["branchkit.dev"],
    // Issues groups the Worker's errors, so that an alert can report them. A deploy turns it off when it isn't set here.
    observability: { enabled: true, issues: { enabled: true } },
  },
});
