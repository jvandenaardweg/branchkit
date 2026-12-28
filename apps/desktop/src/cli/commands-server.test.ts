import { describe, expect, it } from "vitest";

import { runBackup, runBackupDrop, runBackupList, runBackupRestore, runOrphans, runRefresh, runSweep } from "./commands-server";
import { collectPrint, fakeDeps, seedServer, seedWorktreeDb } from "./testing";

const THEIRS = { message: "made for a worktree of another clone: /theirs", reason: "clone" } as const;
const LEFT_OVER = { app_wt_gone: null, app_wt_pinned: null, app_wt_theirs: THEIRS };

describe("runRefresh", () => {
  it("rebuilds the snapshot from base via dump/restore and stamps snapshotAt", async () => {
    const { deps, pg } = fakeDeps();

    pg.dbs.add("app_dev");
    const { print, lines } = collectPrint();

    await runRefresh({ json: false }, deps, print);

    expect(pg.dumps).toEqual([{ from: "app_dev", to: "app_snap_next" }]);
    expect(pg.comments.get("app_snap")).toHaveProperty("snapshotAt");
    expect(lines).toEqual(["snapshot ready: app_snap"]);
  });

  it("refuses without the bundled pg tools, before any context work", async () => {
    const { deps, calls } = fakeDeps({ pgTools: false });

    await expect(runRefresh({ json: false }, deps, () => {})).rejects.toThrow(/bundled Postgres tools/);
    expect(calls).toEqual([]);
  });

  it("emits JSON with --json", async () => {
    const { deps, pg } = fakeDeps();

    pg.dbs.add("app_dev");
    const { print, lines } = collectPrint();

    await runRefresh({ json: true }, deps, print);
    expect(JSON.parse(lines[0])).toEqual({ snapshot: "app_snap" });
  });
});

describe("runBackup", () => {
  it("copies base to a timestamped backup and prints ONLY the name on stdout", async () => {
    const { deps, pg } = fakeDeps();

    pg.dbs.add("app_dev");
    const { print, lines } = collectPrint();

    await runBackup({ json: false }, deps, print);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^app_dev_bak_\d{14}$/);
    // Copied beside that name, which it only gets once it is complete.
    expect(pg.dumps).toEqual([{ from: "app_dev", to: "app_snap_next_bak" }]);
    expect([...pg.dbs]).toEqual(["app_dev", lines[0]]);
  });

  it("refuses without the bundled pg tools and emits JSON with --json", async () => {
    const gated = fakeDeps({ pgTools: false });

    await expect(runBackup({ json: false }, gated.deps, () => {})).rejects.toThrow(/bundled Postgres tools/);

    const { deps, pg } = fakeDeps();

    pg.dbs.add("app_dev");
    const { print, lines } = collectPrint();

    await runBackup({ json: true }, deps, print);
    expect(JSON.parse(lines[0])).toEqual({ backup: expect.stringMatching(/^app_dev_bak_\d{14}$/) });
  });
});

describe("runBackupList", () => {
  it("lists only backup databases, newest first, with parsed timestamps", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    seedWorktreeDb(pg); // a clone — must not appear
    pg.dbs.add("app_dev_bak_20260101000000");
    pg.dbs.add("app_dev_bak_20260301120000");
    const { print, lines } = collectPrint();

    await runBackupList({ json: false }, deps, print);

    expect(lines).toEqual([
      "app_dev_bak_20260301120000  (2026-03-01T12:00:00.000Z)",
      "app_dev_bak_20260101000000  (2026-01-01T00:00:00.000Z)",
    ]);
  });

  it("prints an empty message, and emits JSON rows with --json", async () => {
    const empty = fakeDeps();

    seedServer(empty.pg);
    const emptyOut = collectPrint();

    await runBackupList({ json: false }, empty.deps, emptyOut.print);
    expect(emptyOut.lines).toEqual(["no backup databases found."]);

    const { deps, pg } = fakeDeps();

    seedServer(pg);
    pg.dbs.add("app_dev_bak_20260101000000");
    const { print, lines } = collectPrint();

    await runBackupList({ json: true }, deps, print);
    expect(JSON.parse(lines[0])).toEqual([{ createdAt: "2026-01-01T00:00:00.000Z", name: "app_dev_bak_20260101000000" }]);
  });
});

