import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { invoke } from "./testing/documented-cli";
import { type Releases, startReleases } from "./testing/releases";
import { availableUpdate } from "./update-notice";

const disk = vi.hoisted(() => ({ hasHome: true, readOnly: false }));

vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();

  const homedir: typeof os.homedir = () => {
    if (!disk.hasHome) {
      throw new Error("ENOENT: no such file or directory, uv_os_homedir");
    }

    return os.homedir();
  };

  return { ...os, homedir };
});

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();

  const write: typeof fs.writeFileSync = (...args) => {
    if (disk.readOnly) {
      throw new Error("EROFS: read-only file system");
    }

    fs.writeFileSync(...args);
  };

  return { ...fs, writeFileSync: write };
});

const running = vi.hoisted(() => ({ version: "" }));

vi.mock("./version", () => ({
  get VERSION() {
    return running.version;
  },
}));

vi.mock("./changelog", async (importOriginal) => {
  const changelog = await importOriginal<typeof import("./changelog")>();

  // Of the version that runs, as in a released file.
  const ownChangelog = () => {
    const all = NEWER + CHANGELOG;

    return changelog.parseChangelog(all.slice(all.indexOf(`## ${running.version}`)));
  };

  return { ...changelog, ownChangelog };
});

const NEWER = `
## 0.5.0 (2026-12-27)

### ⚠ BREAKING CHANGES

* \`tree\` is gone

## 0.4.1 (2026-12-27)

### Bug Fixes

* six
`;

const CHANGELOG = `
## 0.4.0 (2026-12-26)

### ⚠ BREAKING CHANGES

* \`ls\` is now \`list\`

### Features

* rename ls

## 0.3.0 (2026-12-25)

### Features

* one
* two

### Bug Fixes

* three
* four

### Reverts

* five

## 0.2.0 (2026-12-24)

### ⚠ BREAKING CHANGES

* what everyone here has behind them
`;

const HOUR_MS = 60 * 60 * 1000;
const LATEST = "/latest/download/latest.json";

const FOR_A_PERSON = `
Branchkit 0.4.0 is available (you have 0.2.0): 1 breaking change, 3 new features, 2 fixes, 1 other change.
See what changed: branchkit update --check
Install it: branchkit update`;

const FOR_AN_AGENT = `
Branchkit 0.4.0 is available (this is 0.2.0): 1 breaking change, 3 new features, 2 fixes, 1 other change. Changes: branchkit update --check --json`;

const AFTER_AN_UPDATE = `
Branchkit was updated from 0.3.0 to 0.4.0, with 1 breaking change. Changes: branchkit changelog 0.3.0 --json`;

let releases: Releases;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-12-27T12:00:00Z"), toFake: ["Date"] });
  running.version = "0.2.0";
  releases = await startReleases("0.2.0");
  releases.publish("0.4.0", CHANGELOG);
});

afterEach(async () => {
  Object.assign(disk, { hasHome: true, readOnly: false });
  vi.useRealTimers();
  await releases.close();
});

/** Somebody types a command in a terminal. */
const person = (...argv: string[]): ReturnType<typeof invoke> => invoke(argv, { interactive: true });

/** A coding agent runs a command, in the session that is named. */
async function agent(session: string, ...argv: string[]): ReturnType<typeof invoke> {
  vi.stubEnv("CLAUDECODE", "1");
  vi.stubEnv("CLAUDE_CODE_SESSION_ID", session);

  try {
    return await invoke(argv);
  } finally {
    vi.stubEnv("CLAUDECODE", undefined);
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", undefined);
  }
}

const later = (hours: number): void => {
  vi.setSystemTime(Date.now() + hours * HOUR_MS);
};

const cache = (): string => join(releases.home, ".cache", "branchkit", "update.json");

const writeCache = (text: string): void => {
  mkdirSync(dirname(cache()), { recursive: true });
  writeFileSync(cache(), text);
};

/** What was asked for, once a request that was still on its way must have arrived too. */
const requests = async (): Promise<string[]> => {
  await fetch(`${process.env.BRANCHKIT_INSTALL_URL}/last`);

  return releases.requests.filter((url) => url !== "/last");
};

