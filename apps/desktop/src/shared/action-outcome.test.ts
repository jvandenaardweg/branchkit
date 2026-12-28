import { describe, expect, it } from "vitest";

import { notificationFor } from "./action-outcome";

describe("notificationFor", () => {
  it("messages promote on both outcomes", () => {
    expect(notificationFor("promote", 0)).toEqual({
      title: "Promote complete",
      body: "The worktree database is now the base. The previous base was saved as a backup (see the base node's Backups).",
    });

    expect(notificationFor("promote", 1)).toEqual({
      title: "Promote failed",
      body: "The base is as it was, or was replaced with the old one kept as a backup.",
    });
  });

  it("messages restoreBackup on both outcomes", () => {
    expect(notificationFor("restoreBackup", 0)).toEqual({
      title: "Restore complete",
      body: "The base and snapshot were restored from the backup.",
    });

    expect(notificationFor("restoreBackup", 1)).toEqual({
      title: "Restore failed",
      body: "The base is as it was, or was replaced with the old one kept as a backup.",
    });
  });

  it("messages refresh on both outcomes", () => {
    expect(notificationFor("refresh", 0)).toEqual({
      title: "Snapshot refreshed",
      body: "The snapshot now matches the base database.",
    });

    expect(notificationFor("refresh", 1)).toEqual({
      title: "Refresh failed",
      body: "The snapshot was not rebuilt and may be stale.",
    });
  });

  it("messages backup on both outcomes", () => {
    expect(notificationFor("backup", 0)).toEqual({
      title: "Backup ready",
      body: "A timestamped backup of the base database was created.",
    });

    expect(notificationFor("backup", 1)).toEqual({
      title: "Backup failed",
      body: "No backup was created.",
    });
  });

  it("messages repairCollation on both outcomes", () => {
    expect(notificationFor("repairCollation", 0)).toEqual({
      title: "Collation repaired",
      body: "The base database was reindexed and its collation version refreshed.",
    });

    expect(notificationFor("repairCollation", 1)).toEqual({
      title: "Collation repair failed",
      body: "The base database's collation version was not repaired.",
    });
  });

  it("messages sweepOrphans on both outcomes", () => {
    expect(notificationFor("sweepOrphans", 0)).toEqual({
      title: "Orphans swept",
      body: "Orphaned worktree databases were dropped.",
    });

    expect(notificationFor("sweepOrphans", 1)).toEqual({
      title: "Sweep failed",
      body: "The orphan sweep did not complete.",
    });
  });

  it("messages migrateBase on both outcomes", () => {
    expect(notificationFor("migrateBase", 0)).toEqual({
      title: "Migrations applied",
      body: "The base database was migrated and the snapshot refreshed.",
    });

    expect(notificationFor("migrateBase", 1)).toEqual({
      title: "Migration failed",
      body: "The base database migration did not complete.",
    });
  });

  it("is silent on fast-succeeding actions but surfaces their failures", () => {
    expect(notificationFor("create", 0)).toBeNull();

    expect(notificationFor("create", 1)).toEqual({
      title: "create failed",
      body: "The create action did not complete.",
    });

    expect(notificationFor("drop", 1)).toEqual({
      title: "drop failed",
      body: "The drop action did not complete.",
    });
  });
});
