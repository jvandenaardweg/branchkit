import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { pgPlatformArchDir } from "../main/pg-tool-runner";
import { pgRootDirForCli } from "./pg-root";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("pgRootDirForCli", () => {
  it("honors the PG_WORKTREES_PG_DIR override above everything", () => {
    vi.stubEnv("PG_WORKTREES_PG_DIR", "/custom/pg");
    expect(pgRootDirForCli("/anything/cli/pg-worktrees.cjs")).toBe("/custom/pg");
  });

  it("resolves the packaged layout: pg/<platform>-<arch> as a sibling of the cli directory", async () => {
    const resources = await mkdtemp(join(tmpdir(), "pgwt-pg-root-"));
    await mkdir(join(resources, "cli"));
    await mkdir(join(resources, "pg", pgPlatformArchDir()), { recursive: true });
    await writeFile(join(resources, "cli", "pg-worktrees.cjs"), "");

    expect(pgRootDirForCli(join(resources, "cli", "pg-worktrees.cjs"))).toBe(join(resources, "pg", pgPlatformArchDir()));
  });

  it("falls back to the dev checkout's resources/pg/<platform>-<arch> when no sibling exists", () => {
    const selfPath = "/repo/apps/desktop/src/cli/index.ts";
    expect(pgRootDirForCli(selfPath)).toBe(resolve("/repo/apps/desktop/resources/pg", pgPlatformArchDir()));
  });

  it("defaults the self path to process.argv[1] when none is passed", () => {
    vi.stubEnv("PG_WORKTREES_PG_DIR", "/default/pg");
    expect(pgRootDirForCli()).toBe("/default/pg");
  });

  it("tolerates a missing process.argv[1]", () => {
    const original = process.argv;
    process.argv = ["node"];
    try {
      vi.stubEnv("PG_WORKTREES_PG_DIR", "/default/pg");
      expect(pgRootDirForCli()).toBe("/default/pg");
    } finally {
      process.argv = original;
    }
  });
});
