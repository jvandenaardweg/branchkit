import { readFileSync } from "node:fs";

import { RefusalError } from "@branchkit/core/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { invoke } from "../testing/documented-cli";
import { cliFile, programFile, type Releases, startReleases } from "../testing/releases";

vi.mock("../version", () => ({ VERSION: "0.2.0" }));

const OLD = "## 0.2.0 (2026-12-23)\n\n### Features\n\n* what is installed already";
const FIX = "## 0.2.1 (2026-12-24)\n\n### Bug Fixes\n\n* a fix in the version that is skipped";
const FEATURE = "## 0.3.0 (2026-12-25)\n\n### Features\n\n* something new";
const BREAKING = "## 0.4.0 (2026-12-26)\n\n### ⚠ BREAKING CHANGES\n\n* `ls` is now `list`\n\n### Features\n\n* rename ls";

const fix = { version: "0.2.1", date: "2026-12-24", breaking: [], sections: { "Bug Fixes": ["a fix in the version that is skipped"] } };
const feature = { version: "0.3.0", date: "2026-12-25", breaking: [], sections: { Features: ["something new"] } };
const breaking = { version: "0.4.0", date: "2026-12-26", breaking: ["`ls` is now `list`"], sections: { Features: ["rename ls"] } };

let releases: Releases;

beforeEach(async () => {
  releases = await startReleases("0.2.0");
});

afterEach(() => releases.close());

/** Run the CLI; `answer` is what the user says to a question, and without one there is nobody to ask. */
async function cli(argv: string[], answer?: boolean): Promise<{ asked: string[]; code: number; err: string; out: string }> {
  const asked: string[] = [];

  const result = await invoke(argv, {
    confirm(prompt) {
      asked.push(prompt);

      return answer === undefined ? Promise.reject(new RefusalError("no terminal", { code: "NEEDS_YES" })) : Promise.resolve(answer);
    },
  });

  return { asked, ...result };
}

const installed = (): string => readFileSync(releases.installed, "utf8");

