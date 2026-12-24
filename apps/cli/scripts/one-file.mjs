#!/usr/bin/env node
/**
 * Build the CLI as ONE program for one system: Branchkit with Bun to run it, and with its own pg_dump and pg_restore.
 * Nothing else has to be on the computer but git.
 *
 *   node scripts/one-file.mjs [darwin-arm64 | darwin-x64 | linux-arm64 | linux-x64]     (this computer's, without one)
 *
 *   out/<target>/branchkit             the program
 *   out/<target>/LICENSES.txt          of what is in it: belongs beside it wherever it goes
 *   out/branchkit-<target>.tar.gz      both, as a release has them: bundle.mjs adds it to one
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { archiveName, bakedIn, bundledLicenses, pkg, root, TARGETS } from "./shared.mjs";

const BUN = "1.5.0";
const here = `${process.platform}-${process.arch}`;
const target = process.argv[2] ?? here;
if (!TARGETS.includes(target)) {
  throw new Error(`there is no build for ${target}: pick one of ${TARGETS.join(", ")}`);
}

const run = (command, args) => execFileSync(command, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

const tools = Object.fromEntries(["pg_dump", "pg_restore"].map((name) => [name, join(root, "out", "pg-tools", target, name)]));
if (!Object.values(tools).every((file) => existsSync(file))) {
  process.stdout.write(run("sh", [join(root, "scripts", "pg-tools.sh"), target]));
}

const out = join(root, "out", target);
const program = join(out, "branchkit");
const entry = join(out, "entry.ts");
const metafile = join(out, "meta.json");
rmSync(out, { force: true, recursive: true });
mkdirSync(out, { recursive: true });

// Only Bun knows this kind of import, so it is not in src/: the other build and the tests would fail on it.
const id = createHash("sha256").update(readFileSync(tools.pg_dump)).update(readFileSync(tools.pg_restore)).digest("hex").slice(0, 16);
writeFileSync(
  entry,
  `import pg_dump from ${JSON.stringify(tools.pg_dump)} with { type: "file" };
import pg_restore from ${JSON.stringify(tools.pg_restore)} with { type: "file" };
import { setOwnTools } from "../../src/own-tools";

setOwnTools({ id: ${JSON.stringify(id)}, pg_dump, pg_restore });
await import("../../src/index");
`
);
run("pnpm", [
  "--silent",
  "--allow-build=bun",
  "dlx",
  `bun@${BUN}`,
  "build",
  entry,
  "--compile",
  `--target=bun-${target}`,
  // Without what Branchkit never uses of Bun, which is half of it.
  "--trim",
  "--bytecode",
  "--format=esm",
  "--minify",
  "--keep-names",
  "--external=pg-native",
  // Or it would read the .env files of the project it is started in, and take what is in there for the user's own environment.
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
  ...Object.entries({ ...bakedIn, __BRANCHKIT_TARGET__: JSON.stringify(target) }).map(([name, value]) => `--define=${name}=${value}`),
  `--metafile=${metafile}`,
  "--abs-paths=metafile",
  `--outfile=${program}`,
]);
if (target.startsWith("darwin-")) {
  // The signature that Bun adds covers a part of the file only, which a newer macOS can refuse to start.
  run("codesign", ["--force", "--sign", "-", program]);
}

const text = (name) => readFileSync(join(root, "licenses", name), "utf8").trim();
writeFileSync(
  join(out, "LICENSES.txt"),
  `${[
    `Branchkit ${pkg.version} - Copyright (C) 2026 Jordy van den Aardweg
License Apache-2.0: https://www.apache.org/licenses/LICENSE-2.0
Source: https://github.com/jvandenaardweg/branchkit/tree/v${pkg.version}

This program has the software below in it. How it is put together: apps/cli/scripts/one-file.mjs in the source.`,
    `Bun ${BUN} (https://github.com/oven-sh/bun/tree/bun-v${BUN})\n\n${text("bun.md")}`,
    text("lgpl-2.1.txt"),
    `pg_dump and pg_restore, from PostgreSQL\n\n${text("postgresql.txt")}`,
    ...(target.startsWith("linux-") ? [`musl, in pg_dump and pg_restore\n\n${text("musl.txt")}`] : []),
    bundledLicenses(JSON.parse(readFileSync(metafile, "utf8")).inputs),
  ].join(`\n\n${"=".repeat(80)}\n\n`)}\n`
);
rmSync(entry);
rmSync(metafile);

if (target === here && execFileSync(program, ["--version"], { cwd: out, encoding: "utf8" }).trim() !== pkg.version) {
  throw new Error("--version did not print the package version");
}
const archive = join(root, "out", archiveName(target));
// Without the extra files that a Mac's tar makes of extended attributes.
execFileSync("tar", ["--no-xattrs", "-czf", archive, "-C", out, "branchkit", "LICENSES.txt"], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
});
console.log(`built ${program} and ${archive}`);
