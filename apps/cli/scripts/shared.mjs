/** What both builds of the CLI need: the one for Node (bundle.mjs) and the one that needs nothing else (one-file.mjs). */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
export const changelog = readFileSync(join(root, "..", "..", "CHANGELOG.md"), "utf8");

// Installed copies look here for updates: keep the address working if the repository moves.
export const RELEASES_URL = "https://github.com/jvandenaardweg/branchkit/releases";

/** What is on top of everything that is shipped. */
export const copyright = [
  `Branchkit ${pkg.version} - Copyright (C) 2026 Jordy van den Aardweg`,
  "License Apache-2.0: https://www.apache.org/licenses/LICENSE-2.0",
  `Source: https://github.com/jvandenaardweg/branchkit/tree/v${pkg.version}`,
];

/** The systems with a program. */
export const TARGETS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"];
/** What a release calls a system's program, in out/ until bundle.mjs takes it. */
export const archiveName = (target) => `branchkit-${target}.tar.gz`;

/** Constants in the code that the build fills in. */
export const bakedIn = {
  __BRANCHKIT_CHANGELOG__: JSON.stringify(changelog),
  __BRANCHKIT_RELEASES_URL__: JSON.stringify(RELEASES_URL),
  __BRANCHKIT_SKILL__: JSON.stringify(readFileSync(join(root, "skills", "branchkit", "SKILL.md"), "utf8")),
  __BRANCHKIT_VERSION__: JSON.stringify(pkg.version),
};

/** The license text of every npm package that the bundler put in. */
export function bundledLicenses(inputs) {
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
    .join(`\n\n${"-".repeat(80)}\n\n`);
}