describe("branchkit update", () => {
  it("installs the newest version, and shows what changed since this one, also in the version it skips", async () => {
    releases.publish("0.3.0", [FEATURE, FIX, OLD].join("\n\n"));

    expect(await cli(["update"])).toEqual({
      asked: [],
      code: 0,
      err: "→ download branchkit 0.3.0",
      out: `updated branchkit 0.2.0 to 0.3.0

0.3.0 (2026-12-25)
Features:
- something new

0.2.1 (2026-12-24)
Bug Fixes:
- a fix in the version that is skipped`,
    });

    expect(installed()).toBe(cliFile("0.3.0"));
  });

  it("gives an agent the same as data", async () => {
    releases.publish("0.3.0", [FEATURE, FIX, OLD].join("\n\n"));

    const { code, out } = await cli(["update", "--json"]);

    expect({ code, result: JSON.parse(out) }).toEqual({
      code: 0,
      result: { from: "0.2.0", to: "0.3.0", updated: true, changes: [feature, fix], lastUpdate: null, notes: [] },
    });

    expect(installed()).toBe(cliFile("0.3.0"));
  });

  it("only shows the changes with --check, also of a Branchkit that something else installed", async () => {
    releases.publish("0.4.0", [BREAKING, FEATURE, OLD].join("\n\n"));
    process.argv[1] = "/usr/local/bin/branchkit";

    const human = await cli(["update", "--check"]);

    expect(human).toMatchObject({ asked: [], code: 0, err: "" });

    expect(human.out).toMatch(
      /^branchkit 0\.4\.0 is available, this is 0\.2\.0\n\nBreaking changes:\n- `ls` is now `list`\n\n0\.4\.0 \(2026-12-26\)\nFeatures:\n/
    );

    expect((await invoke(["update", "--check"], { color: true })).out).toBe(human.out.replace(/^.*/, "\u001B[32m$&\u001B[39m"));

    expect(JSON.parse((await cli(["update", "--check", "--json"])).out)).toEqual({
      from: "0.2.0",
      to: "0.4.0",
      updated: false,
      changes: [breaking, feature],
      lastUpdate: null,
      notes: [],
    });

    expect(installed()).toBe(cliFile("0.2.0"));
    expect(new Set(releases.requests)).toEqual(new Set(["/latest/download/latest.json"]));
  });

  it("lays the changes and the question out for a person at a terminal", async () => {
    releases.publish("0.4.0", [BREAKING, FEATURE, OLD].join("\n\n"));
    const terminal = { columns: 80, loading: () => undefined };
    const list = "! Breaking in 0.4.0\n  - `ls` is now `list`";
    const checked = `branchkit 0.4.0 is available, this is 0.2.0\n\n${list}\n\n0.4.0  2026-12-26\n  ! 1 breaking change, listed at the top\n`;

    expect((await invoke(["update", "--check"], terminal)).out.startsWith(checked)).toBe(true);
    expect((await invoke(["update"], terminal)).err).toBe(`branchkit 0.4.0 has 1 breaking change:\n\n${list}\n\naborted`);
    expect((await invoke(["update"], { ...terminal, color: true })).err).toContain("\u001B[33m! Breaking in 0.4.0\u001B[39m");

    const plain = "branchkit 0.4.0 has 1 breaking change:\n- `ls` is now `list`\naborted";

    // stderr goes to a file.
    expect((await invoke(["update"], { columns: 80 })).err).toBe(plain);
    vi.stubEnv("CLAUDECODE", "1");
    expect((await invoke(["update"], terminal)).err).toBe(plain);
    expect((await invoke(["update", "--check"], terminal)).out).toContain("\n\nBreaking changes:\n- `ls` is now `list`\n");
    expect(installed()).toBe(cliFile("0.2.0"));
  });

  it("does nothing when this is the newest version", async () => {
    releases.publish("0.2.0", OLD);

    expect(await cli(["update"])).toEqual({ asked: [], code: 0, err: "", out: "branchkit 0.2.0 is the newest version" });

    expect(JSON.parse((await cli(["update", "--json"])).out)).toEqual({
      from: "0.2.0",
      to: "0.2.0",
      updated: false,
      changes: [],
      lastUpdate: null,
      notes: [],
    });

    expect(releases.requests).not.toContain("/download/v0.2.0/branchkit.cjs");

    // Then --check shows what the update to this version brought, as `changelog` does.
    const { out } = await cli(["update", "--check"]);

    expect(out).toBe(`branchkit 0.2.0 is the newest version\n\nWhat the last update brought:\n\n${(await cli(["changelog"])).out}`);
    const { changes, from } = JSON.parse((await cli(["changelog", "--json"])).out) as Record<string, unknown>;

    expect(JSON.parse((await cli(["update", "--check", "--json"])).out)).toMatchObject({
      changes: [],
      lastUpdate: { changes, from },
      to: "0.2.0",
      updated: false,
    });
  });

  it("puts the program in the place of the file for Node, also of the same version, but not of an older one", async () => {
    releases.publish("0.2.0", OLD);
    releases.addProgram(programFile("0.2.0"));

    const hint = "`branchkit update` replaces it with the version that needs no Node";

    expect((await cli(["update", "--check"])).out).toMatch(
      new RegExp(`^branchkit 0\\.2\\.0 is the newest version\n\n${hint}\n\nWhat the last update brought:\n\n`)
    );

    expect(JSON.parse((await cli(["update", "--check", "--json"])).out)).toMatchObject({ notes: [hint], updated: false });
    expect(installed()).toBe(cliFile("0.2.0"));
    const { code, out } = await cli(["update"]);

    expect({ code, title: out.split("\n")[0] }).toEqual({ code: 0, title: "installed branchkit 0.2.0 again" });
    expect(out).toContain("needs no Node any more");
    expect(installed()).toBe(programFile("0.2.0"));

    releases.publish("0.1.0", OLD);
    releases.addProgram(programFile("0.1.0"));
    expect((await cli(["update"])).out).toBe("branchkit 0.2.0 is the newest version");
  });

  it("says that the program does not start here, once, and changes nothing", async () => {
    releases.publish("0.2.0", OLD);
    releases.addProgram("#!/bin/sh\nexit 1\n");

    const { code, out } = await cli(["update", "--json"]);

    expect({ code, result: JSON.parse(out) }).toEqual({
      code: 0,
      result: {
        from: "0.2.0",
        to: "0.2.0",
        updated: false,
        changes: [],
        lastUpdate: null,
        notes: [expect.stringContaining("does not start here")],
      },
    });

    expect(installed()).toBe(cliFile("0.2.0"));
    expect((await cli(["update"])).out).toBe("branchkit 0.2.0 is the newest version");
  });

  it("has the new version keep its news for a command that can show it", async () => {
    releases.publish("0.3.0", FEATURE, `console.log(process.env.BRANCHKIT_NO_UPDATE_CHECK === "1" ? "0.3.0" : "loud");`);
    expect(await cli(["update"])).toMatchObject({ code: 0 });
  });

  it("updates without a list when the release has none", async () => {
    releases.publish("0.3.0", "");
    expect(await cli(["update"])).toMatchObject({ code: 0, out: "updated branchkit 0.2.0 to 0.3.0" });
  });
});

