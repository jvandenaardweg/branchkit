import type { MigrationAdapter, RefTreeReader } from "@branchkit/core/adapters/adapter";
import { beforeEach, describe, expect, it, vi } from "vitest";

const gitMocks = vi.hoisted(() => ({
  defaultBranchRef: vi.fn(),
  findMainBranch: vi.fn(),
  lastFetchAt: vi.fn(),
  listTreeDirectories: vi.fn(),
  readTreeFile: vi.fn(),
}));
vi.mock("./git", () => gitMocks);
const identity = vi.hoisted(() => ({ readWorktreeIdentity: vi.fn() }));
vi.mock("./worktree-link", () => identity);

import { promoteRequest, resolveOriginMigrations } from "./origin-migrations";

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
  gitMocks.findMainBranch.mockReset();
  identity.readWorktreeIdentity.mockReset().mockResolvedValue({ token: null });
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

  it("reads the main branch too while the primary checkout is on a branch with a database of its own", async () => {
    gitMocks.defaultBranchRef.mockResolvedValue("origin/main");
    gitMocks.findMainBranch.mockResolvedValue({ name: "main", ref: "refs/heads/main" });
    const listMigrationsOnRef = (_reader: RefTreeReader, _repoDir: string, ref: string): Promise<string[]> =>
      Promise.resolve(ref === "refs/heads/main" ? ["m1"] : ["m1", "m2"]);
    identity.readWorktreeIdentity.mockResolvedValue({ token: "br_a" });

    expect(await resolveOriginMigrations(adapter({ listMigrationsOnRef }), "/main")).toMatchObject({
      mainBranch: { migrations: ["m1"], name: "main" },
      migrations: ["m1", "m2"],
    });
    // Not known, or not to be read: then nothing counts as merged.
    gitMocks.findMainBranch.mockResolvedValue(null);
    expect(await resolveOriginMigrations(adapter({ listMigrationsOnRef }), "/main")).toMatchObject({
      mainBranch: { migrations: [], name: "main" },
    });
    gitMocks.findMainBranch.mockResolvedValue({ name: "trunk", ref: "refs/heads/trunk" });
    const failing = adapter({ listMigrationsOnRef: () => Promise.reject(new Error("git exploded")) });
    expect(await resolveOriginMigrations(failing, "/main")).toMatchObject({
      mainBranch: { migrations: [], name: "trunk" },
      migrations: null,
    });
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

it("gives the promote guard all there is to judge by", async () => {
  const mainBranch = { migrations: ["m1"], name: "main" };
  const resolve = () => Promise.resolve({ defaultBranch: "origin/main", lastFetchedAt: 1, mainBranch, migrations: ["m1", "m2"] });

  expect(await promoteRequest(adapter(), "/main", { source: "app_dev_a", worktreePath: "/wt" }, resolve)).toEqual({
    defaultBranch: "origin/main",
    mainBranch,
    mainWorktreePath: "/main",
    originMigrations: ["m1", "m2"],
    source: "app_dev_a",
    worktreePath: "/wt",
  });
  gitMocks.defaultBranchRef.mockResolvedValue(null);
  gitMocks.lastFetchAt.mockResolvedValue(null);
  expect(await promoteRequest(adapter(), "/main", { source: "app_dev_a", worktreePath: "/wt" })).toMatchObject({ originMigrations: null });
});
