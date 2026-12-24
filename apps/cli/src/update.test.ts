import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseChangelog } from "./changelog";
import { changeLines } from "./output/changelog-lines";
import { installSkill, skillInstalled, skillPath } from "./skill";
import { pretendPlatform } from "./testing/on-path";
import { cliFile, programFile, type Releases, startReleases } from "./testing/releases";
import { canBecomeProgram, fetchLatest, installRelease, isNewer, mayCheck, parseRelease, systemName } from "./update";

vi.mock("./version", () => ({ VERSION: "0.3.1" }));
const cpuModel = vi.hoisted(() => ({ name: "" }));
/** The one file in /lib and /lib64, where Linux has its loaders; null for what this machine has. */
const loader = vi.hoisted(() => ({ file: null as string | null }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const exists: typeof fs.existsSync = (path) =>
    loader.file !== null && String(path).startsWith("/lib") ? path === loader.file : fs.existsSync(path);
  return { ...fs, existsSync: exists };
});
vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  return { ...os, cpus: () => (cpuModel.name === "" ? os.cpus() : [{ model: cpuModel.name }]) };
});

describe("isNewer", () => {
  it.each([
    ["0.10.0", "0.9.9", true],
    ["1.0.0", "0.9.9", true],
    ["0.3.1", "0.3.1", false],
    ["0.3.0", "0.3.1", false],
  ])("%s over %s: %s", (candidate, current, newer) => {
    expect(isNewer(candidate, current)).toBe(newer);
  });
});

describe("parseRelease", () => {
  it.each([
    ["a whole sequence", "\u001B[2Jhi"],
    ["one split by Markdown", "\u001B**[2Jhi"],
    ["one split by another", "\u001B\u001B[0m[2Jhi"],
    ["a one-byte introducer", "\u009B**2Jhi"],
    ["a carriage return", "old\rhi"],
  ])("leaves no control character in the changelog: %s", (_case, change) => {
    const release = parseRelease(JSON.stringify({ version: "1.2.3", sha256: "a".repeat(64), changelog: `## 1.2.3\n* ${change}` }));
    const [version, , item] = changeLines(parseChangelog(release.changelog));
    expect(version).toBe("1.2.3");
    expect(item).toMatch(/hi$/);
    expect(item).not.toMatch(/\p{Cc}/u);
  });

  it("takes a release without a changelog", () => {
    const [sha256, version] = ["a".repeat(64), "1.2.3"];
    expect(parseRelease(JSON.stringify({ sha256, version }))).toEqual({ changelog: "", programs: {}, sha256, version });
  });

  it.each([
    ["a sign-in page", "<html>"],
    ["a version that is a path", JSON.stringify({ version: "../1.0.0", sha256: "a".repeat(64) })],
    ["no checksum", JSON.stringify({ version: "1.0.0" })],
    ["nothing", "null"],
  ])("refuses %s", (_case, json) => {
    expect(() => parseRelease(json)).toThrow("not one Branchkit can read");
  });

  it("knows the programs that have a checksum, and that older releases have none", () => {
    const [version, sha256] = ["1.0.0", "a".repeat(64)];
    expect(parseRelease(JSON.stringify({ version, sha256 })).programs).toEqual({});
    const programs = { "darwin-arm64": "b".repeat(64), "linux-arm64": "../b", "linux-x64": 1 };
    expect(parseRelease(JSON.stringify({ version, sha256, programs })).programs).toEqual({ "darwin-arm64": "b".repeat(64) });
  });
});

let releases: Releases;

beforeEach(async () => {
  releases = await startReleases("0.3.1");
  releases.publish("0.4.0", "");
});

afterEach(() => releases.close());

it("looks for no release by itself without an address, in CI and when asked not to", () => {
  expect(mayCheck()).toBe(true);
  for (const [name, value] of [
    ["CI", "true"],
    ["BRANCHKIT_NO_UPDATE_CHECK", "1"],
    ["BRANCHKIT_INSTALL_URL", "file:///x"],
    ["BRANCHKIT_INSTALL_URL", undefined],
  ] as const) {
    const before = process.env[name];
    vi.stubEnv(name, value);
    expect(mayCheck()).toBe(false);
    vi.stubEnv(name, before);
  }
});

