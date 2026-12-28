/**
 * What changed per version, read from CHANGELOG.md: for `update`, the interactive view and `branchkit changelog`.
 * The changelog of this version ships INSIDE the CLI, so what changed can be read back without a connection.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { isNewer, type Release } from "./update";
import { VERSION } from "./version";

// Injected by scripts/bundle.mjs (esbuild define) in the shipped bundle; dev runs read the file itself.
declare const __BRANCHKIT_CHANGELOG__: string | undefined;

/** One version, as `--json` has it. */
export interface VersionChanges {
  /** What no longer works as it did. Most of these are in `sections` too, as the feature or fix that caused them. */
  breaking: string[];
  date: string | null;
  /** The other changes, by the changelog's own headings. */
  sections: Record<string, string[]>;
  version: string;
}

const BREAKING = /breaking changes/i;
/** For text above the first heading of a version. */
const NO_HEADING = "Notes";

/** Markdown without what only helps on GitHub: references to issues and commits, links, the package a change is in, and bold. */
const plain = (markdown: string): string =>
  markdown
    .replaceAll(/ ?\(\[[^\]]*\]\([^)]*\)\)/g, "")
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll(/^([*-] )\*\*[\w-]+:\*\* /gm, "$1")
    .replaceAll("**", "");

/** Every version in `markdown`, which has the newest first: release-please's lists, and paragraphs written by hand. */
export function parseChangelog(markdown: string): VersionChanges[] {
  const versions: VersionChanges[] = [];
  let heading = NO_HEADING;
  /** The list that the next line belongs to the last item of; null when it starts one of its own. */
  let open: string[] | null = null;

  for (const line of plain(markdown)
    .split("\n")
    .map((text) => text.trim())) {
    const [, version, date = null] = /^## (\d+\.\d+\.\d+)(?: \((.+)\))?$/.exec(line) ?? [];
    const current = versions.at(-1);

    if (version !== undefined) {
      versions.push({ version, date, breaking: [], sections: {} });
      heading = NO_HEADING;
      open = null;
    } else if (line.startsWith("### ")) {
      heading = line.slice(4);
      open = null;
    } else if (line === "" || current === undefined) {
      open = null;
    } else if (open && !/^[*-] /.test(line)) {
      open[open.length - 1] += ` ${line}`;
    } else {
      open = BREAKING.test(heading) ? current.breaking : (current.sections[heading] ??= []);
      open.push(line.replace(/^[*-] /, ""));
    }
  }

  return versions;
}

/** The versions after `version`, newest first. */
export const changesSince = (versions: VersionChanges[], version: string): VersionChanges[] =>
  versions.filter((entry) => isNewer(entry.version, version));

/** What `release` has that this version doesn't, newest first. */
export const changesIn = (release: Release): VersionChanges[] => changesSince(parseChangelog(release.changelog), VERSION);

/** The versions up to and including this one, newest first. */
export const ownChangelog = (): VersionChanges[] =>
  parseChangelog(
    typeof __BRANCHKIT_CHANGELOG__ === "string"
      ? __BRANCHKIT_CHANGELOG__
      : readFileSync(join(import.meta.dirname, "..", "..", "..", "CHANGELOG.md"), "utf8")
  );
