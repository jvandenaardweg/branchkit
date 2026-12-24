import { describe, expect, it } from "vitest";

import {
  aheadIsFullyMergedUpstream,
  blockingMigrationCount,
  collationStatus,
  detectCollationMismatch,
  fetchAgeLabel,
  mainCheckoutDriftStatus,
  type MigrationStatus,
  migrationPillLabel,
  migrationSqlSummary,
  migrationSummaryLine,
  promoteSafety,
  severityTone,
  snapshotDriftStatus,
  unmergedMigrationsWarning,
  type WorktreeVerdictInput,
  worktreeVerdict,
} from "./promote-presentation";

function status(overrides: Partial<MigrationStatus>): MigrationStatus {
  return {
    ahead: [],
    aheadMergedUpstream: [],
    behind: [],
    behindOrigin: [],
    pending: [],
    promotable: true,
    state: "in_sync",
    guarded: true,
    ...overrides,
  };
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

  it("advises a pull when every ahead migration is already on origin", () => {
    expect(promoteSafety(status({ state: "ahead", ahead: ["m2"], aheadMergedUpstream: ["m2"] }), true)).toMatchObject({
      label: "1 merged upstream",
      safe: false,
      tone: "red",
    });
  });

  it("keeps the merge advice when only some ahead migrations are on origin", () => {
    expect(promoteSafety(status({ state: "ahead", ahead: ["m2", "m3"], aheadMergedUpstream: ["m2"] }), true)).toMatchObject({
      label: "2 ahead",
      safe: false,
    });
  });

  it("blocks when the main checkout is behind origin", () => {
    expect(promoteSafety(status({ state: "behind_origin", behindOrigin: ["m2"] }), true)).toMatchObject({
      label: "1 behind origin",
      safe: false,
      tone: "red",
    });
  });
});

describe("migrationPillLabel", () => {
  it("distinguishes no-database from no-adapter in the default (unknown) state", () => {
    expect(migrationPillLabel(status({ state: "unknown", guarded: true })).text).toBe("no database");
    expect(migrationPillLabel(status({ state: "unknown", guarded: false })).text).toBe("no adapter");
  });

  it("labels each blocking state, splitting glyph from text", () => {
    expect(migrationPillLabel(status({ state: "pending", pending: ["a"] }))).toMatchObject({ glyph: "⚠", text: "1 pending" });
    expect(migrationPillLabel(status({ state: "behind", behind: ["a"] }))).toMatchObject({ glyph: "▼", text: "1 missing" });
    expect(migrationPillLabel(status({ state: "ahead", ahead: ["a"] }))).toMatchObject({ glyph: "▲", text: "1 not on main" });
    expect(migrationPillLabel(status({ state: "behind_origin", behindOrigin: ["a"] }))).toMatchObject({
      glyph: "▼",
      text: "1 behind origin",
    });
    expect(migrationPillLabel(status({ state: "ahead", ahead: ["a"], aheadMergedUpstream: ["a"] }))).toMatchObject({
      glyph: "▲",
      text: "1 merged upstream",
    });
  });
});

describe("severityTone", () => {
  it("maps each severity to its tone", () => {
    expect(severityTone("destructive")).toBe("red");
    expect(severityTone("warn")).toBe("amber");
    expect(severityTone("info")).toBe("muted");
  });
});

describe("migrationSqlSummary", () => {
  it("is muted + unknown for null counts", () => {
    expect(migrationSqlSummary(null)).toMatchObject({ known: false, tone: "muted" });
    for (const counts of [
      { destructive: 0, total: 3, warn: 0 },
      { destructive: 0, total: 4, warn: 1 },
      { destructive: 2, total: 5, warn: 1 },
    ]) {
      expect(migrationSqlSummary(counts).known).toBe(true);
    }
  });

  it("is muted + known for zero statements", () => {
    expect(migrationSqlSummary({ destructive: 0, total: 0, warn: 0 })).toMatchObject({ known: true, short: "no changes", tone: "muted" });
  });

  it("is green when every statement is info", () => {
    expect(migrationSqlSummary({ destructive: 0, total: 3, warn: 0 })).toMatchObject({ short: "3 statements", tone: "green" });
  });

  it("is amber when there is a warning but nothing destructive", () => {
    expect(migrationSqlSummary({ destructive: 0, total: 4, warn: 1 })).toMatchObject({ short: "1 warning", tone: "amber" });
  });

  it("is red when anything is destructive", () => {
    expect(migrationSqlSummary({ destructive: 2, total: 5, warn: 1 })).toMatchObject({ short: "2 destructive", tone: "red" });
  });

  it("accepts a full diff (reads its counts)", () => {
    expect(migrationSqlSummary({ counts: { destructive: 1, total: 1, warn: 0 }, migrations: [] })).toMatchObject({ tone: "red" });
  });
});

