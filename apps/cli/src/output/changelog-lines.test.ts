import { stripVTControlCharacters } from "node:util";

import { describe, expect, it } from "vitest";

import type { VersionChanges } from "../changelog";
import { breakingLayout, changeLayout, changeLines, summaryOf } from "./changelog-lines";
import { textWidth } from "./text-width";

const third: VersionChanges = {
  version: "0.3.0",
  date: "2026-12-25",
  breaking: ["`new --json` gives `database` in place of `name`."],
  sections: { Features: ["add merge", "change the license, see the text"], "Bug Fixes": ["stop on ctrl+c"] },
};

const second: VersionChanges = {
  version: "0.2.0",
  date: "2026-12-24",
  breaking: [],
  sections: { "Bug Fixes": ["keep a renamed branch"] },
};

const first: VersionChanges = {
  version: "0.1.0",
  date: null,
  breaking: [],
  sections: { Notes: ["The first release, in two lines."], Commands: ["`new` gives a copy.", "`rm` drops it."] },
};

describe("summaryOf", () => {
  it("adds the versions up, what breaks first", () => {
    expect(summaryOf([third, second, first])).toBe("1 breaking change, 2 new features, 2 fixes, 3 other changes");
    expect(summaryOf([second])).toBe("1 fix");
    expect(summaryOf([{ ...second, sections: { "Performance Improvements": ["one", "two"] } }])).toBe("2 speed-ups");
    expect(summaryOf([])).toBe("");
  });
});

describe("changeLines", () => {
  it("starts with what breaks, also in an older version", () => {
    expect(changeLines([{ ...second, version: "0.4.0" }, third, second])).toEqual([
      "Breaking changes:",
      "- `new --json` gives `database` in place of `name`.",
      "",
      "0.4.0 (2026-12-24)",
      "Bug Fixes:",
      "- keep a renamed branch",
      "",
      "0.3.0 (2026-12-25)",
      "Features:",
      "- add merge",
      "- change the license, see the text",
      "Bug Fixes:",
      "- stop on ctrl+c",
      "",
      "0.2.0 (2026-12-24)",
      "Bug Fixes:",
      "- keep a renamed branch",
    ]);
  });

  it("has no date for a version without one, and no lines for nothing", () => {
    expect(changeLines([first])[0]).toBe("0.1.0");
    expect(changeLines([])).toEqual([]);
  });
});

describe("changeLayout", () => {
  const long: VersionChanges = {
    version: "0.4.0",
    date: "2026-12-26",
    breaking: ["`merge --undo` on a branch takes back what was done last with that branch, which can be its merge into the base."],
    sections: { Features: ["name a branch from any folder, as in `branchkit status add-sale`"], "Performance Improvements": ["wait less"] },
  };

  it("gives one version a heading per kind of change, with what breaks first", () => {
    expect(changeLayout([long], false, 80)).toEqual([
      "0.4.0  2026-12-26",
      "  ! Breaking (1)",
      "  - `merge --undo` on a branch takes back what was done last with that branch,",
      "    which can be its merge into the base.",
      "",
      "  New (1)",
      "  - name a branch from any folder, as in `branchkit status add-sale`",
      "",
      "  Faster (1)",
      "  - wait less",
    ]);
  });

  it("starts several versions with what breaks in any of them, and says in which", () => {
    expect(changeLayout([long, third, second, first], false, 50)).toEqual([
      "! Breaking in 0.4.0",
      "  - `merge --undo` on a branch takes back what was",
      "    done last with that branch, which can be its",
      "    merge into the base.",
      "",
      "! Breaking in 0.3.0",
      "  - `new --json` gives `database` in place of",
      "    `name`.",
      "",
      "0.4.0  2026-12-26",
      "  ! 1 breaking change, listed at the top",
      "",
      "  New (1)",
      "  - name a branch from any folder, as in",
      "    `branchkit status add-sale`",
      "",
      "  Faster (1)",
      "  - wait less",
      "",
      "0.3.0  2026-12-25",
      "  ! 1 breaking change, listed at the top",
      "",
      "  New (2)",
      "  - add merge",
      "  - change the license, see the text",
      "",
      "  Fixed (1)",
      "  - stop on ctrl+c",
      "",
      "0.2.0  2026-12-24",
      "  Fixed (1)",
      "  - keep a renamed branch",
      "",
      "0.1.0",
      "  Notes (1)",
      "  - The first release, in two lines.",
      "",
      "  Commands (2)",
      "  - `new` gives a copy.",
      "  - `rm` drops it.",
    ]);

    expect(changeLayout([], false, 50)).toEqual([]);
  });

  it("only adds colour to the same text", () => {
    for (const width of [50, 80]) {
      const lines = changeLayout([long, third], true, width);

      expect(lines.map((line) => stripVTControlCharacters(line))).toEqual(changeLayout([long, third], false, width));

      for (const line of lines) {
        expect(textWidth(line)).toBeLessThanOrEqual(width);
      }
    }

    const lines = changeLayout([third], true, 80);

    expect(lines[0]).toBe("\u001B[1m0.3.0\u001B[22m  \u001B[2m2026-12-25\u001B[22m");
    expect(lines).toContain("  \u001B[1mFixed\u001B[22m \u001B[2m(1)\u001B[22m");

    // A command that is folded, in colour on both lines.
    expect(changeLayout([{ ...second, sections: { Features: ["see `branchkit status`"] } }], true, 20).slice(-2)).toEqual([
      "  - see \u001B[36m`branchkit\u001B[39m",
      "    \u001B[36mstatus`\u001B[39m",
    ]);
  });

  it("keeps lines short enough to read on a wide terminal", () => {
    expect(Math.max(...changeLayout([long], false, 300).map((line) => textWidth(line)))).toBeLessThanOrEqual(100);
  });
});

describe("breakingLayout", () => {
  it("has only what breaks", () => {
    expect(breakingLayout([third, second], false, 80)).toEqual([
      "! Breaking in 0.3.0",
      "  - `new --json` gives `database` in place of `name`.",
    ]);
  });
});
