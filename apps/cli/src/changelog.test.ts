import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { changesSince, ownChangelog, parseChangelog } from "./changelog";

/** What release-please writes, with a first entry written by hand. */
const CHANGELOG = `# Changelog

Text above the versions is about none of them.

## [0.3.0](https://x.test/compare/v0.2.0...v0.3.0) (2026-12-25)


### ⚠ BREAKING CHANGES

* **cli:** \`new --json\` gives \`database\`
  in place of \`name\`.

### Features

* **my-tool:** add merge ([#40](https://x.test/40)) ([085388e](https://x.test/085388e))
* change the **license**, see [the text](https://x.test/license)


### Bug Fixes

* **core:** stop on ctrl+c ([aedcf6e](https://x.test/aedcf6e))

## [0.2.0](https://x.test/compare/v0.1.0...v0.2.0) (2026-12-24)


### Bug Fixes

* **cli:** keep a renamed branch

## 0.1.0

The first release,
in two lines.

And a second paragraph.

### Commands

- \`new\` gives a copy.
- \`rm\` drops it.

### Requirements

macOS or Linux.
`;

const [third, second, first] = parseChangelog(CHANGELOG);

describe("parseChangelog", () => {
  it("reads what release-please writes, without what only helps on GitHub", () => {
    expect(third).toEqual({
      version: "0.3.0",
      date: "2026-12-25",
      breaking: ["`new --json` gives `database` in place of `name`."],
      sections: {
        Features: ["add merge", "change the license, see the text"],
        "Bug Fixes": ["stop on ctrl+c"],
      },
    });
    expect(second).toEqual({
      version: "0.2.0",
      date: "2026-12-24",
      breaking: [],
      sections: { "Bug Fixes": ["keep a renamed branch"] },
    });
  });

  it("keeps every word of an entry written by hand", () => {
    expect(first).toEqual({
      version: "0.1.0",
      date: null,
      breaking: [],
      sections: {
        Notes: ["The first release, in two lines.", "And a second paragraph."],
        Commands: ["`new` gives a copy.", "`rm` drops it."],
        Requirements: ["macOS or Linux."],
      },
    });
  });

  it("gives no versions for a text without them", () => {
    expect(parseChangelog("")).toEqual([]);
    expect(parseChangelog("### Features\n\n* one")).toEqual([]);
  });
});

describe("the changelog of this repository", () => {
  const markdown = readFileSync(join(import.meta.dirname, "..", "..", "..", "CHANGELOG.md"), "utf8");
  const versions = ownChangelog();
  const items = versions.flatMap(({ breaking, sections }) => [...breaking, ...Object.values(sections).flat()]);

  it("loses no version and no change", () => {
    expect(versions.map(({ version }) => version)).toEqual([...markdown.matchAll(/^## \[?([\d.]+)/gm)].map(([, version]) => version));
    expect(items.length).toBeGreaterThanOrEqual([...markdown.matchAll(/^[*-] /gm)].length);
  });

  it("has no Markdown left that a terminal would show", () => {
    expect(items.filter((item) => /\]\(|\*\*|^[*-] /.test(item))).toEqual([]);
  });

  it("knows what 0.2.0 broke", () => {
    const [breaking] = versions.find(({ version }) => version === "0.2.0")?.breaking ?? [];
    expect(breaking).toMatch(/^with `--json`, `database` is now the key .* needs `--yes`\.$/);
  });
});

describe("changesSince", () => {
  it.each([
    ["0.1.0", ["0.3.0", "0.2.0"]],
    // A version that was never released.
    ["0.1.9", ["0.3.0", "0.2.0"]],
    ["0.3.0", []],
    ["1.0.0", []],
  ])("after %s", (version, expected) => {
    expect(changesSince([third, second, first], version).map((entry) => entry.version)).toEqual(expected);
  });
});
