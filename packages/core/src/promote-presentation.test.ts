import { describe, expect, it } from "vitest";
import {
  blockingMigrationCount,
  collationStatus,
  detectCollationMismatch,
  type MigrationStatus,
  migrationPillLabel,
  promoteSafety,
  snapshotDriftStatus,
  type WorktreeVerdictInput,
  worktreeVerdict,
} from "./promote-presentation";

function status(overrides: Partial<MigrationStatus>): MigrationStatus {
  return { ahead: [], behind: [], pending: [], promotable: true, state: "in_sync", guarded: true, ...overrides };
}

/** Defaults to the healthy case: reachable, DB exists, in sync with base, no collisions. */
function input(overrides: Partial<WorktreeVerdictInput> = {}): WorktreeVerdictInput {
  return { baseCollationMismatch: null, dbExists: true, migrations: status({}), reachable: true, slugCollisionBranches: [], ...overrides };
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

describe("worktreeVerdict", () => {
  // One case per row of the single-slot precedence table.
  it("row 1 — unreachable is muted with promote disallowed", () => {
    expect(worktreeVerdict(input({ reachable: false }))).toMatchObject({
      headline: "Postgres unreachable",
      tone: "muted",
      promoteAllowed: false,
    });
  });

  it("row 2 — no database is muted with promote disallowed", () => {
    expect(worktreeVerdict(input({ dbExists: false }))).toMatchObject({
      headline: "No database",
      tone: "muted",
      promoteAllowed: false,
    });
  });

  it("row 3 — ahead of main is red, lists the ahead migrations, blocks promote", () => {
    expect(worktreeVerdict(input({ migrations: status({ state: "ahead", ahead: ["m1", "m2"] }) }))).toMatchObject({
      headline: "2 migrations ahead of main",
      migrations: ["m1", "m2"],
      tone: "red",
      promoteAllowed: false,
    });
  });

  it("row 4 — behind main is red, lists the behind migrations, blocks promote", () => {
    expect(worktreeVerdict(input({ migrations: status({ state: "behind", behind: ["m1"] }) }))).toMatchObject({
      headline: "1 migration behind main",
      migrations: ["m1"],
      tone: "red",
      promoteAllowed: false,
    });
  });

  it("row 5 — pending is amber, lists the pending migrations, blocks promote", () => {
    expect(worktreeVerdict(input({ migrations: status({ state: "pending", pending: ["m1", "m2"] }) }))).toMatchObject({
      headline: "2 pending migrations",
      migrations: ["m1", "m2"],
      tone: "amber",
      promoteAllowed: false,
    });
  });

  it("row 6 — guarded but unknown status is muted and blocks promote", () => {
    expect(worktreeVerdict(input({ migrations: status({ state: "unknown" }) }))).toMatchObject({
      headline: "Migration status unknown",
      tone: "muted",
      promoteAllowed: false,
    });
  });

  it("row 7 — slug collision is amber, names the branches, still allows promote", () => {
    const verdict = worktreeVerdict(input({ slugCollisionBranches: ["feat/a", "feat/b"] }));
    expect(verdict).toMatchObject({ headline: "Slug collision", tone: "amber", promoteAllowed: true });
    expect(verdict.explanation).toContain('"feat/a", "feat/b"');
  });

  it("row 8 — base collation mismatch is amber and blocks promote", () => {
    expect(worktreeVerdict(input({ baseCollationMismatch: { recorded: "2.36", actual: "2.41" } }))).toMatchObject({
      headline: "Base needs collation repair",
      tone: "amber",
      promoteAllowed: false,
    });
  });

  it("row 9 — no adapter is muted but still allows promote", () => {
    expect(worktreeVerdict(input({ migrations: status({ state: "unknown", guarded: false }) }))).toMatchObject({
      headline: "Migrations not tracked",
      tone: "muted",
      promoteAllowed: true,
    });
  });

  it("row 10 — healthy is green, explanation-free, promote allowed", () => {
    expect(worktreeVerdict(input())).toMatchObject({
      headline: "In sync with base",
      tone: "green",
      promoteAllowed: true,
      explanation: null,
    });
  });

  // Precedence: single slot, first match wins.
  it("unreachable beats every other signal", () => {
    expect(
      worktreeVerdict(
        input({
          reachable: false,
          migrations: status({ state: "ahead", ahead: ["m1"] }),
          slugCollisionBranches: ["x"],
          baseCollationMismatch: { recorded: "2.36", actual: "2.41" },
        })
      ).headline
    ).toBe("Postgres unreachable");
  });

  it("ahead beats pending", () => {
    expect(worktreeVerdict(input({ migrations: status({ state: "ahead", ahead: ["a"], pending: ["p"] }) }))).toMatchObject({
      headline: "1 migration ahead of main",
      migrations: ["a"],
    });
  });

  it("a promote blocker beats slug collision", () => {
    expect(
      worktreeVerdict(input({ migrations: status({ state: "pending", pending: ["p"] }), slugCollisionBranches: ["x"] }))
    ).toMatchObject({ headline: "1 pending migration", tone: "amber" });
  });

  it("migrations beat base collation", () => {
    expect(
      worktreeVerdict(
        input({ migrations: status({ state: "pending", pending: ["p"] }), baseCollationMismatch: { recorded: "2.36", actual: "2.41" } })
      ).headline
    ).toBe("1 pending migration");
  });

  it("a slug collision shows on an otherwise-healthy DB", () => {
    expect(worktreeVerdict(input({ slugCollisionBranches: ["x"] }))).toMatchObject({ headline: "Slug collision", promoteAllowed: true });
  });

  it("an unguarded but otherwise-healthy DB is muted, not green", () => {
    expect(worktreeVerdict(input({ migrations: status({ state: "unknown", guarded: false }) })).tone).toBe("muted");
  });
});