describe("a newer version", () => {
  it("is told to a person after a command, and once a day", async () => {
    expect(await person("skill")).toMatchObject({ code: 0, err: FOR_A_PERSON });
    later(23);
    expect(await person("skill")).toMatchObject({ code: 0, err: "" });
    expect(await requests()).toEqual([LATEST]);

    later(2);
    expect((await person("skill")).err).toBe(FOR_A_PERSON);
    expect(await requests()).toEqual([LATEST, LATEST]);
  });

  it("is told to an agent as a fact, and leaves the JSON alone", async () => {
    const { code, err, out } = await agent("a", "ls", "--worktree", "/nowhere", "--json");

    expect({ code, err: err.includes("available") }).toEqual({ code: 2, err: false });
    expect(JSON.parse(out)).toMatchObject({ refused: true });

    const skill = (await invoke(["skill"])).out;

    expect(await agent("a", "skill", "--json")).toEqual({ code: 0, err: FOR_AN_AGENT, out: skill });
    expect((await agent("b", "skill")).err).toBe("");
    // The person hears it too.
    expect((await person("skill")).err).toBe(FOR_A_PERSON);
  });

  it.each(["AI_AGENT", "ANTIGRAVITY_AGENT", "CODEX_THREAD_ID", "CURSOR_AGENT", "GEMINI_CLI", "OPENCODE", "COPILOT_CLI"])(
    "knows an agent by %s, also in a terminal",
    async (name) => {
      vi.stubEnv(name, "1");
      expect((await person("skill")).err).toBe(FOR_AN_AGENT);
    }
  );

  it("is not looked for and not told to a script, in CI, or when that is turned off", async () => {
    for (const off of ["CI", "BRANCHKIT_NO_UPDATE_CHECK"]) {
      vi.stubEnv(off, "1");
      expect((await person("skill")).err).toBe("");
      expect((await agent("a", "skill")).err).toBe("");
      expect(await availableUpdate()).toBeNull();
      vi.stubEnv(off, undefined);
    }

    // Before a request, the time of the next one is kept.
    expect(existsSync(cache())).toBe(false);
    expect((await invoke(["skill"])).err).toBe("");
    // With --json, a program reads it, also in a terminal.
    expect((await person("skill", "--json")).err).toBe("");
    expect(JSON.parse(readFileSync(cache(), "utf8"))).toMatchObject({ lookAt: 0 });
    expect(await requests()).toEqual([]);
  });

  it.each([
    [["--worktree", "/nowhere"]],
    [["changelog"]],
    [["--worktree", "/nowhere", "feedback", "x"]],
    [["--worktree", "/nowhere", "hook", "post-checkout", "a", "b", "1"]],
    [["--worktree", "/nowhere", "run", "--", "true"]],
  ])("is not looked for and not told by %j", async (argv) => {
    expect((await agent("a", ...argv)).err).not.toContain("available");
    expect(await requests()).toEqual([]);
  });

  it("starts green on a terminal, and has no colour in a file or for an agent", async () => {
    const terminal = { color: true, interactive: true, loading: () => undefined };

    expect((await invoke(["skill"], terminal)).err).toBe(FOR_A_PERSON.replace(/^\n(.*)/, "\n\u001B[32m$1\u001B[39m"));
    vi.stubEnv("CLAUDECODE", "1");
    expect((await invoke(["skill"], terminal)).err).toBe(FOR_AN_AGENT);
    vi.stubEnv("CLAUDECODE", undefined);
    later(25);
    // As `loading` is only there when stderr is a terminal too.
    expect((await invoke(["skill"], { ...terminal, loading: undefined })).err).toBe(FOR_A_PERSON);
  });

  it("is left to the next command by `help`, which ends before there is an answer", async () => {
    expect((await person("help", "new")).err).toBe("");
    expect((await person("skill")).err).toBe(FOR_A_PERSON);
  });

  it("is not told after a command that failed", async () => {
    await person("skill");
    later(25);
    const { code, err } = await person("ls", "--worktree", "/nowhere");

    expect({ code, told: err.includes("available") }).toEqual({ code: 2, told: false });
  });

  it("is to be installed the way this one was", async () => {
    process.argv[1] = import.meta.filename;
    expect((await person("skill")).err).toBe(FOR_A_PERSON.replace(/branchkit update$/, "the way you installed Branchkit"));
  });

  it("is told without a count when the release has no changelog", async () => {
    releases.publish("0.4.0", "");
    expect((await person("skill")).err.split("\n")[1]).toBe("Branchkit 0.4.0 is available (you have 0.2.0).");
  });

  it("is no news to somebody who has it", async () => {
    running.version = "0.4.0";
    expect((await person("skill")).err).toBe("");
    expect(await availableUpdate()).toBeNull();
    expect(await requests()).toEqual([LATEST]);
  });

  it("is also there as a program for who has it as the file for Node, which is all that 0.2.0 could install", async () => {
    releases.addProgram("");
    running.version = "0.4.0";

    const text =
      "Branchkit 0.4.0 also comes in a version that needs no Node, with pg_dump and pg_restore in it: `branchkit update` installs that.";

    const terminal = { color: true, interactive: true, loading: () => undefined };

    expect((await invoke(["skill"], terminal)).err).toBe(`\n\u001B[32m${text}\u001B[39m`);
    expect((await person("skill")).err).toBe("");
    expect((await agent("a", "skill")).err).toBe(`\n${text}`);
    expect((await agent("b", "skill")).err).toBe("");

    later(25);
    process.argv[1] = import.meta.filename;
    expect((await person("skill")).err).toBe("");
  });

  it("is offered by the interactive view, which looks once a day too", async () => {
    expect((await availableUpdate())?.version).toBe("0.4.0");
    expect((await availableUpdate())?.version).toBe("0.4.0");
    expect(await requests()).toEqual([LATEST]);
  });
});

