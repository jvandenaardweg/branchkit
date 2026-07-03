import { describe, expect, it } from "vitest";
import {
  blockingMigrationCount,
  collationStatus,
  detectCollationMismatch,
  type MigrationStatus,
  migrationPillLabel,
  promoteSafety,
  snapshotDriftStatus,
} from "./promote-presentation";

function status(overrides: Partial<MigrationStatus>): MigrationStatus {
  return { ahead: [], behind: [], pending: [], promotable: true, state: "in_sync", guarded: true, ...overrides };
}

describe("promoteSafety", () => {
  it("reports no database when the DB does not exist", () => {
    expect(promoteSafety(status({}), false)).toMatchObject({ label: "no database", safe: false, tone: "muted" });
  });

  it("allows but flags promote as unverified when there is no migration guard", () => {
    expect(promoteSafety(status({ guarded: false }), true)).toMatchObject({ label: "unverified", safe: true, tone: "amber" });
  });

  it("refuses when migration status is unknown", () => {
    expect(promoteSafety(status({ state: "unknown" }), true)).toMatchObject({ label: "unknown", safe: false, tone: "muted" });
  });

  it("blocks when ahead of main", () => {
    expect(promoteSafety(status({ state: "ahead", ahead: ["m2"] }), true)).toMatchObject({ label: "1 ahead", safe: false, tone: "red" });
  });

  it("blocks when behind main", () => {
    expect(promoteSafety(status({ state: "behind", behind: ["m2"] }), true)).toMatchObject({
      label: "1 missing",
      safe: false,
      tone: "red",
    });
  });

  it("blocks when pending on disk", () => {
    expect(promoteSafety(status({ state: "pending", pending: ["m2"] }), true)).toMatchObject({
      label: "1 pending",
      safe: false,
      tone: "amber",
    });
  });

  it("is ready when in sync with main", () => {
    expect(promoteSafety(status({}), true)).toMatchObject({ label: "ready", safe: true, tone: "green" });
  });
});

describe("migrationPillLabel", () => {
  it("distinguishes no-database from no-adapter in the default (unknown) state", () => {
    expect(migrationPillLabel(status({ state: "unknown", guarded: true })).text).toBe("no database");
    expect(migrationPillLabel(status({ state: "unknown", guarded: false })).text).toBe("no adapter");
  });

  it("labels each blocking state", () => {
    expect(migrationPillLabel(status({ state: "pending", pending: ["a"] })).text).toBe("⚠ 1 pending");
    expect(migrationPillLabel(status({ state: "behind", behind: ["a"] })).text).toBe("▼ 1 missing");
    expect(migrationPillLabel(status({ state: "ahead", ahead: ["a"] })).text).toBe("▲ 1 not on main");
  });
});

describe("snapshotDriftStatus", () => {
  it("is unknown for null drift", () => {
    expect(snapshotDriftStatus(null)).toMatchObject({ known: false, inSync: false, tone: "muted" });
  });

  it("is in sync at zero drift", () => {
    expect(snapshotDriftStatus({ ahead: 0, behind: 0 })).toMatchObject({ inSync: true, tone: "green" });
  });

  it("reports diverged, behind, and ahead", () => {
    expect(snapshotDriftStatus({ ahead: 2, behind: 1 }).short).toBe("diverged");
    expect(snapshotDriftStatus({ ahead: 0, behind: 3 }).short).toBe("3 behind base");
    expect(snapshotDriftStatus({ ahead: 2, behind: 0 }).short).toBe("2 ahead · stale");
  });
});

describe("collationStatus", () => {
  it("is null when there is no mismatch", () => {
    expect(collationStatus(null)).toBeNull();
  });

  it("labels a mismatch amber with recorded → actual", () => {
    expect(collationStatus({ recorded: "2.36", actual: "2.41" })).toEqual({ label: "2.36 → 2.41", tone: "amber" });
  });
});

describe("detectCollationMismatch", () => {
  it("returns null when either version is unknown (PG < 15 reports nulls)", () => {
    expect(detectCollationMismatch(null, null)).toBeNull();
    expect(detectCollationMismatch("2.36", null)).toBeNull();
    expect(detectCollationMismatch(null, "2.41")).toBeNull();
  });

  it("returns null when both versions are known and equal", () => {
    expect(detectCollationMismatch("2.36", "2.36")).toBeNull();
  });

  it("returns recorded/actual when both are known and differ", () => {
    expect(detectCollationMismatch("2.36", "2.41")).toEqual({ recorded: "2.36", actual: "2.41" });
  });
});

describe("blockingMigrationCount", () => {
  it("prefers ahead, then behind, then pending", () => {
    expect(blockingMigrationCount(status({ ahead: ["a", "b"], behind: ["c"], pending: ["d"] }))).toBe(2);
    expect(blockingMigrationCount(status({ behind: ["c"], pending: ["d", "e"] }))).toBe(1);
    expect(blockingMigrationCount(status({ pending: ["d", "e"] }))).toBe(2);
    expect(blockingMigrationCount(status({}))).toBe(0);
  });
});
