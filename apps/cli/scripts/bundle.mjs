#!/usr/bin/env node
/**
 * Bundle the standalone CLI into ONE file, dist/branchkit.cjs, plus its sha256 — the
 * two release assets install.sh downloads. The bundle needs only `node` on PATH: pg is
 * bundled in, and the agent skill (skill/SKILL.md) is baked in so `branchkit skill
 * install` always writes the skill that matches the binary.
 *
 * CJS like the desktop CLI bundle: pg is CommonJS, and `pg-native` stays external
 * (pg requires it inside a try/catch, so absence is fine).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import pkg from "../package.json" with { type: "json" };

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outfile = join(root, "dist", "branchkit.cjs");
mkdirSync(dirname(outfile), { recursive: true });

await build({
  entryPoints: [join(root, "src", "index.ts")],
  outfile,
  bundle: true,
  platform: "node",
  // The lowest Node the bundle has been run on end to end; keep in step with MIN_NODE_MAJOR in install.sh.
  target: "node22",
  format: "cjs",
  external: ["pg-native"],
  banner: { js: "#!/usr/bin/env node" },
  define: {
    __BRANCHKIT_SKILL__: JSON.stringify(readFileSync(join(root, "skill", "SKILL.md"), "utf8")),
    __BRANCHKIT_VERSION__: JSON.stringify(pkg.version),
  },
  // keepNames preserves error/class names in CLI output.
  minify: true,
  keepNames: true,
  sourcemap: false,
  logLevel: "info",
  // skill.ts reads SKILL.md via import.meta only when __BRANCHKIT_SKILL__ is undefined — never here.
  logOverride: { "empty-import-meta": "silent" },
});
chmodSync(outfile, 0o755);
const sha256 = createHash("sha256").update(readFileSync(outfile)).digest("hex");
writeFileSync(`${outfile}.sha256`, `${sha256}  branchkit.cjs\n`);

// Smoke, from a copy in an empty directory so nothing resolves from this workspace's
// node_modules: the version and the embedded skill, then a command that forces the
// lazily-imported command graph (commands -> context -> pg) and must end in a guard
// refusal (exit 2), not a module-load error. No database is contacted.
const scratch = mkdtempSync(join(tmpdir(), "branchkit-smoke-"));
try {
  const copy = join(scratch, "branchkit.cjs");
  copyFileSync(outfile, copy);
  const run = (...args) => execFileSync(process.execPath, [copy, ...args], { encoding: "utf8" });
  if (run("--version").trim() !== pkg.version) {
    throw new Error("smoke: --version did not print the package version");
  }
  if (!run("skill").startsWith("---\nname: branchkit\n")) {
    throw new Error("smoke: the skill is not embedded");
  }
  const refused = spawnSync(process.execPath, [copy, "ls", "--worktree", root, "--url", "postgres://db.invalid:5432/app"], {
    encoding: "utf8",
  });
  if (refused.status !== 2 || !refused.stderr.includes("remote host")) {
    throw new Error(`smoke: expected a guard refusal (exit 2), got ${refused.status}: ${refused.stderr}`);
  }
} finally {
  rmSync(scratch, { force: true, recursive: true });
}
console.log(`smoke ok: ${outfile} (sha256 ${sha256})`);