describe("when the look goes wrong", () => {
  it("holds a command up for a second at most, and looks again an hour later", async () => {
    releases.hang(true);
    const start = performance.now();

    expect(await person("skill")).toMatchObject({ code: 0, err: "" });
    const first = performance.now() - start;

    expect(first).toBeGreaterThan(900);
    expect(first).toBeLessThan(3000);

    expect(await person("skill")).toMatchObject({ code: 0, err: "" });
    expect(performance.now() - start - first).toBeLessThan(900);
    expect(releases.requests).toEqual([LATEST]);

    releases.hang(false);
    later(1.1);
    expect((await person("skill")).err).toBe(FOR_A_PERSON);
  });

  it("looks again an hour after a command that failed before the answer was there", async () => {
    releases.hang(true);
    const start = performance.now();

    expect((await person("ls", "--worktree", "/nowhere")).code).toBe(2);
    expect(performance.now() - start).toBeLessThan(900);

    releases.hang(false);
    later(1.1);
    expect((await person("skill")).err).toBe(FOR_A_PERSON);
  });

  it("goes by what it knew without a connection, and looks again an hour later", async () => {
    await person("skill");
    vi.stubEnv("BRANCHKIT_INSTALL_URL", "http://127.0.0.1:1");
    later(25);
    expect(await person("skill")).toMatchObject({ code: 0, err: FOR_A_PERSON });

    expect(JSON.parse(readFileSync(cache(), "utf8"))).toMatchObject({
      lookAt: Date.now() + HOUR_MS,
      release: { version: "0.4.0" },
    });
  });

  it("looks when the clock was put back, and does not wait until it is that late again", async () => {
    await person("skill");
    later(-48);
    await person("skill");
    expect(await requests()).toEqual([LATEST, LATEST]);
  });

  it("never leaves half a cache for a command that reads it at the same time", async () => {
    await person("skill");
    const before = readFileSync(cache(), "utf8");
    // What another command has open while this one writes.
    const reader = openSync(cache(), "r");

    await agent("a", "skill");
    expect(readFileSync(reader, "utf8")).toBe(before);
    closeSync(reader);
    expect(JSON.parse(readFileSync(cache(), "utf8")).told).toHaveProperty("agent");
  });

  it("does not look, and says nothing, when it can't remember that, as in an agent's sandbox", async () => {
    const silent = async (): Promise<void> => {
      expect(await person("skill")).toMatchObject({ code: 0, err: "" });
      expect(await agent("a", "skill")).toMatchObject({ code: 0, err: "" });
    };

    disk.readOnly = true;
    await silent();
    expect(await requests()).toEqual([]);

    // Neither when it knows of a newer version already.
    disk.readOnly = false;
    await person("skill");
    later(25);
    disk.readOnly = true;
    await silent();
    expect(await requests()).toEqual([LATEST]);
  });

  it.each(["{", "null", "[]", '{"ran": 5}', '{"told": null}'])("starts over from a cache with %s in it", async (text) => {
    writeCache(text);
    expect(await person("skill")).toMatchObject({ code: 0, err: FOR_A_PERSON });
    writeCache(text);
    expect((await person("changelog")).code).toBe(0);
  });

  it("never fails a command over a notice that can't be made", async () => {
    // Removed while it runs.
    process.argv[1] = "/nowhere/branchkit.cjs";
    expect(await person("skill")).toMatchObject({ code: 0, err: "" });
  });

  it("never fails a command for a user without a home folder, as in a container", async () => {
    disk.hasHome = false;
    expect(await person("skill")).toMatchObject({ code: 0, err: "" });
    expect(await requests()).toEqual([]);
  });

  it("looks again after 0.2.0, which kept no changelog", async () => {
    const release = { notes: "### Features\n\n* one", sha256: "a".repeat(64), version: "0.4.0" };

    writeCache(JSON.stringify({ checkedAt: Date.now(), release }));
    expect((await person("skill")).err).toBe(FOR_A_PERSON);
  });
});