describe("branchkit update to a version that breaks something", () => {
  beforeEach(() => releases.publish("0.4.0", [BREAKING, FEATURE, OLD].join("\n\n")));

  it("says what breaks, and installs it on a yes", async () => {
    const { asked, code, err } = await cli(["update"], true);

    expect({ asked, code }).toEqual({ asked: ["This replaces branchkit 0.2.0."], code: 0 });
    expect(err).toBe("branchkit 0.4.0 has 1 breaking change:\n- `ls` is now `list`\n→ download branchkit 0.4.0");
    expect(installed()).toBe(cliFile("0.4.0"));
  });

  it("leaves everything as it is on a no", async () => {
    const { code, err, out } = await cli(["update"], false);

    expect({ code, out }).toEqual({ code: 0, out: "" });
    expect(err).toMatch(/- `ls` is now `list`\naborted$/);
    expect(installed()).toBe(cliFile("0.2.0"));
  });

  it("refuses when there is nobody to ask, and says what breaks", async () => {
    const human = await cli(["update"]);

    expect({ code: human.code, out: human.out }).toEqual({ code: 2, out: "" });

    expect(human.err).toBe(`branchkit 0.4.0 has 1 breaking change:
- \`ls\` is now \`list\`
error: branchkit 0.4.0 has 1 breaking change: show the user what changes, and pass --yes once they agree`);

    // --json never asks, also on a terminal.
    const json = await cli(["update", "--json"], true);

    expect({ asked: json.asked, code: json.code, result: JSON.parse(json.out) }).toEqual({
      asked: [],
      code: 2,
      result: { from: "0.2.0", to: "0.4.0", updated: false, changes: [breaking, feature], lastUpdate: null, notes: [] },
    });

    expect(installed()).toBe(cliFile("0.2.0"));
  });

  it("does not ask with --yes", async () => {
    expect(await cli(["update", "--yes", "--json"])).toMatchObject({ asked: [], code: 0, err: "→ download branchkit 0.4.0" });
    expect(installed()).toBe(cliFile("0.4.0"));
  });

  it("asks nothing about a version that it can't install", async () => {
    process.argv[1] = import.meta.filename;
    const { asked, code, err } = await cli(["update"], true);

    expect({ asked, code }).toEqual({ asked: [], code: 2 });
    expect(err).toContain("was not installed by install.sh");
    expect(JSON.parse((await cli(["update", "--json"])).out)).toMatchObject({ code: "CANT_UPDATE" });
  });

  it("passes on what goes wrong with the question itself", async () => {
    const { code, err } = await invoke(["update"], { confirm: () => Promise.reject(new Error("the terminal is gone")) });

    expect({ code, last: err.split("\n").at(-1) }).toEqual({ code: 1, last: "error: the terminal is gone" });
  });
});
