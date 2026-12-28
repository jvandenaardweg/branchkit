import { describe, expect, it } from "vitest";

import type { VersionChanges } from "../changelog";
import { changeLines, summaryOf } from "./changelog-lines";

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