describe("migrationSummaryLine", () => {
  it("is muted when untracked or unknown", () => {
    expect(migrationSummaryLine(status({ guarded: false, state: "unknown" }))).toMatchObject({
      text: "migrations not tracked",
      tone: "muted",
    });
    expect(migrationSummaryLine(status({ state: "unknown" }))).toMatchObject({ text: "migration status unknown", tone: "muted" });
  });

  it("is green in sync", () => {
    expect(migrationSummaryLine(status({}))).toEqual({ text: "in sync", tone: "green" });
  });

  it("joins nonzero sets ahead → behind → pending, red when a promote is blocked", () => {
    expect(migrationSummaryLine(status({ state: "ahead", ahead: ["a", "b"], pending: ["p"] }))).toEqual({
      text: "2 not on main · 1 pending",
      tone: "red",
    });
  });

  it("is amber for pending only", () => {
    expect(migrationSummaryLine(status({ state: "pending", pending: ["p"] }))).toEqual({ text: "1 pending", tone: "amber" });
  });

  it("includes behind-origin and merged-upstream parts, red when blocked", () => {
    expect(migrationSummaryLine(status({ state: "behind_origin", behindOrigin: ["m1", "m2"], pending: ["p"] }))).toEqual({
      text: "2 behind origin · 1 pending",
      tone: "red",
    });
    expect(migrationSummaryLine(status({ state: "ahead", ahead: ["a"], aheadMergedUpstream: ["a"] }))).toEqual({
      text: "1 merged upstream",
      tone: "red",
    });
  });
});