describe("after an update that breaks something", () => {
  beforeEach(async () => {
    running.version = "0.3.0";
    await invoke(["skill"]);
    // By whatever means.
    running.version = "0.4.0";
  });

  it("tells every session that has an id once, and another agent once", async () => {
    expect((await agent("a", "skill", "--json")).err).toBe(AFTER_AN_UPDATE);
    expect((await agent("a", "skill")).err).toBe("");
    expect((await agent("b", "skill")).err).toBe(AFTER_AN_UPDATE);

    for (const [name, value] of [
      ["CODEX_THREAD_ID", "a"],
      ["COPILOT_AGENT_SESSION_ID", "a"],
      ["OPENCODE_RUN_ID", "a"],
      ["OPENCODE_RUN_ID", "b"],
      ["CURSOR_AGENT", "1"],
      ["GEMINI_CLI", "1"],
    ]) {
      vi.stubEnv(name, value);
      expect((await invoke(["skill"])).err, `${name}=${value}`).toBe(AFTER_AN_UPDATE);
      expect((await invoke(["skill"])).err, `${name}=${value}`).toBe("");
      vi.stubEnv(name, undefined);
    }
  });

  it("tells it of a second one on the same day too", async () => {
    await agent("a", "skill");
    later(2);
    running.version = "0.5.0";
    const both = AFTER_AN_UPDATE.replace("0.4.0, with 1 breaking change.", "0.5.0, with 2 breaking changes.");

    expect((await agent("a", "skill")).err).toBe(both);
  });

  it("still tells it after a fix that came right behind", async () => {
    await invoke(["skill"]);
    later(1);
    running.version = "0.4.1";
    expect((await agent("a", "skill")).err).toBe(AFTER_AN_UPDATE.replace("to 0.4.0", "to 0.4.1"));
  });

  it.each([
    ["command", "unknown command 'cleanup'", ["cleanup"]],
    ["option", "unknown option '--gone'", ["diff", "--gone"]],
  ])("tells it when the %s that worked before is gone", async (_what, error, argv) => {
    const { code, err } = await agent("a", ...argv);

    expect(code).toBe(2);
    expect(err).toContain(`error: ${error}`);
    expect(err.endsWith(AFTER_AN_UPDATE)).toBe(true);
  });

  it("does not tell a person, who saw it with the update, or a script", async () => {
    expect((await person("skill")).err).toBe("");
    expect((await invoke(["skill"])).err).toBe("");
  });

  it("stops after a day", async () => {
    await invoke(["skill"]);
    later(25);
    expect((await agent("a", "skill")).err).toBe("");
  });

  it("comes before the news of a newer version", async () => {
    releases.publish("0.5.0", NEWER + CHANGELOG);
    expect((await agent("a", "skill")).err).toBe(AFTER_AN_UPDATE);

    expect((await agent("a", "skill")).err).toBe(
      "\nBranchkit 0.5.0 is available (this is 0.4.0): 1 breaking change, 1 fix. Changes: branchkit update --check --json"
    );
  });
});

it.each([
  ["an update that breaks nothing", "0.2.0", "0.3.0"],
  ["going back to an older version", "0.4.0", "0.3.0"],
])("tells an agent nothing after %s", async (_case, before, after) => {
  releases.publish("0.3.0", CHANGELOG);
  running.version = before;
  await invoke(["skill"]);
  running.version = after;
  expect((await agent("a", "skill")).err).toBe("");
});