describe("installRelease", () => {
  const files = (): string[] => readdirSync(dirname(releases.installed)).sort();

  it("replaces the installed file, reached through its link, and keeps the old one", async () => {
    process.argv[1] = join(releases.home, "branchkit");
    symlinkSync(releases.installed, process.argv[1]);

    expect(await installRelease(await fetchLatest())).toEqual({ notes: [], updated: true });

    expect(readFileSync(releases.installed, "utf8")).toBe(cliFile("0.4.0"));
    expect(readFileSync(join(dirname(releases.installed), "branchkit.previous.cjs"), "utf8")).toBe(cliFile("0.3.1"));
    expect(files()).toEqual(["branchkit.cjs", "branchkit.previous.cjs"]);
  });

  it("changes nothing when the checksum differs or the new version does not start", async () => {
    const release = await fetchLatest();
    await expect(installRelease({ ...release, sha256: "0".repeat(64) })).rejects.toThrow("did not match its checksum");
    await expect(installRelease({ ...release, version: "0.5.0" })).rejects.toThrow("answered 404");

    releases.publish("0.4.0", "", 'throw new Error("needs a newer Node")');
    await expect(installRelease(await fetchLatest())).rejects.toThrow(
      /does not start with Node v\S+ \(Node.js v\S+\) — nothing was changed$/
    );
    // It runs, and is another version than the release says.
    releases.publish("0.4.0", "", cliFile("0.3.9"));
    await expect(installRelease(await fetchLatest())).rejects.toThrow(
      `branchkit 0.4.0 does not start with Node ${process.version} (it does not say its version) — nothing was changed`
    );
    releases.publish("0.4.0", "");
    const [good, node] = [await fetchLatest(), process.execPath];
    process.execPath = join(releases.home, "gone");
    await expect(installRelease(good)).rejects.toThrow("does not start with Node");
    process.execPath = node;
    expect(readFileSync(releases.installed, "utf8")).toBe(cliFile("0.3.1"));
    expect(files()).toEqual(["branchkit.cjs"]);
  });

  it("says that the connection was lost during a download, and changes nothing", async () => {
    const release = await fetchLatest();
    releases.cutOff();
    await expect(installRelease(release)).rejects.toThrow(/^lost the connection to 127\.0\.0\.1:\d+ — nothing was changed$/);
    expect(files()).toEqual(["branchkit.cjs"]);
  });

  it("leaves a branchkit it did not install to whatever did", async () => {
    process.argv[1] = import.meta.filename;
    await expect(installRelease(await fetchLatest())).rejects.toThrow("was not installed by install.sh");
    expect(releases.requests).toEqual(["/latest/download/latest.json"]);
  });

  it("removes what a killed install or update left, once it is a day old, and nothing else", async () => {
    const folder = dirname(releases.installed);
    const DAY = 24 * 60 * 60_000;
    const leave = (name: string, inside: string[], age: number): void => {
      mkdirSync(join(folder, name));
      for (const file of inside) {
        writeFileSync(join(folder, name, file), "");
      }
      const then = new Date(Date.now() - age);
      utimesSync(join(folder, name), then, then);
    };
    leave("new-aB3dE6", ["branchkit-darwin-arm64.tar.gz", "branchkit", "LICENSES.txt"], 2 * DAY);
    leave("new.aB3dE6", ["branchkit.cjs"], 2 * DAY);
    leave("new-bUsy00", ["branchkit"], DAY / 2);
    leave("new-design", ["branchkit", "mine.txt"], 2 * DAY);
    leave("new-ideas-of-mine", [], 2 * DAY);
    leave("new-closed", [], 2 * DAY);
    chmodSync(join(folder, "new-closed"), 0);
    writeFileSync(join(folder, "new-a_file"), "");
    utimesSync(join(folder, "new-a_file"), 0, 0);

    await installRelease(await fetchLatest());
    chmodSync(join(folder, "new-closed"), 0o755);
    expect(files().filter((name) => name.startsWith("new"))).toEqual([
      "new-a_file",
      "new-bUsy00",
      ...(process.getuid?.() === 0 ? [] : ["new-closed"]),
      "new-design",
      "new-ideas-of-mine",
    ]);
  });

  it("updates the agent skill along, unless it was changed or never installed", async () => {
    const mark = join(releases.home, "mark");
    vi.stubEnv("MARK", mark);
    const body = `if (process.argv[2] === "skill") require("node:fs").writeFileSync(process.env.MARK, "installed by 0.4.0"); else console.log("0.4.0");`;
    releases.publish("0.4.0", "", body);
    installSkill(releases.home, {});
    expect(skillInstalled()).toBe(true);
    expect(await installRelease(await fetchLatest())).toEqual({ notes: ["updated the agent skill too"], updated: true });
    expect(readFileSync(mark, "utf8")).toBe("installed by 0.4.0");

    rmSync(mark);
    installSkill(releases.home, {});
    vi.stubEnv("MARK", join(releases.home, "no", "folder"));
    expect((await installRelease(await fetchLatest())).notes).toEqual([
      "the agent skill could not be updated — run `branchkit skill install`",
    ]);

    writeFileSync(skillPath(releases.home), "my own version");
    expect((await installRelease(await fetchLatest())).notes.join("")).toContain("left alone");
    expect(existsSync(mark)).toBe(false);
  });
});

