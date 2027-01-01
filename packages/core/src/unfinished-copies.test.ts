/**
 * The copies that a command left unfinished when it was stopped: which databases those are, and that a drop of them waits for
 * a copy that is still being made.
 */
import { describe, expect, it } from "vitest";

import { NoneAdapter } from "./adapters/none";
import { FakePg } from "./testing/fake-pg";
import type { NamingConfig } from "./worktree-naming";
import { dropUnfinishedCopy, listUnfinishedCopies, type WorktreeOpsContext } from "./worktree-ops";

const NAMING: NamingConfig = { backupInfix: "_bak_", baseDbName: "app_dev", devDbPrefix: "app_dev_wt_", snapshotDbName: "app_snap" };
const STAGING = ["app_snap_next", "app_snap_next_base", "app_snap_next_bak"];

function setup(dbs: string[], naming: Partial<NamingConfig> = {}) {
  const pg = new FakePg();
  const locks: string[] = [];

  for (const db of [NAMING.baseDbName, ...dbs]) {
    pg.dbs.add(db);
  }

  const ctx: WorktreeOpsContext = {
    connector: pg,
    migrations: new NoneAdapter(),
    naming: { ...NAMING, ...naming },
    onEvent: () => undefined,
    tools: pg,
    withLock: (key, fn) => {
      locks.push(key);

      return fn();
    },
  };

  return { ctx, drops: () => pg.sqlLog.filter((sql) => sql.startsWith("DROP")), locks, pg };
}

describe("listUnfinishedCopies", () => {
  it("names what there is under a staging name", async () => {
    expect(await listUnfinishedCopies(setup([]).ctx)).toEqual([]);
    expect(await listUnfinishedCopies(setup(["app_snap", "app_snap_next", "app_dev_wt_next"]).ctx)).toEqual(["app_snap_next"]);
    expect(await listUnfinishedCopies(setup(STAGING).ctx)).toEqual(STAGING);
  });

  it("leaves out a copy that is being made right now: its lock is held", async () => {
    const { ctx } = setup(STAGING);
    const asked: string[] = [];

    const heldFor =
      (held: string) =>
      (key: string): Promise<boolean> => {
        asked.push(key);

        return Promise.resolve(key === held);
      };

    // A refresh or a promote, under the lock of the snapshot.
    expect(await listUnfinishedCopies({ ...ctx, isLocked: heldFor("branchkit:app_snap") })).toEqual(["app_snap_next_bak"]);

    // A backup, which has a lock of its own.
    expect(await listUnfinishedCopies({ ...ctx, isLocked: heldFor("branchkit:app_snap_next_bak") })).toEqual([
      "app_snap_next",
      "app_snap_next_base",
    ]);

    expect(new Set(asked)).toEqual(new Set(["branchkit:app_snap", "branchkit:app_snap_next_bak"]));
  });

  it("leaves out one whose copy was finished between the look at the names and the look at the lock", async () => {
    const { ctx, pg } = setup(["app_snap_next", "app_snap_next_bak"]);

    const isLocked: WorktreeOpsContext["isLocked"] = () => {
      // The copy is put in place under its own name, and gives up its lock.
      pg.dbs.delete("app_snap_next");

      return Promise.resolve(false);
    };

    expect(await listUnfinishedCopies({ ...ctx, isLocked })).toEqual(["app_snap_next_bak"]);
  });

  it("has none where a staging name is one of the project's own: nothing is copied there", async () => {
    // The base itself has the name.
    const { ctx } = setup(["app_snap_next"], { baseDbName: "app_snap_next" });

    expect(await listUnfinishedCopies(ctx)).toEqual([]);
  });
});

describe("dropUnfinishedCopy", () => {
  it("drops the named one when it is there, under the lock that a copy to that name takes", async () => {
    const { ctx, drops, locks, pg } = setup(["app_snap", "app_snap_next", "app_snap_next_bak", "app_dev_wt_x"]);

    // Not the base, the snapshot or a branch's, whatever is asked: only a staging name.
    const names = ["app_snap_next", "app_snap_next_base", "app_snap_next_bak", "app_dev", "app_snap", "app_dev_wt_x"];

    const dropped: string[] = [];

    for (const name of names) {
      if (await dropUnfinishedCopy(ctx, name)) {
        dropped.push(name);
      }
    }

    expect(dropped).toEqual(["app_snap_next", "app_snap_next_bak"]);

    // Not forced: what is connected to one stays connected.
    expect(drops()).toEqual(['DROP DATABASE IF EXISTS "app_snap_next";', 'DROP DATABASE IF EXISTS "app_snap_next_bak";']);

    expect(locks).toEqual(["branchkit:app_snap", "branchkit:app_snap", "branchkit:app_snap_next_bak"]);
    expect([...pg.dbs].toSorted()).toEqual(["app_dev", "app_dev_wt_x", "app_snap"]);
  });

  it("drops nothing that was not named", async () => {
    const { ctx, drops } = setup(STAGING);

    expect(await dropUnfinishedCopy(ctx, "app_snap_next_base")).toBe(true);
    expect(drops()).toEqual(['DROP DATABASE IF EXISTS "app_snap_next_base";']);
  });

  it("looks again once it has the lock: the copy it waited for gave the database its own name", async () => {
    const { ctx, drops, pg } = setup(["app_snap_next"]);

    const withLock: WorktreeOpsContext["withLock"] = (_key, fn, onWait) => {
      onWait();
      pg.dbs.delete("app_snap_next");

      return fn();
    };

    const events: string[] = [];

    expect(
      await dropUnfinishedCopy({ ...ctx, onEvent: (event) => events.push(`${event.type} ${event.data}`), withLock }, "app_snap_next")
    ).toBe(false);

    expect(drops()).toEqual([]);
    expect(events[0]).toBe("step:start wait for another branchkit to finish with app_snap");
  });

  it("refuses where a staging name is one of the project's own", async () => {
    const { ctx, drops } = setup(["app_snap_next"], { baseDbName: "app_snap_next" });

    await expect(dropUnfinishedCopy(ctx, "app_snap_next")).rejects.toThrow("collides with this project's database naming");
    expect(drops()).toEqual([]);
  });
});