describe("runBackupDrop", () => {
  it("drops a backup and refuses non-backup names (core guard)", async () => {
    const { deps, pg } = fakeDeps();

    seedServer(pg);
    pg.dbs.add("app_dev_bak_20260101000000");
    const { print, lines } = collectPrint();

    await runBackupDrop({ json: false, name: "app_dev_bak_20260101000000", yes: false }, deps, print);
    expect(pg.dbs.has("app_dev_bak_20260101000000")).toBe(false);
    expect(lines).toEqual(["dropped backup app_dev_bak_20260101000000"]);

    await expect(runBackupDrop({ json: false, name: "app_wt_feature_foo", yes: true }, deps, () => {})).rejects.toThrow(
      /not a backup database/
    );

    await expect(runBackupDrop({ json: false, name: "app_dev", yes: true }, deps, () => {})).rejects.toThrow(/not a backup database/);
  });

  it("confirms before dropping and leaves the backup on decline", async () => {
    const { deps, pg, calls } = fakeDeps({ confirmAnswer: false });

    seedServer(pg);
    pg.dbs.add("app_dev_bak_20260101000000");
    const { print, lines } = collectPrint();

    await runBackupDrop({ json: false, name: "app_dev_bak_20260101000000", yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining('DROPS the backup database "app_dev_bak_20260101000000"'), false]);
    expect(pg.dbs.has("app_dev_bak_20260101000000")).toBe(true);
    expect(lines).toEqual([]); // "aborted." goes to stderr, never stdout
  });
});

describe("runBackupRestore", () => {
  it("confirms, restores over base + snapshot via TEMPLATE only, and preserves the old base", async () => {
    const { deps, pg, calls } = fakeDeps();

    seedServer(pg);
    pg.dbs.add("app_dev_bak_20260101000000");
    pg.applied.set("app_dev", ["m1", "m2"]);
    pg.applied.set("app_dev_bak_20260101000000", ["m1"]);
    const { print, lines } = collectPrint();

    await runBackupRestore({ json: false, name: "app_dev_bak_20260101000000", yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining("OVERWRITES app_dev and app_snap"), false]);
    expect(pg.dumps).toEqual([]); // TEMPLATE clones only — no pg tools needed
    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    expect(lines).toEqual(["restored app_dev_bak_20260101000000 over app_dev"]);
  });

  it("aborts on decline, and emits JSON with --json", async () => {
    const declined = fakeDeps({ confirmAnswer: false });

    seedServer(declined.pg);
    declined.pg.dbs.add("app_dev_bak_20260101000000");
    const aborted = collectPrint();

    await runBackupRestore({ json: false, name: "app_dev_bak_20260101000000", yes: false }, declined.deps, aborted.print);
    expect(aborted.lines).toEqual([]); // "aborted." goes to stderr, never stdout
    expect(declined.pg.applied.get("app_dev")).toBeUndefined(); // untouched

    const { deps, pg } = fakeDeps();

    seedServer(pg);
    pg.dbs.add("app_dev_bak_20260101000000");
    const { print, lines } = collectPrint();

    await runBackupRestore({ json: true, name: "app_dev_bak_20260101000000", yes: true }, deps, print);
    expect(JSON.parse(lines[0])).toEqual({ restored: "app_dev_bak_20260101000000" });
  });
});

describe("runOrphans", () => {
  it("lists only unclaimed worktree databases, tagging protected ones", async () => {
    const { deps, pg } = fakeDeps({ leftOver: LEFT_OVER });

    seedServer(pg);
    seedWorktreeDb(pg, "app_wt_feature_foo"); // claimed by live /wt
    seedWorktreeDb(pg, "app_wt_gone");
    seedWorktreeDb(pg, "app_wt_pinned");
    pg.comments.set("app_wt_pinned", { protectedAt: "2026-01-01T00:00:00.000Z" });
    seedWorktreeDb(pg, "app_wt_theirs");
    const { print, lines } = collectPrint();

    await runOrphans({ json: false }, deps, print);

    expect(lines).toEqual(["app_wt_gone", "app_wt_pinned  (protected)", `left alone: app_wt_theirs  (${THEIRS.message})`]);
  });

  it("prints an empty message, and emits JSON rows with --json", async () => {
    const none = fakeDeps({ leftOver: LEFT_OVER });

    seedServer(none.pg);
    const emptyOut = collectPrint();

    await runOrphans({ json: false }, none.deps, emptyOut.print);
    expect(emptyOut.lines).toEqual(["no orphaned databases found."]);

    const { deps, pg } = fakeDeps({ leftOver: LEFT_OVER });

    seedServer(pg);
    seedWorktreeDb(pg, "app_wt_gone");
    const { print, lines } = collectPrint();

    await runOrphans({ json: true }, deps, print);
    expect(JSON.parse(lines[0])).toEqual([{ name: "app_wt_gone", protected: false }]);
  });
});

