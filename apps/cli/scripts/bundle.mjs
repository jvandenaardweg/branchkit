#!/usr/bin/env node
/**
 * Bundle the standalone CLI into ONE file and lay dist/ out like GitHub's release
 * downloads, so an install or update can be tried from it:
 *
 *   latest/download/install.sh           the installer, with the version and sha256 of its release
 *   latest/download/latest.json          version + sha256 of the current release, and the changelog
 *   download/v<version>/branchkit.cjs    the CLI
 *
 * install.sh and latest.json name the version whose file their checksum belongs to, so an
 * install or update never pairs one version's checksum with another version's file.
 *
 * The bundle needs only `node` on PATH: pg is bundled in, and the agent skill
 * (skill/SKILL.md) is baked in so `branchkit skill install` always writes the skill that
 * matches the binary. So is CHANGELOG.md, for `branchkit changelog`.
 *
 * It starts with Branchkit's own license and source address, and ends with the licenses of
 * the npm packages in it: the one file is all that people get.
 *
 * BRANCHKIT_NOTES_FILE: Markdown release notes for latest.json, which Branchkit 0.2.0 and older show. Optional.
 *
 * CJS like the desktop CLI bundle: pg is CommonJS, and `pg-native` stays external
 * (pg requires it inside a try/catch, so absence is fine).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

/** The license text of every npm package esbuild put in the bundle. */
function bundledLicenses(inputs) {
  const dirs = new Set(
    Object.keys(inputs).flatMap((input) => resolve(input).match(/^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0] ?? [])
  );
  return [...dirs]
    .map((dir) => {
      const { author, license, name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      const file = readdirSync(dir).find((entry) => /^licen[cs]e/i.test(entry));
      if (!(file || license)) {
        throw new Error(`${name} ${version} has no license: it can't go into the bundle`);
      }
      const text = file
        ? readFileSync(join(dir, file), "utf8").trim()
        : `By ${author?.name ?? author ?? "its authors"}, without a license file.`;
      return `${name} ${version} (${license})\n\n${text}`;
    })
    .toSorted()
    .join(`\n\n${"-".repeat(80)}\n\n`)
    .replaceAll("*/", "* /");
}

const changelog = readFileSync(join(root, "..", "..", "CHANGELOG.md"), "utf8");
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
  define: {
    __BRANCHKIT_CHANGELOG__: JSON.stringify(changelog),
    __BRANCHKIT_RELEASES_URL__: JSON.stringify(RELEASES_URL),
    __BRANCHKIT_SKILL__: JSON.stringify(readFileSync(join(root, "skill", "SKILL.md"), "utf8")),
    __BRANCHKIT_VERSION__: JSON.stringify(pkg.version),
  },
  // keepNames preserves error/class names in CLI output.
  minify: true,
  keepNames: true,
  sourcemap: false,
  logLevel: "info",
  // skill.ts and changelog.ts read their file via import.meta only when it is not baked in — never here.
  logOverride: { "empty-import-meta": "silent" },
});
appendFileSync(outfile, `/*!\nPackages in this file:\n\n${bundledLicenses(metafile.inputs)}\n*/\n`);
chmodSync(outfile, 0o755);
const sha256 = createHash("sha256").update(readFileSync(outfile)).digest("hex");
const notes = process.env.BRANCHKIT_NOTES_FILE ? readFileSync(process.env.BRANCHKIT_NOTES_FILE, "utf8").trim() : "";
mkdirSync(latest, { recursive: true });
writeFileSync(join(latest, "latest.json"), `${JSON.stringify({ version: pkg.version, sha256, notes, changelog }, null, 2)}\n`);
const stamped = installer.replace('VERSION="__VERSION__"', `VERSION="${pkg.version}"`).replace('SHA256="__SHA256__"', `SHA256="${sha256}"`);
if (!(stamped.includes(`VERSION="${pkg.version}"`) && stamped.includes(`SHA256="${sha256}"`))) {
  throw new Error("install.sh has no place for the version and the checksum");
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
console.log(`smoke ok: ${outfile} (sha256 ${sha256})`);
