#!/usr/bin/env node
/**
 * Bundle the CLI into ONE file for Node and lay dist/ out like GitHub's release
 * downloads, so an install or update can be tried from it:
 *
 *   latest/download/install.sh                         the installer, with the version and checksums of its release
 *   latest/download/latest.json                        the same, and the changelog
 *   download/v<version>/branchkit-<system>.tar.gz      the CLI as a program, of every system that one-file.mjs made it for
 *   download/v<version>/branchkit.cjs                  the CLI for Node: for systems without a program, and for
 *                                                      `branchkit update` in 0.2.0 and older, which knows no other file
 *
 * install.sh and latest.json name the version whose files their checksums belong to, so an
 * install or update never pairs one version's checksum with another version's file.
 *
 * The file for Node needs only `node` on PATH: pg is bundled in, and the agent skill
 * (skill/SKILL.md) is baked in so `branchkit skill install` always writes the skill that
 * matches the binary. So is CHANGELOG.md, for `branchkit changelog`.
 *
 * It starts with Branchkit's own license and source address, and ends with the licenses of
 * the npm packages in it: that file is all that people get.
 *
 * BRANCHKIT_NOTES_FILE: Markdown release notes for latest.json, which Branchkit 0.2.0 and older show. Optional.
 *
 * CJS like the desktop CLI bundle: pg is CommonJS, and `pg-native` stays external
 * (pg requires it inside a try/catch, so absence is fine).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build } from "esbuild";

import { archiveName, bakedIn, bundledLicenses, changelog, pkg, RELEASES_URL, root, TARGETS } from "./shared.mjs";

const dist = join(root, "dist");
const latest = join(dist, "latest", "download");
const files = join(dist, "download", `v${pkg.version}`);
const outfile = join(files, "branchkit.cjs");
rmSync(dist, { force: true, recursive: true });

const installer = readFileSync(join(root, "install.sh"), "utf8");
if (!installer.includes(`:-${RELEASES_URL}}`)) {
  throw new Error(`install.sh does not download from ${RELEASES_URL}`);
}

// Node 20 passes the same end-to-end run as 22 but is not tested for every change, so it is let
// through. Anything older fails halfway with an error that doesn't say why.
const LOWEST_NODE_THAT_RUNS = 20;

// "use strict" first: after any statement it would no longer count.
const banner = `#!/usr/bin/env node
"use strict";
/*!
 * Branchkit ${pkg.version} - Copyright (C) 2026 Jordy van den Aardweg
 * License Apache-2.0: https://www.apache.org/licenses/LICENSE-2.0
 * Source: https://github.com/jvandenaardweg/branchkit/tree/v${pkg.version}
 * The licenses of the packages in this file are at the end of it.
 */