describe("runSweep", () => {
  it("lists the orphans, confirms, drops unprotected ones, and skips pinned ones", async () => {
    const { deps, pg, calls } = fakeDeps({ leftOver: LEFT_OVER });

    seedServer(pg);
    seedWorktreeDb(pg, "app_wt_feature_foo"); // claimed — untouched
    seedWorktreeDb(pg, "app_wt_gone");
    seedWorktreeDb(pg, "app_wt_pinned");
    pg.comments.set("app_wt_pinned", { protectedAt: "2026-01-01T00:00:00.000Z" });
    seedWorktreeDb(pg, "app_wt_theirs");
    const { print, lines } = collectPrint();

    await runSweep({ json: false, yes: false }, deps, print);

    expect(calls).toContainEqual(["confirm", expect.stringContaining("DROPS 2 orphaned database(s)"), false]);
    expect(pg.dbs.has("app_wt_gone")).toBe(false);
    expect(pg.dbs.has("app_wt_pinned")).toBe(true);
    expect(pg.dbs.has("app_wt_feature_foo")).toBe(true);
    expect(pg.dbs.has("app_wt_theirs")).toBe(true);
    expect(lines).toContain("app_wt_gone");
    expect(lines).toContain("swept 1 orphaned database(s), skipped 1 protected");
  });

  it("keeps a database that was taken into use while the question was open", async () => {
    const leftOver: Record<string, null> = { app_wt_gone: null, app_wt_old: null };
    const { deps, pg } = fakeDeps({ leftOver });

    seedServer(pg);
    seedWorktreeDb(pg, "app_wt_gone");
    seedWorktreeDb(pg, "app_wt_old");

    deps.confirm = () => {
      delete leftOver.app_wt_gone;

      return Promise.resolve(true);
    };

    await runSweep({ json: false, yes: false }, deps, () => {});

    expect(pg.dbs.has("app_wt_gone")).toBe(true);
    expect(pg.dbs.has("app_wt_old")).toBe(false);
  });

  it("no-ops cleanly with no orphans, aborts on decline, and emits JSON with --json", async () => {
    const none = fakeDeps({ leftOver: LEFT_OVER });

    seedServer(none.pg);
    const emptyOut = collectPrint();

    await runSweep({ json: false, yes: false }, none.deps, emptyOut.print);
    expect(emptyOut.lines).toEqual(["no orphaned databases found."]);

    const declined = fakeDeps({ confirmAnswer: false, leftOver: LEFT_OVER });

    seedServer(declined.pg);
    seedWorktreeDb(declined.pg, "app_wt_gone");
    const aborted = collectPrint();

    await runSweep({ json: false, yes: false }, declined.deps, aborted.print);
    expect(aborted.lines).not.toContain("aborted.");
    expect(declined.pg.dbs.has("app_wt_gone")).toBe(true);

    const { deps, pg } = fakeDeps({ leftOver: LEFT_OVER });

    seedServer(pg);
    seedWorktreeDb(pg, "app_wt_gone");
    const { print, lines } = collectPrint();

    await runSweep({ json: true, yes: true }, deps, print);
    expect(JSON.parse(lines[0])).toEqual({ dropped: ["app_wt_gone"], skipped: [] });
  });
});

describe("json edge paths", () => {
  it("backup drop emits JSON and sweep emits empty JSON when nothing is orphaned", async () => {
    const dropCase = fakeDeps();

    seedServer(dropCase.pg);
    dropCase.pg.dbs.add("app_dev_bak_20260101000000");
    const dropOut = collectPrint();

    await runBackupDrop({ json: true, name: "app_dev_bak_20260101000000", yes: true }, dropCase.deps, dropOut.print);
    expect(JSON.parse(dropOut.lines[0])).toEqual({ dropped: "app_dev_bak_20260101000000" });

    const sweepCase = fakeDeps({ leftOver: LEFT_OVER });

    seedServer(sweepCase.pg);
    const sweepOut = collectPrint();

    await runSweep({ json: true, yes: true }, sweepCase.deps, sweepOut.print);
    expect(JSON.parse(sweepOut.lines[0])).toEqual({ dropped: [], skipped: [] });
  });
});