describe("installRelease, with a program for this system", () => {
  const { execPath } = process;
  const inFolder = (name: string): string => join(dirname(releases.installed), name);
  const files = (): string[] => readdirSync(dirname(releases.installed)).sort();

  /** From here on this process is the installed program. */
  function becomeProgram(): void {
    rmSync(releases.installed);
    writeFileSync(inFolder("branchkit"), programFile("0.3.1"), { mode: 0o755 });
    vi.stubGlobal("__BRANCHKIT_TARGET__", `${process.platform}-${process.arch}`);
    process.execPath = inFolder("branchkit");
  }

  beforeEach(() => releases.addProgram(programFile("0.4.0")));

  afterEach(() => {
    vi.unstubAllGlobals();
    process.execPath = execPath;
  });

  it("puts the program in the place of the file for Node, and leads there from what led to that file", async () => {
    const release = await fetchLatest();
    // Of a newer version there is more to say than that.
    expect(canBecomeProgram(release)).toBe(false);
    expect(await installRelease(release)).toEqual({ notes: [expect.stringContaining("needs no Node any more")], updated: true });

    expect(files()).toEqual(["LICENSES.txt", "branchkit", "branchkit.cjs", "branchkit.previous.cjs"]);
    expect(readFileSync(inFolder("branchkit"), "utf8")).toBe(programFile("0.4.0"));
    expect(readlinkSync(releases.installed)).toBe("branchkit");
    expect(readFileSync(inFolder("branchkit.previous.cjs"), "utf8")).toBe(cliFile("0.3.1"));
    expect(releases.requests.filter((url) => url.endsWith(".cjs"))).toEqual([]);
  });

  it("stays on Node where the program does not start, and says why", async () => {
    releases.addProgram("#!/bin/sh\necho 'GLIBC_2.17 not found' >&2\nexit 1\n");
    expect(await installRelease(await fetchLatest())).toEqual({
      notes: [expect.stringMatching(/does not start here \(GLIBC_2\.17 not found\)/)],
      updated: true,
    });

    expect(files()).toEqual(["branchkit.cjs", "branchkit.previous.cjs", "program-failed"]);
    expect(readFileSync(releases.installed, "utf8")).toBe(cliFile("0.4.0"));
  });

  it("leaves the file for Node alone when the program of the same version does not start, and does not try that again", async () => {
    releases.publish("0.3.1", "");
    releases.addProgram("#!/bin/sh\nexit 1\n");
    const release = await fetchLatest();
    expect(canBecomeProgram(release)).toBe(true);
    expect(await installRelease(release)).toEqual({ notes: [expect.stringContaining("does not start here")], updated: false });

    expect(files()).toEqual(["branchkit.cjs", "program-failed"]);
    expect(releases.requests.filter((url) => url.endsWith(".cjs"))).toEqual([]);
    expect(canBecomeProgram(release)).toBe(false);
    // Another version can be one that starts.
    writeFileSync(inFolder("program-failed"), "0.3.0");
    expect(canBecomeProgram(release)).toBe(true);
  });

  it("keeps the old file when two updates run at the same time", async () => {
    const release = await fetchLatest();
    await Promise.all([installRelease(release), installRelease(release)]);

    expect(readFileSync(inFolder("branchkit.previous.cjs"), "utf8")).toBe(cliFile("0.3.1"));
    expect(readFileSync(releases.installed, "utf8")).toBe(programFile("0.4.0"));
  });

  it("keeps the old program when two updates run at the same time", async () => {
    becomeProgram();
    const release = await fetchLatest();
    await Promise.all([installRelease(release), installRelease(release)]);

    expect(files()).toEqual(["LICENSES.txt", "branchkit", "branchkit.previous"]);
    expect(readFileSync(inFolder("branchkit"), "utf8")).toBe(programFile("0.4.0"));
    expect(readFileSync(inFolder("branchkit.previous"), "utf8")).toBe(programFile("0.3.1"));
  });

  it("leaves no download behind when it is stopped", async () => {
    const release = await fetchLatest();
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
      process.listeners("exit").at(-1)?.call(process, 0);
      throw new Error(`exit ${code}`);
    });
    const before = process.listeners("SIGINT");
    releases.hang(true);
    void installRelease(release).catch(() => {});
    await vi.waitFor(() => expect(files()).toContainEqual(expect.stringMatching(/^new-/)));

    const stop = process.listeners("SIGINT").find((listener) => !before.includes(listener));
    expect(() => stop?.("SIGINT")).toThrow("exit 130");
    expect(files()).toEqual(["branchkit.cjs"]);
    exit.mockRestore();
  });

  it("is the one for ARM on a Mac that has it, also from a Node for Intel", () => {
    const { arch } = process;
    const restore = pretendPlatform("darwin");
    try {
      Object.defineProperty(process, "arch", { value: "x64" });
      // What a Mac calls its processor in Rosetta.
      cpuModel.name = "VirtualApple @ 2.50GHz";
      expect(systemName()).toBe("darwin-arm64");
      cpuModel.name = "Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz";
      expect(systemName()).toBe("darwin-x64");
    } finally {
      restore();
      Object.defineProperty(process, "arch", { value: arch });
      cpuModel.name = "";
    }
  });

  it.each([
    ["x64", "/lib64/ld-linux-x86-64.so.2"],
    ["arm64", "/lib/ld-linux-aarch64.so.1"],
  ])("is only for a Linux with glibc: on %s that has %s", async (arch, file) => {
    releases.publish("0.3.1", "");
    releases.addProgram("", `linux-${arch}`);
    const release = await fetchLatest();
    const own = process.arch;
    const restore = pretendPlatform("linux");
    try {
      Object.defineProperty(process, "arch", { value: arch });
      loader.file = "/lib/ld-musl.so.1";
      expect(canBecomeProgram(release)).toBe(false);
      loader.file = file;
      expect(canBecomeProgram(release)).toBe(true);
    } finally {
      loader.file = null;
      Object.defineProperty(process, "arch", { value: own });
      restore();
    }
  });

  it("replaces a program by a newer one, and keeps the old one", async () => {
    becomeProgram();
    const release = await fetchLatest();
    expect(canBecomeProgram(release)).toBe(false);
    expect(await installRelease(release)).toEqual({ notes: [], updated: true });

    expect(files()).toEqual(["LICENSES.txt", "branchkit", "branchkit.previous"]);
    expect(readFileSync(inFolder("branchkit"), "utf8")).toBe(programFile("0.4.0"));
    expect(readFileSync(inFolder("branchkit.previous"), "utf8")).toBe(programFile("0.3.1"));
  });

  it("changes nothing when the new program is damaged, does not start or is not there", async () => {
    becomeProgram();
    const release = await fetchLatest();
    const damaged = Object.fromEntries(Object.keys(release.programs).map((system) => [system, "0".repeat(64)]));
    await expect(installRelease({ ...release, programs: damaged })).rejects.toThrow("did not match its checksum");
    await expect(installRelease({ ...release, programs: {} })).rejects.toThrow("no program for this system");
    releases.addProgram("#!/bin/sh\nexit 1\n");
    await expect(installRelease(await fetchLatest())).rejects.toThrow("does not start (it does not say its version)");

    expect(files()).toEqual(["branchkit"]);
    expect(readFileSync(inFolder("branchkit"), "utf8")).toBe(programFile("0.3.1"));
  });

  it("leaves a program it did not install to whatever did", async () => {
    becomeProgram();
    process.execPath = execPath;
    await expect(installRelease(await fetchLatest())).rejects.toThrow(`this branchkit (${execPath}) was not installed by install.sh`);
  });
});

