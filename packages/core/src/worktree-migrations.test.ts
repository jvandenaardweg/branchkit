import { describe, expect, it } from "vitest";

import { NoneAdapter } from "./adapters/none";
import { FakePg } from "./testing/fake-pg";
import {
  assessMigrationStatus,
  basePendingMigrations,
  mainCheckoutDrift,
  missingFrom,
  readMigrationStatus,
  snapshotDrift,
} from "./worktree-migrations";

describe("basePendingMigrations", () => {
  it("returns default-branch migrations not yet applied in base", () => {
    expect(basePendingMigrations(["20260101_init"], ["20260101_init", "20260630_feature"])).toEqual(["20260630_feature"]);
  });

  it("returns empty when base has every default-branch migration applied", () => {
    expect(basePendingMigrations(["20260101_init", "20260630_feature"], ["20260101_init", "20260630_feature"])).toEqual([]);
  });

  it("returns empty (not everything pending) when the history table is unreadable", () => {
    expect(basePendingMigrations(null, ["20260101_init", "20260630_feature"])).toEqual([]);
  });
});

describe("missingFrom", () => {
  it("returns migrations applied in base but missing from snapshot", () => {
    expect(missingFrom(["20260101_init"], ["20260101_init", "20260630_feature"])).toEqual(["20260630_feature"]);
  });

  it("returns empty when snapshot has every base migration", () => {
    expect(missingFrom(["20260101_init"], ["20260101_init"])).toEqual([]);
  });

  it("returns empty when snapshot is ahead of base", () => {
    expect(missingFrom(["20260101_init", "20260630_extra"], ["20260101_init"])).toEqual([]);
  });
});

describe("assessMigrationStatus", () => {
  it("blocks promote when applied migrations are missing from main checkout", () => {
    const result = assessMigrationStatus({
      applied: ["20260101_init", "20260630_feature"],
      dbExists: true,
      mainOnDisk: ["20260101_init"],
      worktreeOnDisk: ["20260101_init", "20260630_feature"],
    });

    expect(result.ahead).toEqual(["20260630_feature"]);
    expect(result.promotable).toBe(false);
    expect(result.state).toBe("ahead");
  });

  it("blocks promote when worktree has pending migrations", () => {
    const result = assessMigrationStatus({
      applied: ["20260101_init"],
      dbExists: true,
      mainOnDisk: ["20260101_init", "20260630_pending"],
      worktreeOnDisk: ["20260101_init", "20260630_pending"],
    });

    expect(result.pending).toEqual(["20260630_pending"]);
    expect(result.promotable).toBe(false);
    expect(result.state).toBe("pending");
  });

  it("blocks promote when main has a migration missing from this worktree entirely", () => {
    // Branched off main before M3 landed: M3 is on main's disk but neither applied
    // here nor present as a file in this worktree — db:migrate:apply can't fix it.
    const result = assessMigrationStatus({
      applied: ["20260101_init"],
      dbExists: true,
      mainOnDisk: ["20260101_init", "20260615_m3"],
      worktreeOnDisk: ["20260101_init"],
    });

    expect(result.behind).toEqual(["20260615_m3"]);
    expect(result.ahead).toEqual([]);
    expect(result.pending).toEqual([]);
    expect(result.promotable).toBe(false);
    expect(result.state).toBe("behind");
  });

  it("does not double-count a migration as behind when it's already reported as pending", () => {
    const result = assessMigrationStatus({
      applied: ["20260101_init"],
      dbExists: true,
      mainOnDisk: ["20260101_init", "20260630_pending"],
      worktreeOnDisk: ["20260101_init", "20260630_pending"],
    });

    expect(result.behind).toEqual([]);
    expect(result.pending).toEqual(["20260630_pending"]);
    expect(result.state).toBe("pending");
  });

  it("allows promote when applied matches main and nothing is pending", () => {
    const result = assessMigrationStatus({
      applied: ["20260101_init"],
      dbExists: true,
      mainOnDisk: ["20260101_init"],
      worktreeOnDisk: ["20260101_init"],
    });

    expect(result.promotable).toBe(true);
    expect(result.state).toBe("in_sync");
  });

  it("returns unknown when database does not exist", () => {
    const result = assessMigrationStatus({
      applied: null,
      dbExists: false,
      mainOnDisk: [],
      worktreeOnDisk: [],
    });

    expect(result.promotable).toBe(false);
    expect(result.state).toBe("unknown");
  });
});

describe("assessMigrationStatus unknown", () => {
  it("is unknown and not promotable when the applied history is unreadable (null)", () => {
    const result = assessMigrationStatus({ applied: null, dbExists: true, mainOnDisk: ["m1"], worktreeOnDisk: ["m1"] });
    expect(result.state).toBe("unknown");
    expect(result.promotable).toBe(false);
  });
});

