import { describe, expect, it } from "vitest";

import { readSnapshotDataFreshness, snapshotDataFreshness } from "./snapshot-freshness";
import { FakePg } from "./testing/fake-pg";
import type { NamingConfig } from "./worktree-naming";

const NAMING: NamingConfig = { backupInfix: "_bak_", baseDbName: "app_dev", devDbPrefix: "app_dev_wt_", snapshotDbName: "app_snap" };
const AT = "2026-12-15T12:00:00.000Z";

describe("snapshotDataFreshness", () => {
  it("is fresh when base has written nothing since the snapshot", () => {
    expect(snapshotDataFreshness({ baseWrites: "500", snapshotAt: AT }, "500")).toEqual({
      changedRows: null,
      snapshotAt: AT,
      state: "fresh",
    });
  });

  it("is stale with the number of rows written since", () => {
    expect(snapshotDataFreshness({ baseWrites: "500", snapshotAt: AT }, "742")).toEqual({
      changedRows: 242,
      snapshotAt: AT,
      state: "stale",
    });
  });

  it("handles counters beyond Number's safe range", () => {
    expect(snapshotDataFreshness({ baseWrites: "9007199254740993" }, "9007199254740999").changedRows).toBe(6);
  });

  it("is unknown when the counter went down (statistics reset)", () => {
    expect(snapshotDataFreshness({ baseWrites: "500", snapshotAt: AT }, "3").state).toBe("unknown");
  });

  it("is unknown for a snapshot taken before write tracking, or without base statistics", () => {
    expect(snapshotDataFreshness({ snapshotAt: AT }, "3")).toEqual({ changedRows: null, snapshotAt: AT, state: "unknown" });
    expect(snapshotDataFreshness({ baseWrites: "3" }, null).state).toBe("unknown");

    for (const written of ["abc", "3x", "x3", "", "-1"]) {
      expect(snapshotDataFreshness({ baseWrites: written }, "3").state, written).toBe("unknown");
    }
  });
});

describe("readSnapshotDataFreshness", () => {
  it("is null when there is no snapshot", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    expect(await readSnapshotDataFreshness(pg, NAMING)).toBeNull();
  });

  it("compares the snapshot's stamp with base's current counter", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    pg.comments.set("app_snap", { baseWrites: "10", snapshotAt: AT });
    pg.writes.set("app_dev", 25n);
    expect(await readSnapshotDataFreshness(pg, NAMING)).toEqual({ changedRows: 15, snapshotAt: AT, state: "stale" });
  });
});
