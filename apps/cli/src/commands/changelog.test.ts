import { stripVTControlCharacters } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ownChangelog, type VersionChanges } from "../changelog";
import { invoke } from "../testing/documented-cli";
import { type Releases, startReleases } from "../testing/releases";

const [newest] = ownChangelog();

const running = vi.hoisted(() => ({ version: "0.2.0" }));

vi.mock("../version", () => ({
  get VERSION() {
    return running.version;
  },
}));

let releases: Releases;

beforeEach(async () => {
  running.version = "0.2.0";
  releases = await startReleases("0.2.0");
});

afterEach(() => releases.close());

const cli = (...argv: string[]) => invoke(argv);
const versionsOf = (json: string): string[] => (JSON.parse(json) as { changes: VersionChanges[] }).changes.map(({ version }) => version);

describe("branchkit changelog", () => {
  it("shows this version, without a connection", async () => {
    const { code, out } = await cli("changelog");

    expect({ code, versions: out.match(/^\d+\.\d+\.\d+ .*/gm) }).toEqual({ code: 0, versions: [`${newest.version} (${newest.date})`] });
    expect(JSON.parse((await cli("changelog", "--json")).out)).toEqual({ from: null, to: "0.2.0", changes: [newest] });
    expect(releases.requests).toEqual([]);
  });

  it("shows what the last update brought, also in the versions it skipped, until the next one", async () => {
    running.version = "0.1.0";
    await cli("skill");
    running.version = "0.2.0";

    for (const _time of ["first", "second"]) {
      const { out } = await cli("changelog", "--json");

      expect(JSON.parse(out)).toMatchObject({ from: "0.1.0", to: "0.2.0" });
      expect(versionsOf(out).slice(-2)).toEqual(["0.2.0", "0.1.1"]);
    }

    // That was no update of a copy that runs from source.
    vi.stubEnv("BRANCHKIT_NO_UPDATE_CHECK", "1");
    running.version = "dev";
    expect(JSON.parse((await cli("changelog", "--json")).out)).toEqual({ from: null, to: "dev", changes: [newest] });
    vi.stubEnv("BRANCHKIT_NO_UPDATE_CHECK", undefined);

    // Back to an older one: that brought nothing.
    running.version = "0.1.1";
    expect(JSON.parse((await cli("changelog", "--json")).out)).toMatchObject({ from: null, to: "0.1.1" });
  });

  it("shows every version after the one that is named", async () => {
    const { out } = await cli("changelog", "0.1.0", "--json");

    expect(JSON.parse(out)).toMatchObject({ from: "0.1.0", to: "0.2.0" });
    expect(versionsOf(out).slice(-2)).toEqual(["0.2.0", "0.1.1"]);
    // As a tag has it.
    expect((await cli("changelog", "v0.1.0", "--json")).out).toBe(out);
    expect((await cli("changelog", "0.1.0")).out).toContain("\n0.1.1 (2026-12-22)\nBug Fixes:\n- make the install script shorter");
  });

  it("says so when nothing came after it", async () => {
    expect(await cli("changelog", "99.0.0")).toEqual({
      code: 0,
      err: "",
      out: "nothing changed since 99.0.0: this is branchkit 0.2.0",
    });

    expect(JSON.parse((await cli("changelog", "99.0.0", "--json")).out)).toEqual({ from: "99.0.0", to: "0.2.0", changes: [] });
  });

  it("lays it out for a person at a terminal, and gives a script and an agent plain lines", async () => {
    const plain = (await cli("changelog", "0.1.0")).out;
    const atTerminal = async (columns: number, color = false) => (await invoke(["changelog", "0.1.0"], { color, columns })).out;

    for (const columns of [80, 50]) {
      const [out, colored] = [await atTerminal(columns), await atTerminal(columns, true)];

      expect(out).toMatch(/^! Breaking in \d/);
      expect(out).toContain("\n0.1.1  2026-12-22\n  Fixed (1)\n  - make the install script shorter");
      expect(Math.max(...out.split("\n").map((line) => line.length))).toBeLessThanOrEqual(columns);
      expect(colored).toContain("\u001B[");
      expect(stripVTControlCharacters(colored)).toBe(out);
    }

    vi.stubEnv("CLAUDECODE", "1");
    expect(await atTerminal(80, true)).toBe(plain);
    expect(plain).toMatch(/^Breaking changes:\n- /);
  });
});