describe("assessMigrationStatus with originMigrations", () => {
  it("is identical to the origin-unaware assessment when originMigrations is omitted", () => {
    const args = {
      applied: ["20260101_init", "20260630_feature"],
      dbExists: true,
      mainOnDisk: ["20260101_init"],
      worktreeOnDisk: ["20260101_init", "20260630_feature"],
    };
    const result = assessMigrationStatus(args);

    expect(result).toEqual({ ...assessMigrationStatus({ ...args, originMigrations: [] }), aheadMergedUpstream: [], behindOrigin: [] });
    expect(result.aheadMergedUpstream).toEqual([]);
    expect(result.behindOrigin).toEqual([]);
  });

  it("marks ahead migrations that origin already has as merged upstream", () => {
    // The branch was merged to origin's main; the local main checkout just hasn't pulled.
    const result = assessMigrationStatus({
      applied: ["20260101_init", "20260630_feature"],
      dbExists: true,
      mainOnDisk: ["20260101_init"],
      originMigrations: ["20260101_init", "20260630_feature"],
      worktreeOnDisk: ["20260101_init", "20260630_feature"],
    });

    expect(result.ahead).toEqual(["20260630_feature"]);
    expect(result.aheadMergedUpstream).toEqual(["20260630_feature"]);
    expect(result.state).toBe("ahead");
    expect(result.promotable).toBe(false);
  });

  it("blocks promote when origin has a migration missing everywhere locally", () => {
    // Someone else merged M3 to origin's main; the local main checkout is stale.
    const result = assessMigrationStatus({
      applied: ["20260101_init"],
      dbExists: true,
      mainOnDisk: ["20260101_init"],
      originMigrations: ["20260101_init", "20260615_m3"],
      worktreeOnDisk: ["20260101_init"],
    });

    expect(result.behindOrigin).toEqual(["20260615_m3"]);
    expect(result.behind).toEqual([]);
    expect(result.state).toBe("behind_origin");
    expect(result.promotable).toBe(false);
  });

  it("does not report behindOrigin when the migration is applied, on main's disk, or on the worktree's disk", () => {
    const result = assessMigrationStatus({
      applied: ["20260101_applied"],
      dbExists: true,
      mainOnDisk: ["20260102_on_main"],
      originMigrations: ["20260101_applied", "20260102_on_main", "20260103_on_worktree"],
      worktreeOnDisk: ["20260101_applied", "20260103_on_worktree"],
    });

    expect(result.behindOrigin).toEqual([]);
  });

  it("ranks behind_origin below behind but above pending", () => {
    const behindResult = assessMigrationStatus({
      applied: ["m1"],
      dbExists: true,
      mainOnDisk: ["m1", "m2"],
      originMigrations: ["m1", "m2", "m3"],
      worktreeOnDisk: ["m1"],
    });
    expect(behindResult.state).toBe("behind");

    const behindOriginResult = assessMigrationStatus({
      applied: ["m1"],
      dbExists: true,
      mainOnDisk: ["m1"],
      originMigrations: ["m1", "m3"],
      worktreeOnDisk: ["m1", "m4"],
    });
    expect(behindOriginResult.state).toBe("behind_origin");
    expect(behindOriginResult.pending).toEqual(["m4"]);
  });
});

describe("mainCheckoutDrift", () => {
  it("splits names into origin-only (stale checkout) and local-only (unpushed)", () => {
    expect(mainCheckoutDrift(["m1", "m2_local"], ["m1", "m3_origin"])).toEqual({
      localOnly: ["m2_local"],
      originOnly: ["m3_origin"],
    });
  });

  it("is empty in both directions when the checkout matches origin", () => {
    expect(mainCheckoutDrift(["m1"], ["m1"])).toEqual({ localOnly: [], originOnly: [] });
  });
});

describe("readMigrationStatus", () => {
  const onDisk: Record<string, string[]> = { "/main": ["m1", "m2"], "/wt": ["m1", "m2"] };
  const read: Array<[string, readonly string[] | undefined]> = [];
  const migrations = Object.assign(new NoneAdapter(), {
    listAppliedMigrations: (_connector: unknown, database: string, dirs?: readonly string[]) => {
      read.push([database, dirs]);
      return Promise.resolve(["m1", "m2"]);
    },
    listOnDiskMigrations: (dir: string) => Promise.resolve(onDisk[dir] ?? []),
  });
  const ports = { connector: new FakePg(), migrations };

  it("judges a worktree's database by the main checkout and origin", async () => {
    expect(await readMigrationStatus(ports, "db", "/wt", { mainWorktreePath: "/main" })).toMatchObject({ state: "in_sync" });
    expect(read.pop()).toEqual(["db", ["/wt", "/main"]]);
    const origin = { mainWorktreePath: "/main", originMigrations: ["m1", "m2", "m3"] };
    expect(await readMigrationStatus(ports, "db", "/wt", origin)).toMatchObject({ behindOrigin: ["m3"], state: "behind_origin" });
  });

  it("goes by the main branch instead of the main checkout's files, when that is given", async () => {
    const reference = { mainBranch: { migrations: ["m1"], name: "main" }, mainOnDisk: ["m1", "m2"], mainWorktreePath: "/main" };
    expect(await readMigrationStatus(ports, "db", "/wt", reference)).toMatchObject({ ahead: ["m2"], state: "ahead" });
    expect(await readMigrationStatus(ports, "db", "/wt", { ...reference, mainBranch: null })).toMatchObject({ state: "in_sync" });
  });

  it("knows nothing without a database, and has nothing to go by without a main checkout", async () => {
    read.length = 0;
    expect(await readMigrationStatus(ports, null, "/wt", { mainWorktreePath: "/main" })).toMatchObject({ state: "unknown" });
    expect(read).toEqual([]);
    expect(await readMigrationStatus(ports, "db", "/wt", { mainWorktreePath: null })).toMatchObject({ ahead: ["m1", "m2"] });
    expect(read).toEqual([["db", ["/wt"]]]);
  });
});

it("counts how far the snapshot is from base, each way", () => {
  expect(snapshotDrift(["m1", "m2", "m3"], ["m1", "x"])).toEqual({ ahead: 1, behind: 2 });
});