if (Number(process.versions.node.split(".")[0]) < ${LOWEST_NODE_THAT_RUNS}) {
  console.error("branchkit needs Node.js 22 or newer, and this folder uses " + process.version + ". Switch to a newer one, or use it for this command only, e.g. with nvm: nvm exec 22 branchkit new");
  process.exit(2);
}`;

const { metafile } = await build({
  entryPoints: [join(root, "src", "index.ts")],
  outfile,
  bundle: true,
  platform: "node",
  // The lowest Node the bundle has been run on end to end; keep in step with install.sh.
  target: "node22",
  format: "cjs",
  external: ["pg-native"],
  banner: { js: banner },
  metafile: true,
  define: bakedIn,
  // keepNames preserves error/class names in CLI output.
  minify: true,
  keepNames: true,
  sourcemap: false,
  logLevel: "info",
  // skill.ts and changelog.ts read their file via import.meta only when it is not baked in — never here.
  logOverride: { "empty-import-meta": "silent" },
});
appendFileSync(outfile, `/*!\nPackages in this file:\n\n${bundledLicenses(metafile.inputs).replaceAll("*/", "* /")}\n*/\n`);
chmodSync(outfile, 0o755);
const checksum = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const sha256 = checksum(outfile);
const programs = {};
for (const target of TARGETS.filter((name) => existsSync(join(root, "out", archiveName(name))))) {
  const archive = join(files, archiveName(target));
  copyFileSync(join(root, "out", archiveName(target)), archive);
  const licenses = execFileSync("tar", ["-xzOf", archive, "LICENSES.txt"], { encoding: "utf8" });
  if (!licenses.startsWith(`Branchkit ${pkg.version} `)) {
    throw new Error(`out/${archiveName(target)} is of another version: make it again with one-file.mjs, or remove it`);
  }
  programs[target] = checksum(archive);
}
const notes = process.env.BRANCHKIT_NOTES_FILE ? readFileSync(process.env.BRANCHKIT_NOTES_FILE, "utf8").trim() : "";
mkdirSync(latest, { recursive: true });
writeFileSync(join(latest, "latest.json"), `${JSON.stringify({ version: pkg.version, sha256, programs, notes, changelog }, null, 2)}\n`);
const checksums = [...Object.entries(programs).map(([target, sum]) => `${sum}  ${archiveName(target)}`), `${sha256}  branchkit.cjs`];
const stamped = installer
  .replace('VERSION="__VERSION__"', `VERSION="${pkg.version}"`)
  .replace('CHECKSUMS="__CHECKSUMS__"', `CHECKSUMS="\n${checksums.join("\n")}\n"`);
if (!(stamped.includes(`VERSION="${pkg.version}"`) && stamped.includes(`${sha256}  branchkit.cjs`))) {
  throw new Error("install.sh has no place for the version and the checksums");
}
writeFileSync(join(latest, "install.sh"), stamped);

// Smoke, from a copy in an empty directory so nothing resolves from this workspace's
// node_modules: the version, the embedded skill and changelog, then a command that forces the
// lazily-imported command graph (commands -> context -> pg) and must end in a guard
// refusal (exit 2), not a module-load error. No database is contacted.
const scratch = mkdtempSync(join(tmpdir(), "branchkit-smoke-"));
try {
  const copy = join(scratch, "branchkit.cjs");
  copyFileSync(outfile, copy);
  // Or the Branchkit you use would take this one for its own update.
  const env = { ...process.env, BRANCHKIT_NO_UPDATE_CHECK: "1" };
  const run = (...args) => execFileSync(process.execPath, [copy, ...args], { encoding: "utf8", env });
  if (run("--version").trim() !== pkg.version) {
    throw new Error("smoke: --version did not print the package version");
  }
  if (!run("skill").startsWith("---\nname: branchkit\n")) {
    throw new Error("smoke: the skill is not embedded");
  }
  if (JSON.parse(run("changelog", "--json")).changes[0]?.version !== pkg.version) {
    throw new Error("smoke: CHANGELOG.md does not start with this version");
  }
  const refused = spawnSync(process.execPath, [copy, "ls", "--worktree", root, "--url", "postgres://db.invalid:5432/app"], {
    encoding: "utf8",
    env,
  });
  if (refused.status !== 2 || !refused.stderr.includes("remote host")) {
    throw new Error(`smoke: expected a guard refusal (exit 2), got ${refused.status}: ${refused.stderr}`);
  }
  const oldNode = join(scratch, "old-node.cjs");
  writeFileSync(oldNode, 'Object.defineProperty(process, "versions", { value: { ...process.versions, node: "18.20.8" } });');
  const old = spawnSync(process.execPath, ["--require", oldNode, copy, "--version"], { encoding: "utf8" });
  if (old.status !== 2 || !old.stderr.includes("needs Node.js 22")) {
    throw new Error(`smoke: expected an old Node to be refused (exit 2), got ${old.status}: ${old.stderr}`);
  }
} finally {
  rmSync(scratch, { force: true, recursive: true });
}
console.log(`smoke ok: ${outfile}\nin ${latest}/install.sh:\n${checksums.join("\n")}`);
