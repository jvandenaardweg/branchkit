import { afterEach, describe, expect, it, vi } from "vitest";

import { ownChangelog, type VersionChanges } from "../changelog";
import { invoke } from "../testing/documented-cli";

const [newest] = ownChangelog();

vi.mock("../version", () => ({ VERSION: "0.2.0" }));

afterEach(() => vi.unstubAllGlobals());

const cli = (...argv: string[]) => invoke(argv);
const versionsOf = (json: string): string[] => (JSON.parse(json) as { changes: VersionChanges[] }).changes.map(({ version }) => version);

describe("branchkit changelog", () => {
  it("shows this version, without a connection", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("no connection")));

    const { code, out } = await cli("changelog");
    expect({ code, versions: out.match(/^\d+\.\d+\.\d+ .*/gm) }).toEqual({ code: 0, versions: [`${newest.version} (${newest.date})`] });
    expect(JSON.parse((await cli("changelog", "--json")).out)).toEqual({ from: null, to: "0.2.0", changes: [newest] });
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

  it("refuses what is no version", async () => {
    const { code, err, out } = await cli("changelog", "yesterday");
    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toContain("give a version, e.g. 0.1.1");
  });
});
