import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "branchkit-www",
    compatibilityDate: "2026-01-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "@tanstack/react-start/server-entry",
    // The first deploy puts the site live here: Cloudflare adds the DNS record and certificate.
    domains: ["branchkit.dev"],
    observability: { enabled: true },
  },
});
