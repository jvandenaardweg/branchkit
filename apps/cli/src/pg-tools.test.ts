import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parsePgMajor, toolDirsByMajor, toolsIssue } from "./pg-tools";

function toolDir(root: string, name: string, tools = ["pg_dump", "pg_restore"]): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const tool of tools) {
    writeFileSync(join(dir, tool), "");
    chmodSync(join(dir, tool), 0o755);
  }
  return dir;
}

describe("parsePgMajor", () => {
  it("reads the major from --version output", () => {
    expect(parsePgMajor("pg_dump (PostgreSQL) 18.4 (Homebrew)")).toBe(18);
    expect(parsePgMajor("pg_dump (PostgreSQL) 16.15")).toBe(16);
    expect(parsePgMajor("nonsense")).toBeNull();
  });
});

describe("toolDirsByMajor", () => {
  it("keeps every installed major so an older server still gets its own tools", () => {
    const root = mkdtempSync(join(tmpdir(), "bk-pgtools-"));
    const path18 = toolDir(root, "homebrew-bin");
    const keg16 = toolDir(root, "postgresql@16");
    const keg18 = toolDir(root, "postgresql@18");
    const dumpOnly = toolDir(root, "postgresql@15", ["pg_dump"]);
    const majors: Record<string, number> = { [path18]: 18, [keg16]: 16, [keg18]: 18, [dumpOnly]: 15 };

    const found = toolDirsByMajor([path18, keg16, keg18, dumpOnly, join(root, "missing")], (pgDump) => majors[join(pgDump, "..")] ?? null);

    // PATH wins its major; the keg-only v16 is still offered; a dir without pg_restore is skipped.
    expect([...found.entries()].sort()).toEqual([
      [16, keg16],
      [18, path18],
    ]);
  });
});

describe("toolsIssue", () => {
  it("accepts tools of the server's major, or newer ones from 17 on", () => {
    expect(toolsIssue([16, 18], 16, true)).toBeNull();
    expect(toolsIssue([18, 19], 18, true)).toBeNull();
    expect(toolsIssue([19], 17, true)).toBeNull();
    expect(toolsIssue([18], null, true)).toBeNull();
  });

  it("flags newer-than-16 tools on an older server, and tools older than the server", () => {
    expect(toolsIssue([18, 19], 16, true)).toMatchObject({ install: "brew install postgresql@16", installed: [18, 19], serverMajor: 16 });
    expect(toolsIssue([18, 19], 16, true)?.message).toMatch(/only 18, 19 found, and newer tools can't restore into a Postgres 16 server/);
    expect(toolsIssue([16], 18, false)).toMatchObject({ install: null, serverMajor: 18 });
    expect(toolsIssue([], 16, true)?.message).toMatch(/none found/);
  });
});
