import { describe, expect, it } from "vitest";

import { assessMigrationStatus, basePendingMigrations, migrationsBehind } from "./worktree-migrations";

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

describe("migrationsBehind", () => {
  it("returns migrations applied in base but missing from snapshot", () => {
    expect(migrationsBehind(["20260101_init", "20260630_feature"], ["20260101_init"])).toEqual(["20260630_feature"]);
  });

  it("returns empty when snapshot has every base migration", () => {
    expect(migrationsBehind(["20260101_init"], ["20260101_init"])).toEqual([]);
  });

  it("returns empty when snapshot is ahead of base", () => {
    expect(migrationsBehind(["20260101_init"], ["20260101_init", "20260630_extra"])).toEqual([]);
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