it("a build from source refuses to update, in words", async () => {
  vi.stubEnv("BRANCHKIT_INSTALL_URL", undefined);
  await expect(fetchLatest()).rejects.toThrow("built from source");
});

it("says which server it could not reach", async () => {
  vi.stubEnv("BRANCHKIT_INSTALL_URL", "http://127.0.0.1:1");
  await expect(fetchLatest()).rejects.toThrow("could not reach 127.0.0.1:1 — nothing was changed");
});

it("a released build knows its version, its skill, its changelog and where new ones come from", async () => {
  const released = async (...argv: string[]): Promise<string> => {
    vi.resetModules();
    const { invoke } = await import("./testing/documented-cli");
    return (await invoke(argv)).out;
  };
  vi.doUnmock("./version");
  // As scripts/bundle.mjs puts them in.
  vi.stubGlobal("__BRANCHKIT_CHANGELOG__", "## 0.3.1\n\n### Bug Fixes\n\n* what the bundle says");
  vi.stubGlobal("__BRANCHKIT_RELEASES_URL__", process.env.BRANCHKIT_INSTALL_URL);
  vi.stubGlobal("__BRANCHKIT_SKILL__", "the skill in the bundle");
  vi.stubGlobal("__BRANCHKIT_VERSION__", "0.3.1");
  vi.stubEnv("BRANCHKIT_INSTALL_URL", undefined);
  try {
    expect(await released("--version")).toBe("0.3.1");
    expect(await released("skill")).toBe("the skill in the bundle");
    expect(await released("changelog")).toContain("- what the bundle says");
    expect(await released("update", "--check")).toContain("branchkit 0.4.0 is available, this is 0.3.1");
    // Another address wins from the one inside.
    vi.stubEnv("BRANCHKIT_INSTALL_URL", "http://127.0.0.1:1");
    await expect(fetchLatest()).rejects.toThrow("could not reach 127.0.0.1:1");
  } finally {
    vi.unstubAllGlobals();
  }
});
