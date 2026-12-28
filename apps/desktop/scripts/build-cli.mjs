#!/usr/bin/env node
/**
 * Bundle the standalone CLI (src/cli/index.ts) into a single CJS file at
 * resources/cli/branchkit.cjs, shipped into the app bundle via
 * electron-builder extraResources and executed through the PATH shim the app
 * installs (`exec node <Resources>/cli/branchkit.cjs`).
 *
 * `pg` is bundled in (the CLI runs outside the app's node_modules); `pg-native`
 * stays external — pg requires it inside a try/catch, so absence is fine.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import pkg from "../package.json" with { type: "json" };

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outfile = join(root, "resources", "cli", "branchkit.cjs");

mkdirSync(dirname(outfile), { recursive: true });

await build({
  entryPoints: [join(root, "src", "cli", "index.ts")],
  outfile,
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  // electron stays external so an accidental `import "electron"` in a shared
  // src/main module fails the smoke run below instead of silently bundling
  // electron's export (a path string outside Electron).
  external: ["electron", "pg-native"],
  define: { __BRANCHKIT_VERSION__: JSON.stringify(pkg.version) },
  // Minified: node re-parses this bundle on every hook invocation, so size is
  // startup time. keepNames preserves error/class names in CLI output.
  minify: true,
  keepNames: true,
  sourcemap: false,
  logLevel: "info",
});

// Smoke: `help` exercises the router; `hook claude` additionally forces the
// lazily-required command graph (commands -> context -> pg, integration
// templates) — a stray electron import (or any other packaging break) fails
// the build, not a user's hook. No DB access; stdout is ignored.
execFileSync(process.execPath, [outfile, "help"], { stdio: "ignore" });
execFileSync(process.execPath, [outfile, "hook", "claude"], { stdio: "ignore" });
console.log("smoke ok: bundle loads and runs under plain node");
