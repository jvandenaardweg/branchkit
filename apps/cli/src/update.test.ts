import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseChangelog } from "./changelog";
import { changeLines } from "./output/changelog-lines";
import { installSkill, skillInstalled, skillPath } from "./skill";
import { cliFile, type Releases, startReleases } from "./testing/releases";
import { fetchLatest, installRelease, isNewer, mayCheck, parseRelease } from "./update";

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

  it.each([
    ["a sign-in page", "<html>"],
    ["a version that is a path", JSON.stringify({ version: "../1.0.0", sha256: "a".repeat(64) })],
    ["no checksum", JSON.stringify({ version: "1.0.0" })],
    ["nothing", "null"],
  ])("refuses %s", (_case, json) => {
    expect(() => parseRelease(json)).toThrow("not one Branchkit can read");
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

    expect(await installRelease(await fetchLatest())).toEqual([]);

    expect(readFileSync(releases.installed, "utf8")).toBe(cliFile("0.4.0"));
    expect(readFileSync(join(dirname(releases.installed), "branchkit.previous.cjs"), "utf8")).toBe(cliFile("0.3.1"));
    expect(files()).toEqual(["branchkit.cjs", "branchkit.previous.cjs"]);
  });

  it("changes nothing when the checksum differs or the new version does not start", async () => {
    const release = await fetchLatest();
    await expect(installRelease({ ...release, sha256: "0".repeat(64) })).rejects.toThrow("did not match its checksum");
    await expect(installRelease({ ...release, version: "0.5.0" })).rejects.toThrow("answered 404");

    releases.publish("0.4.0", "", 'throw new Error("needs a newer Node")');
    await expect(installRelease(await fetchLatest())).rejects.toThrow("does not start with Node");
    expect(readFileSync(releases.installed, "utf8")).toBe(cliFile("0.3.1"));
    expect(files()).toEqual(["branchkit.cjs"]);
  });

  it("leaves a branchkit it did not install to whatever did", async () => {
    process.argv[1] = import.meta.filename;
    await expect(installRelease(await fetchLatest())).rejects.toThrow("was not installed by install.sh");
    expect(releases.requests).toEqual(["/latest/download/latest.json"]);
  });

  it("updates the agent skill along, unless it was changed or never installed", async () => {
    const mark = join(releases.home, "mark");
    vi.stubEnv("MARK", mark);
    const body = `if (process.argv[2] === "skill") require("node:fs").writeFileSync(process.env.MARK, "installed by 0.4.0"); else console.log("0.4.0");`;
    releases.publish("0.4.0", "", body);
    installSkill(releases.home, {});
    expect(skillInstalled()).toBe(true);
    expect(await installRelease(await fetchLatest())).toEqual(["updated the agent skill too"]);
    expect(readFileSync(mark, "utf8")).toBe("installed by 0.4.0");

    rmSync(mark);
    writeFileSync(skillPath(releases.home), "my own version");
    expect((await installRelease(await fetchLatest())).join("")).toContain("left alone");
    expect(existsSync(mark)).toBe(false);
  });
});

it("a build from source refuses to update, in words", async () => {
  vi.stubEnv("BRANCHKIT_INSTALL_URL", undefined);
  await expect(fetchLatest()).rejects.toThrow("built from source");
});
