import type { MigrationAdapter, RefTreeReader } from "@branchkit/core/adapters/adapter";
import { beforeEach, describe, expect, it, vi } from "vitest";

const gitMocks = vi.hoisted(() => ({
  defaultBranchRef: vi.fn(),
  lastFetchAt: vi.fn(),
  listTreeDirectories: vi.fn(),
  readTreeFile: vi.fn(),
}));
vi.mock("./git", () => gitMocks);

import { resolveOriginMigrations } from "./origin-migrations";

function adapter(overrides: Partial<MigrationAdapter> = {}): MigrationAdapter {
  return {
    guardsPromote: true,
    migrateCommand: null,
    migrationsRelativePath: null,
    listAppliedMigrations: () => Promise.resolve(null),
    listMigrationsOnRef: () => Promise.resolve([]),
    listOnDiskMigrations: () => Promise.resolve([]),
    hasMigrationsSource: () => Promise.resolve(true),
    migrationsDir: () => null,
    readMigrationSql: () => Promise.resolve(null),
    ...overrides,
  };
}

beforeEach(() => {
  gitMocks.defaultBranchRef.mockReset();
  gitMocks.lastFetchAt.mockReset();
});

describe("resolveOriginMigrations", () => {
  it("reads the default branch's migrations through the adapter with git's own readers", async () => {
    gitMocks.defaultBranchRef.mockResolvedValue("origin/main");
    gitMocks.lastFetchAt.mockResolvedValue(1_752_800_000_000);
    const listMigrationsOnRef = vi.fn((_reader: RefTreeReader, _repoDir: string, _ref: string) =>
      Promise.resolve(["20260101_init", "20260630_feature"])
    );

    const result = await resolveOriginMigrations(adapter({ listMigrationsOnRef }), "/main");

    expect(result).toEqual({
      defaultBranch: "origin/main",
      lastFetchedAt: 1_752_800_000_000,
      migrations: ["20260101_init", "20260630_feature"],
    });
    expect(listMigrationsOnRef).toHaveBeenCalledWith(
      { listTreeDirectories: gitMocks.listTreeDirectories, readTreeFile: gitMocks.readTreeFile },
      "/main",
      "origin/main"
    );
  });

  it("skips git entirely for an adapter that does not guard promote", async () => {
    const result = await resolveOriginMigrations(adapter({ guardsPromote: false }), "/main");

    expect(result).toEqual({ defaultBranch: null, lastFetchedAt: null, migrations: null });
    expect(gitMocks.defaultBranchRef).not.toHaveBeenCalled();
  });

  it("keeps the fetch age but no migrations when origin/HEAD is unresolvable", async () => {
    gitMocks.defaultBranchRef.mockResolvedValue(null);
    gitMocks.lastFetchAt.mockResolvedValue(1_752_800_000_000);

    expect(await resolveOriginMigrations(adapter(), "/main")).toEqual({
      defaultBranch: null,
      lastFetchedAt: 1_752_800_000_000,
      migrations: null,
    });
  });

  it("degrades to all-null on any failure instead of throwing", async () => {
    gitMocks.defaultBranchRef.mockResolvedValue("origin/main");
    gitMocks.lastFetchAt.mockResolvedValue(null);

    const result = await resolveOriginMigrations(
      adapter({ listMigrationsOnRef: () => Promise.reject(new Error("git exploded")) }),
      "/main"
    );

    expect(result).toEqual({ defaultBranch: null, lastFetchedAt: null, migrations: null });
  });
});
