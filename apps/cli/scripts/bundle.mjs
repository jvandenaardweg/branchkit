#!/usr/bin/env node
/**
 * Bundle the standalone CLI into ONE file and lay dist/ out like GitHub's release
 * downloads, so an install or update can be tried from it:
 *
 *   latest/download/install.sh           the installer
 *   latest/download/latest.json          version + sha256 of the current release, and its notes
 *   download/v<version>/branchkit.cjs    the CLI
 *
 * latest.json names the version whose file its checksum belongs to, so an install never
 * pairs one version's checksum with another version's file.
 *
 * The bundle needs only `node` on PATH: pg is bundled in, and the agent skill
 * (skill/SKILL.md) is baked in so `branchkit skill install` always writes the skill that
 * matches the binary.
 *
 * BRANCHKIT_NOTES_FILE: Markdown release notes for latest.json. Optional.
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
const dist = join(root, "dist");
const latest = join(dist, "latest", "download");
const outfile = join(dist, "download", `v${pkg.version}`, "branchkit.cjs");
rmSync(dist, { force: true, recursive: true });

// Installed copies look here for updates: keep the address working if the repository moves.
const RELEASES_URL = "https://github.com/jvandenaardweg/branchkit/releases";
const installer = readFileSync(join(root, "install.sh"), "utf8");
if (!installer.includes(`:-${RELEASES_URL}}`)) {
  throw new Error(`install.sh does not download from ${RELEASES_URL}`);
}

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
    __BRANCHKIT_RELEASES_URL__: JSON.stringify(RELEASES_URL),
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
const notes = process.env.BRANCHKIT_NOTES_FILE ? readFileSync(process.env.BRANCHKIT_NOTES_FILE, "utf8").trim() : "";
// One field per line, version and sha256 first: install.sh reads them with sed.
mkdirSync(latest, { recursive: true });
writeFileSync(join(latest, "latest.json"), `${JSON.stringify({ version: pkg.version, sha256, notes }, null, 2)}\n`);
copyFileSync(join(root, "install.sh"), join(latest, "install.sh"));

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