describe("snapshotDriftStatus", () => {
  const stale = { changedRows: 42, snapshotAt: null, state: "stale" as const };

  it("reports base's newer data when the schema is in sync, or unknown (no adapter)", () => {
    const expected = {
      inSync: false,
      known: true,
      short: "base has newer data",
      summary: "base has newer data (~42 rows written since the snapshot)",
      tone: "amber",
    };
    expect(snapshotDriftStatus({ ahead: 0, behind: 0 }, stale)).toEqual(expected);
    expect(snapshotDriftStatus(null, stale)).toEqual(expected);
  });

  it("lets schema drift outrank newer data, and ignores fresh or unknown data", () => {
    expect(snapshotDriftStatus(null, { ...stale, changedRows: 1 }).summary).toContain("(~1 row written since");
    expect(snapshotDriftStatus({ ahead: 0, behind: 2 }, stale).short).toBe("2 behind base");
    expect(snapshotDriftStatus({ ahead: 0, behind: 0 }, { changedRows: null, snapshotAt: null, state: "fresh" }).inSync).toBe(true);
    expect(snapshotDriftStatus({ ahead: 0, behind: 0 }, { changedRows: null, snapshotAt: null, state: "unknown" }).inSync).toBe(true);
  });

  it("is unknown for null drift", () => {
    expect(snapshotDriftStatus(null)).toMatchObject({ known: false, inSync: false, tone: "muted" });
    expect(snapshotDriftStatus({ ahead: 0, behind: 0 })).toMatchObject({ known: true });
  });

  it("is in sync at zero drift", () => {
    expect(snapshotDriftStatus({ ahead: 0, behind: 0 })).toMatchObject({ inSync: true, tone: "green" });
  });

  it("reports diverged, behind, and ahead", () => {
    expect(snapshotDriftStatus({ ahead: 2, behind: 1 }).short).toBe("diverged");
    expect(snapshotDriftStatus({ ahead: 0, behind: 3 }).short).toBe("3 behind base");
    expect(snapshotDriftStatus({ ahead: 2, behind: 0 }).short).toBe("2 ahead · stale");
    for (const drift of [
      { ahead: 2, behind: 1 },
      { ahead: 0, behind: 3 },
      { ahead: 2, behind: 0 },
    ]) {
      expect(snapshotDriftStatus(drift)).toMatchObject({ inSync: false, known: true, tone: "amber" });
    }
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
  it("prefers ahead, then behind, then behind-origin, then pending", () => {
    expect(blockingMigrationCount(status({ ahead: ["a", "b"], behind: ["c"], pending: ["d"] }))).toBe(2);
    expect(blockingMigrationCount(status({ behind: ["c"], pending: ["d", "e"] }))).toBe(1);
    expect(blockingMigrationCount(status({ behindOrigin: ["c", "d", "e"], pending: ["d"] }))).toBe(3);
    expect(blockingMigrationCount(status({ pending: ["d", "e"] }))).toBe(2);
    expect(blockingMigrationCount(status({}))).toBe(0);
  });
});

describe("unmergedMigrationsWarning", () => {
  it("is null when there is nothing ahead (in sync, behind, or pending only)", () => {
    expect(unmergedMigrationsWarning(status({}))).toBeNull();
    expect(unmergedMigrationsWarning(status({ state: "behind", behind: ["m1"] }))).toBeNull();
    expect(unmergedMigrationsWarning(status({ state: "pending", pending: ["m1"] }))).toBeNull();
  });

  it("is null when the project is unguarded, even with an ahead set", () => {
    expect(unmergedMigrationsWarning(status({ guarded: false, state: "ahead", ahead: ["m1"] }))).toBeNull();
  });

  it("warns with singular copy for one ahead migration", () => {
    expect(unmergedMigrationsWarning(status({ state: "ahead", ahead: ["m1"] }))).toEqual({
      count: 1,
      text: "1 migration applied here isn't on main yet — its applied state will be discarded, though the migration file stays on disk.",
    });
  });

  it("warns with plural copy for several ahead migrations", () => {
    expect(unmergedMigrationsWarning(status({ state: "ahead", ahead: ["m1", "m2", "m3"] }))).toEqual({
      count: 3,
      text: "3 migrations applied here aren't on main yet — their applied state will be discarded, though the migration files stay on disk.",
    });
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

  it("row 3 (merged upstream) — advises a pull when origin already has every ahead migration", () => {
    const verdict = worktreeVerdict(input({ migrations: status({ state: "ahead", ahead: ["m1"], aheadMergedUpstream: ["m1"] }) }));
    expect(verdict).toMatchObject({
      headline: "1 migration merged upstream",
      migrations: ["m1"],
      tone: "red",
      promoteAllowed: false,
    });
    expect(verdict.explanation).toContain("pull the main checkout");
  });

  it("row 4b — behind origin is red, lists the origin migrations, blocks promote", () => {
    const verdict = worktreeVerdict(input({ migrations: status({ state: "behind_origin", behindOrigin: ["m9"] }) }));
    expect(verdict).toMatchObject({
      headline: "1 migration behind origin",
      migrations: ["m9"],
      tone: "red",
      promoteAllowed: false,
    });
    expect(verdict.explanation).toContain("pull main");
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

describe("migrationPillLabel/summary extra branches", () => {
  it("labels the in-sync state", () => {
    expect(migrationPillLabel(status({ state: "in_sync" }))).toMatchObject({ glyph: "✓", text: "in sync" });
  });

  it("includes the behind set in the summary line", () => {
    expect(migrationSummaryLine(status({ state: "behind", behind: ["a", "b"] }))).toEqual({ text: "2 missing", tone: "red" });
  });
});

describe("mainCheckoutDriftStatus", () => {
  it("is unknown when origin state could not be resolved", () => {
    expect(mainCheckoutDriftStatus(null)).toMatchObject({ known: false, pullNeeded: false, tone: "muted" });
  });

  it("asks for a pull when origin has migrations the checkout lacks", () => {
    expect(mainCheckoutDriftStatus({ localOnly: [], originOnly: ["m1", "m2"] })).toEqual({
      known: true,
      label: "main checkout 2 migrations behind origin — pull main",
      pullNeeded: true,
      tone: "amber",
    });
  });

  it("appends the local-only count when both directions drift", () => {
    expect(mainCheckoutDriftStatus({ localOnly: ["l1"], originOnly: ["m1"] }).label).toBe(
      "main checkout 1 migration behind origin — pull main · 1 not on origin"
    );
  });

  it("is muted-informational for local-only drift and green when matching", () => {
    expect(mainCheckoutDriftStatus({ localOnly: ["l1"], originOnly: [] })).toMatchObject({
      label: "1 migration on main not on origin",
      pullNeeded: false,
      tone: "muted",
    });
    expect(mainCheckoutDriftStatus({ localOnly: [], originOnly: [] })).toMatchObject({
      label: "main checkout matches origin",
      tone: "green",
    });
  });
});

describe("aheadIsFullyMergedUpstream", () => {
  it("is only when there are some, and all of them are on origin", () => {
    expect(aheadIsFullyMergedUpstream(status({}))).toBe(false);
    expect(aheadIsFullyMergedUpstream(status({ ahead: ["a", "b"], aheadMergedUpstream: ["a"] }))).toBe(false);
    expect(aheadIsFullyMergedUpstream(status({ ahead: ["a"], aheadMergedUpstream: ["a"] }))).toBe(true);
  });
});

describe("fetchAgeLabel", () => {
  const now = 1_800_000_000_000;

  it("is null when the repo was never fetched", () => {
    expect(fetchAgeLabel(null, now)).toBeNull();
  });

  it("formats minutes, hours, and days", () => {
    expect(fetchAgeLabel(now - 30_000, now)).toBe("last fetch just now");
    expect(fetchAgeLabel(now + 30_000, now)).toBe("last fetch just now");
    expect(fetchAgeLabel(now - 59_999, now)).toBe("last fetch just now");
    expect(fetchAgeLabel(now - 60_000, now)).toBe("last fetch 1m ago");
    expect(fetchAgeLabel(now - 60 * 60_000, now)).toBe("last fetch 1h ago");
    expect(fetchAgeLabel(now - 24 * 3_600_000, now)).toBe("last fetch 1d ago");
    expect(fetchAgeLabel(now - 5 * 60_000, now)).toBe("last fetch 5m ago");
    expect(fetchAgeLabel(now - 3 * 3_600_000, now)).toBe("last fetch 3h ago");
    expect(fetchAgeLabel(now - 49 * 3_600_000, now)).toBe("last fetch 2d ago");
  });
});
