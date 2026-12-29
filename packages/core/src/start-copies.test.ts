import { describe, expect, it } from "vitest";

import { NoneAdapter } from "./adapters/none";
import { startUse, type StartCopy } from "./db-catalog";
import type { DbLock, PgConnector, SnapshotSync, WorktreeOpEvent } from "./pg-ports";
import { FakePg, interceptQueries } from "./testing/fake-pg";
import { type NamingConfig, startDbName } from "./worktree-naming";
import {
  backupBase,
  createWorktreeDb,
  dropBackupDb,
  dropCheckpoint,
  dropCheckpointsOf,
  dropWorktreeDb,
  ensureWorktreeDb,
  forkWorktreeDb,
  listManagedDbs,
  listStartCopies,
  privateStart,
  promoteWorktreeDb,
  purgeProjectDbs,
  refreshSnapshot,
  restoreBackupDb,
  restoreCheckpoint,
  saveCheckpoint,
  setWorktreeDbProtected,
  sweepOrphanDbs,
  withBranchLock,
  withStartCopies,
  type WorktreeOpsContext,
} from "./worktree-ops";

const NAMING: NamingConfig = { backupInfix: "_bak_", baseDbName: "app_dev", devDbPrefix: "app_dev_wt_", snapshotDbName: "app_snap" };
const [A, B, OTHER] = ["app_dev_wt_a", "app_dev_wt_b", "app_dev_wt_other"];
const promoteRequest = (source: string) => ({ mainWorktreePath: "/main", source, worktreePath: "/wt" });

/**
 * A project of which `app_dev`'s data can change. FakePg copies and renames `applied` along with
 * a database, so here it stands for the data: the test can tell which data a copy holds.
 */
function project() {
  const pg = new FakePg();

  pg.dbs.add("app_dev");
  pg.applied.set("app_dev", ["v1"]);
  const events: WorktreeOpEvent[] = [];
  const data = (db: string): string => JSON.stringify(pg.applied.get(db));
  let xid = 0;

  const snapshotSync: SnapshotSync = {
    check: (from, to) => Promise.resolve(data(from) === data(to) ? "checked" : null),
    readPoint: () => Promise.resolve("copied"),
    readStartPoint: () => Promise.resolve(`server/${++xid}`),
    update: (from, to) => {
      pg.applied.set(to, [...(pg.applied.get(from) as string[])]);

      return Promise.resolve("updated");
    },
  };

  const ctx: WorktreeOpsContext = {
    connector: pg,
    migrations: new NoneAdapter(),
    naming: NAMING,
    onEvent: (event) => events.push(event),
    snapshotSync,
    tools: pg,
  };

  /** The databases with the data `db` began with: its start, or none. */
  const startsOf = (db: string): string[] =>
    [...pg.comments].filter(([, meta]) => meta.startId !== undefined && meta.startId === pg.comments.get(db)?.start).map(([name]) => name);

  return {
    changeBase: (version: string) => pg.applied.set("app_dev", [version]),
    copies: () => [...pg.dbs].filter((name) => name.startsWith("start_")),
    ctx,
    events,
    pg,
    /** The data `db` began with, as its start has it now. */
    startData: (db: string): unknown => {
      const starts = startsOf(db);

      expect(new Set(starts.map(data)).size, `${db} has one start: ${starts}`).toBe(1);

      return pg.applied.get(starts[0]);
    },
    startsOf,
  };
}

describe("the start of a branch", () => {
  it("is the snapshot, shared by the branches cloned from the same data", async () => {
    const { copies, ctx, pg, startsOf } = project();

    await createWorktreeDb(ctx, A);
    await ensureWorktreeDb(ctx, B);

    expect(startsOf(A)).toEqual(["app_snap"]);
    expect(startsOf(B)).toEqual(["app_snap"]);
    expect(copies()).toEqual([]);
    expect(pg.comments.get(A)?.startPoint).toBe("server/1");
    // Base had not changed, so the snapshot was not touched either, only marked as checked.
    expect(pg.comments.get("app_snap")?.syncPoint).toBe("checked");
    expect(await startUse(pg, pg.comments.get(A)?.start as string)).toEqual({ isForUndo: false, usedBy: [A, B] });
  });

  it("is copied before the snapshot gets base's new data", async () => {
    const { changeBase, copies, ctx, events, pg, startData, startsOf } = project();

    await createWorktreeDb(ctx, A);
    changeBase("v2");
    await createWorktreeDb(ctx, B);

    const kept = startDbName("app_dev", pg.comments.get(A)?.start as string);

    expect(startsOf(A)).toEqual([kept]);
    expect(startData(A)).toEqual(["v1"]);
    expect(startsOf(B)).toEqual(["app_snap"]);
    expect(startData(B)).toEqual(["v2"]);
    expect(pg.comments.get(kept)).toMatchObject({ clonedFrom: "app_dev", syncPoint: "copied" });
    expect(events.map((event) => event.data)).toContain(`kept the old snapshot as ${kept}: a branch began with it`);

    expect(await listStartCopies(pg, NAMING)).toEqual([
      { dbName: kept, isForUndo: false, startId: pg.comments.get(A)?.start, usedBy: [A] },
    ]);

    expect(copies()).toEqual([kept]);
  });

  it("is not kept when no branch refers to it, and the snapshot's id changes with its data", async () => {
    const { changeBase, copies, ctx, pg } = project();

    await createWorktreeDb(ctx, A);
    const before = pg.comments.get("app_snap")?.startId;

    await dropWorktreeDb(ctx, A);
    changeBase("v2");
    await createWorktreeDb(ctx, A);

    expect(copies()).toEqual([]);
    expect(pg.comments.get("app_snap")?.startId).not.toBe(before);
  });

  it.each([
    ["a refresh", (ctx: WorktreeOpsContext) => refreshSnapshot(ctx)],
    ["a refresh by the app, which has no snapshotSync", (ctx: WorktreeOpsContext) => refreshSnapshot({ ...ctx, snapshotSync: undefined })],
    ["a promote of another branch", (ctx: WorktreeOpsContext) => promoteWorktreeDb(ctx, promoteRequest(B))],
    ["a restore", async (ctx: WorktreeOpsContext) => restoreBackupDb(ctx, await backupBase(ctx), "/main")],
  ])("is renamed, not dropped, when the snapshot is replaced by %s", async (_name, replace) => {
    const { changeBase, copies, ctx, pg, startData } = project();

    await createWorktreeDb(ctx, A);
    await createWorktreeDb(ctx, B);
    changeBase("v2");
    await replace(ctx);

    expect(copies()).toEqual([startDbName("app_dev", pg.comments.get(A)?.start as string)]);
    expect(startData(A)).toEqual(["v1"]);
    expect(pg.sqlLog.some((sql) => sql.includes('TEMPLATE "app_snap"') && sql.includes("start_"))).toBe(false);
  });

  it("is kept by a full copy when the sync refuses, or when it can't be copied", async () => {
    const refused = project();

    await createWorktreeDb(refused.ctx, A);
    refused.changeBase("v2");
    (refused.ctx.snapshotSync as SnapshotSync).check = () => Promise.reject(new Error("base's schema changed"));
    await createWorktreeDb(refused.ctx, B);
    expect([refused.startData(A), refused.startData(B)]).toEqual([["v1"], ["v2"]]);

    const inUse = project();

    await createWorktreeDb(inUse.ctx, A);
    inUse.changeBase("v2");
    inUse.pg.failTemplateDbs.add("app_snap");
    await expect(createWorktreeDb(inUse.ctx, B)).rejects.toThrow(/being accessed/);
    expect(inUse.startData(A)).toEqual(["v1"]);
  });

  it("is a new one after a reset, and the old one goes with its last user", async () => {
    const { changeBase, copies, ctx, startData, startsOf } = project();

    await createWorktreeDb(ctx, A);
    await createWorktreeDb(ctx, B);
    changeBase("v2");
    await createWorktreeDb(ctx, A);
    expect(startsOf(A)).toEqual(["app_snap"]);
    expect(startData(B)).toEqual(["v1"]);
    expect(copies()).toHaveLength(1);

    await dropWorktreeDb(ctx, B);
    expect(copies()).toEqual([]);
  });

  it("is where the server stands once the branch shares base's counters, which is before anybody else can know it", async () => {
    const { ctx, pg } = project();
    const shared: string[] = [];

    const shareCounters = async (db: string): Promise<void> => {
      shared.push(`${db} ${pg.dbs.has(db)} ${pg.dbs.has(A)}`);
      await ctx.snapshotSync?.readStartPoint();
    };

    await createWorktreeDb({ ...ctx, shareCounters }, A);
    expect(shared).toEqual([expect.stringMatching(/^(?!app_dev_wt_a )\S+ true false$/)]);
    expect(pg.comments.get(A)?.startPoint).toBe("server/2");
  });

  it("has a new base go on with the counters of the one it replaces, before it is that", async () => {
    const { ctx, pg } = project();
    const kept: string[] = [];

    const keepCounters = (from: string, to: string): Promise<void> => {
      kept.push(`${from} ${to} ${pg.dbs.has(from) && pg.dbs.has(to)}`);

      return to === "app_dev" ? Promise.reject(new Error("no connection")) : Promise.resolve();
    };

    await createWorktreeDb(ctx, A);
    const backup = await promoteWorktreeDb({ ...ctx, keepCounters }, promoteRequest(A));

    await restoreBackupDb({ ...ctx, keepCounters }, String(backup), "/main");

    // The old one gives out numbers until the swap. After it, nothing that goes wrong undoes the rest.
    expect(kept).toEqual([
      expect.stringMatching(/^app_dev (?!app_dev )\S+ true$/),
      `${backup} app_dev true`,
      expect.stringMatching(/^app_dev (?!app_dev )\S+ true$/),
      expect.stringMatching(/^app_dev_bak_\d+ app_dev true$/),
    ]);
  });

  it("is the new snapshot for the branch that was promoted, as of before it was dumped", async () => {
    const { changeBase, copies, ctx, pg, startData, startsOf } = project();

    await createWorktreeDb(ctx, A);
    changeBase("v2");
    pg.applied.set(A, ["a's work"]);
    await promoteWorktreeDb(ctx, promoteRequest(A));

    expect(startsOf(A)).toEqual(["app_snap"]);
    expect(startData(A)).toEqual(["a's work"]);
    expect(pg.comments.get(A)?.startPoint).toBe("server/2");
    // Base goes by the old one, for when the promote is undone.
    expect(startData("app_dev")).toEqual(["v1"]);
    expect(copies()).toEqual(startsOf("app_dev"));
  });

  describe("once its promote is undone", () => {
    /** `A` with work of its own, promoted. */
    async function promoted() {
      const made = project();
      const { changeBase, ctx, pg } = made;

      await createWorktreeDb(ctx, A);
      setDbCommentOf(pg, A, { leftBehind: "2" });
      await saveCheckpoint(ctx, A, "before");
      changeBase("v2");
      pg.applied.set(A, ["a's work"]);
      const backup = (await promoteWorktreeDb(ctx, promoteRequest(A))) as string;

      return { ...made, backup };
    }

    const setDbCommentOf = (pg: FakePg, db: string, fields: Record<string, string>): void => {
      pg.comments.set(db, { ...pg.comments.get(db), ...fields });
    };

    it("is what it was before that, for the branch and its checkpoints", async () => {
      const { backup, copies, ctx, pg, startData, startsOf } = await promoted();

      await saveCheckpoint(ctx, A, "after");
      expect(startData("ckpt_app_dev_wt_a_after")).toEqual(["a's work"]);

      const kept = await restoreBackupDb(ctx, backup, "/main");

      expect(kept).toMatch(/^app_dev_bak_\d+$/);
      expect(pg.applied.get("app_dev")).toEqual(["v2"]);
      expect(pg.applied.get(String(kept))).toEqual(["a's work"]);

      for (const db of [A, "ckpt_app_dev_wt_a_before", "ckpt_app_dev_wt_a_after"]) {
        expect(startData(db), db).toEqual(["v1"]);
        expect(pg.comments.get(db)?.startPoint, db).toBe("server/1");
      }

      expect(pg.comments.get(A)).toMatchObject({ clonedFrom: "app_snap", kind: "branch", leftBehind: "2" });
      expect(pg.comments.get(A)).not.toHaveProperty("lastPromotedAt");
      // What was promoted is no start any more, and base needs none.
      expect(copies()).toEqual(startsOf(A));
      expect(pg.comments.get("app_dev")).toMatchObject({ kind: "base", oldBase: kept, restoredFrom: backup });
      expect(pg.comments.get("app_dev")).not.toHaveProperty("start");
    });

    it("stays the promoted data for a branch that was made again since, and nothing happens to one that is gone", async () => {
      const { backup, ctx, pg, startData } = await promoted();

      for (const name of ["promoted", "again"]) {
        await saveCheckpoint(ctx, A, name);
      }

      await createWorktreeDb(ctx, A);
      setDbCommentOf(pg, A, { clonedAt: "9999-01-01T00:00:00.000Z" });
      setDbCommentOf(pg, "ckpt_app_dev_wt_a_again", { clonedAt: "9999-01-02T00:00:00.000Z" });
      await restoreBackupDb(ctx, backup, "/main");
      expect(startData(A)).toEqual(["a's work"]);
      expect(startData("ckpt_app_dev_wt_a_again")).toEqual(["a's work"]);
      // It has what the branch had before it was made again.
      expect(startData("ckpt_app_dev_wt_a_promoted")).toEqual(["v1"]);

      // Nothing says when that data was taken, so it can be of a later reset.
      const undated = await promoted();
      const { snapshotAt: _, ...rest } = undated.pg.comments.get("app_snap") ?? {};

      undated.pg.comments.set("app_snap", rest);
      await restoreBackupDb(undated.ctx, undated.backup, "/main");
      expect(undated.startData(A)).toEqual(["a's work"]);

      const other = await promoted();

      await dropWorktreeDb(other.ctx, A);
      await restoreBackupDb(other.ctx, other.backup, "/main");
      expect(other.pg.dbs.has(A)).toBe(false);
      expect(other.copies()).toEqual(other.startsOf("ckpt_app_dev_wt_a_before"));
    });

    it("is kept for that, though no database began with it", async () => {
      const { copies, ctx, pg } = await promoted();

      await dropCheckpoint(ctx, A, "before");
      const start = pg.comments.get("app_dev")?.start as string;

      expect(await listStartCopies(pg, NAMING)).toEqual([{ dbName: copies()[0], isForUndo: true, startId: start, usedBy: [] }]);
      // Another branch that began with it gets one of its own to write to.
      setDbCommentOf(pg, B, { start });
      pg.dbs.add(B);
      expect((await withBranchLock(ctx, B, () => privateStart(ctx, B))).dbName).not.toBe(copies()[0]);
    });

    it("says so when it can't be put back", async () => {
      const { backup, ctx, events, pg, startData } = await promoted();

      pg.failCommentDbs.add(A);
      await restoreBackupDb(ctx, backup, "/main");
      expect(startData(A)).toEqual(["a's work"]);
      expect(events.map(({ data }) => data).join("\n")).toContain(`${A} still goes by the promote, so a merge of it can miss rows: `);
    });

    it("is not kept for that once the backup is dropped", async () => {
      const { backup, copies, ctx } = await promoted();

      await dropCheckpoint(ctx, A, "before");
      expect(copies()).toHaveLength(1);
      const other = await backupBase(ctx);

      await dropBackupDb(ctx, other);
      expect(copies()).toHaveLength(1);
      await dropBackupDb(ctx, backup);
      expect(copies()).toEqual([]);
    });
  });

  it("stays what it was when the app promotes the branch: it records no starts", async () => {
    const { ctx, startData } = project();

    await createWorktreeDb(ctx, A);
    await promoteWorktreeDb({ ...ctx, snapshotSync: undefined }, promoteRequest(A));
    expect(startData(A)).toEqual(["v1"]);
  });

  it("is not recorded by the app, nor for a branch cloned from a snapshot the app made", async () => {
    const { ctx, pg } = project();
    const app = { ...ctx, snapshotSync: undefined };

    await createWorktreeDb(app, A);
    expect(pg.comments.get("app_snap")).not.toHaveProperty("startId");
    expect(pg.comments.get(A)).not.toHaveProperty("start");
  });

  it("is still recorded when the server can't say where it stands", async () => {
    const { ctx, pg, startsOf } = project();

    (ctx.snapshotSync as SnapshotSync).readStartPoint = () => Promise.reject(new Error("permission denied"));
    await createWorktreeDb(ctx, A);
    expect(startsOf(A)).toEqual(["app_snap"]);
    expect(pg.comments.get(A)).not.toHaveProperty("startPoint");
  });

  it("is refused a name that would be listed as a branch", async () => {
    const { ctx, pg } = project();

    await createWorktreeDb(ctx, A);
    ctx.naming = { ...NAMING, devDbPrefix: "start_app_" };
    await expect(refreshSnapshot(ctx)).rejects.toThrow(/collides with this project's database naming/);
    expect(pg.dbs.has("app_snap")).toBe(true);
  });
});

describe("forks and checkpoints", () => {
  it("share the start of the branch they copy, and keep it as long as they exist", async () => {
    const { changeBase, copies, ctx, pg, startData } = project();

    await createWorktreeDb(ctx, A);
    await forkWorktreeDb(ctx, A, B);
    const checkpoint = await saveCheckpoint(ctx, A, "one");
    const { start, startPoint } = pg.comments.get(A) as Record<string, string>;

    expect(pg.comments.get(B)).toMatchObject({ start, startPoint });
    expect(pg.comments.get(checkpoint)).toMatchObject({ start, startPoint });

    changeBase("v2");
    await createWorktreeDb(ctx, A);
    expect([startData(B), startData(checkpoint)]).toEqual([["v1"], ["v1"]]);

    await sweepOrphanDbs(ctx, [B]);
    expect(copies()).toHaveLength(1);
    await dropCheckpoint(ctx, A, "one");
    expect(copies()).toEqual([]);
  });

  it("come back with a restore", async () => {
    const { changeBase, copies, ctx, pg, startData } = project();

    await createWorktreeDb(ctx, A);
    const { start, startPoint } = pg.comments.get(A) as Record<string, string>;

    await saveCheckpoint(ctx, A, "one");
    changeBase("v2");
    await createWorktreeDb(ctx, A);
    await restoreCheckpoint(ctx, A, "one");

    expect(pg.comments.get(A)).toMatchObject({ start, startPoint });
    expect(startData(A)).toEqual(["v1"]);
    await dropCheckpointsOf(ctx, A);
    expect(copies()).toHaveLength(1);
    await dropWorktreeDb(ctx, A);
    expect(copies()).toEqual([]);
  });

  it("have no start when they come from a version that kept none", async () => {
    const { ctx, pg } = project();

    await createWorktreeDb(ctx, A);
    const checkpoint = await saveCheckpoint(ctx, A, "one");
    const { start: _start, startPoint: _point, ...old } = pg.comments.get(checkpoint) as Record<string, string>;

    pg.comments.set(checkpoint, old);
    await restoreCheckpoint(ctx, A, "one");
    expect(pg.comments.get(A)).not.toHaveProperty("start");
  });
});

describe("starting copies", () => {
  it("are managed databases, and go with a purge", async () => {
    const { changeBase, copies, ctx, pg } = project();

    await createWorktreeDb(ctx, A);
    changeBase("v2");
    await createWorktreeDb(ctx, B);
    const [kept] = copies();

    expect(await listManagedDbs(pg, NAMING)).toContainEqual({ name: kept, pinned: false });
    expect(await purgeProjectDbs(ctx)).toContain(kept);
    expect([...pg.dbs]).toEqual(["app_dev"]);
  });

  it("are left alone when they belong to another project, or are none", async () => {
    const { ctx, pg } = project();

    for (const [name, meta] of [
      ["start_other_1", { clonedFrom: "other", startId: "1" }],
      ["start_app_dev_mine", { clonedFrom: "app_dev" }],
      ["start_app_dev_3", { clonedFrom: "app", startId: "3" }],
      ["start_app_dev_2", {}],
    ] as const) {
      pg.dbs.add(name);
      pg.comments.set(name, meta);
    }

    await createWorktreeDb(ctx, A);
    await dropWorktreeDb(ctx, A);
    expect(await listStartCopies(pg, NAMING)).toEqual([]);
    expect(pg.dbs.has("start_other_1")).toBe(true);
    expect(pg.dbs.has("start_app_dev_mine")).toBe(true);
  });

  it("that can't be dropped are only a warning: the branch is gone", async () => {
    const { changeBase, copies, ctx, events } = project();

    await createWorktreeDb(ctx, A);
    changeBase("v2");
    await createWorktreeDb(ctx, B);

    const connector = interceptQueries(ctx.connector, (run, text, values) =>
      text.startsWith("DROP") && text.includes("start_") ? Promise.reject(new Error("disk on fire")) : run(text, values)
    );

    await dropWorktreeDb({ ...ctx, connector }, A);
    expect(events.at(-1)?.data).toBe("warning: could not drop the starting copies that are no longer used: disk on fire");

    // The next drop takes it along.
    await dropWorktreeDb(ctx, B);
    expect(copies()).toEqual([]);
  });

  it("fit in a name of 63 characters", () => {
    expect(startDbName("b".repeat(63), "0123456789ab")).toBe(`start_${"b".repeat(44)}_0123456789ab`);
  });
});

describe("the start a merge writes to", () => {
  it("is the branch's own, also with the starts of others there", async () => {
    const { changeBase, ctx, pg, startData } = project();

    await createWorktreeDb(ctx, A);
    changeBase("v2");
    await createWorktreeDb(ctx, B);
    changeBase("v3");
    await createWorktreeDb(ctx, OTHER);

    for (const [branch, version] of [
      [A, "v1"],
      [B, "v2"],
    ]) {
      const { dbName } = await privateStart(ctx, branch);

      expect(pg.applied.get(dbName)).toEqual([version]);
      expect(startData(branch)).toEqual([version]);
    }
  });

  it("is a copy of the branch's own while anything else began with the same data", async () => {
    const { changeBase, copies, ctx, pg, startData, startsOf } = project();

    await createWorktreeDb(ctx, A);
    await createWorktreeDb(ctx, B);

    // The snapshot is never written to, whether another branch uses it or not.
    const first = await privateStart(ctx, A);

    expect(first).toEqual({ basePoint: "checked", branchPoint: "server/1", dbName: copies()[0] });
    expect([startsOf(A), startsOf(B)]).toEqual([[first.dbName], ["app_snap"]]);

    expect(await listStartCopies(pg, NAMING)).toEqual([
      { dbName: first.dbName, isForUndo: false, startId: pg.comments.get(A)?.start, usedBy: [A] },
    ]);

    // It is used again as long as it is A's alone.
    expect(await privateStart(ctx, A)).toEqual(first);
    await saveCheckpoint(ctx, A, "one");
    const second = await privateStart(ctx, A);

    expect(second).toEqual({ ...first, dbName: expect.not.stringMatching(first.dbName) });
    expect(copies()).toEqual([first.dbName, second.dbName]);

    changeBase("v2");
    await createWorktreeDb(ctx, B);
    expect(startData(A)).toEqual(["v1"]);
    await dropCheckpointsOf(ctx, A);
    expect(copies()).toEqual([second.dbName]);
  });

  it("keeps what was noted on the branch while it was copied", async () => {
    const { ctx, pg } = project();

    await createWorktreeDb(ctx, A);

    const connector = interceptQueries(pg, async (run, text, values) => {
      if (/^CREATE DATABASE .* TEMPLATE/.test(text)) {
        await setWorktreeDbProtected(pg, NAMING, A, true);
      }

      return run(text, values);
    });

    const { dbName } = await privateStart({ ...ctx, connector }, A);

    expect(dbName).toBe(startDbName("app_dev", String(pg.comments.get(A)?.start)));
    expect(pg.comments.get(A)?.protectedAt).toBeDefined();
  });

  it("can be written to together with the copies that others have, while none of those is used", async () => {
    const { ctx, pg } = project();

    await createWorktreeDb(ctx, A);
    const shared = await privateStart(ctx, A);

    await saveCheckpoint(ctx, A, "one");
    await forkWorktreeDb(ctx, A, B);
    const checkpoint = [...pg.dbs].find((name) => pg.comments.get(name)?.checkpointOf === A);
    // Both get a copy of their own, and the checkpoint keeps the first one.
    const [ofA, ofB] = [await privateStart(ctx, A), await privateStart(ctx, B)];

    await createWorktreeDb(ctx, OTHER);
    const other = await privateStart(ctx, OTHER);

    const locks: string[] = [];

    const locking: WorktreeOpsContext = {
      ...ctx,
      withLock: async (key, fn) => {
        locks.push(key);

        return fn();
      },
    };

    const run = <T>(dbName: string, fn: (copies: StartCopy[]) => Promise<T>): Promise<T> =>
      withStartCopies(locking, dbName, (copy) => Promise.resolve(copy !== other.dbName), fn);

    const copies = await run(A, (found) => Promise.resolve(found.map(({ dbName, usedBy }) => ({ dbName, usedBy }))));

    expect(copies).toHaveLength(3);

    expect(copies).toEqual(
      expect.arrayContaining([
        { dbName: shared.dbName, usedBy: [checkpoint] },
        { dbName: ofA.dbName, usedBy: [A] },
        { dbName: ofB.dbName, usedBy: [B] },
      ])
    );

    // The caller has the lock of A. The snapshot's comes last.
    expect(locks).toEqual([`branchkit:${B}`, "branchkit:app_snap"]);
    await expect(run("app_dev", () => Promise.resolve())).rejects.toThrow(/it is the base database/);
  });

  it("is refused when there is none, saying what does work", async () => {
    const { copies, ctx, pg } = project();

    await createWorktreeDb({ ...ctx, snapshotSync: undefined }, A);

    await expect(privateStart(ctx, A)).rejects.toMatchObject({
      code: "NO_MERGE_START",
      message: expect.stringMatching(/no record of the data app_dev_wt_a began with.*a promote works without/),
    });

    await createWorktreeDb(ctx, B);
    const { dbName } = await privateStart(ctx, B);

    pg.dbs.delete(dbName);

    await expect(privateStart(ctx, B)).rejects.toMatchObject({
      code: "NO_MERGE_START",
      message: expect.stringMatching(/the copy of the data app_dev_wt_b began with is gone/),
    });

    expect(copies()).toEqual([]);
    await expect(privateStart(ctx, "app_dev")).rejects.toThrow(/it is the base database/);
  });
});

describe("the locks", () => {
  /** Real locks fail this way too: taking one twice waits for ever. */
  function lock(taken: string[]): DbLock {
    const held = new Set<string>();

    return async (key, fn) => {
      expect(held, `${key} is not reentrant`).not.toContain(key);
      taken.push(key);
      held.add(key);

      try {
        return await fn();
      } finally {
        held.delete(key);
      }
    };
  }

  const [branch, snapshot] = [`branchkit:${A}`, "branchkit:app_snap"];

  it("are taken in one order, the branch's before the snapshot's", async () => {
    const { changeBase, ctx } = project();
    const taken: string[] = [];

    ctx.withLock = lock(taken);

    const during = async (fn: () => Promise<unknown>): Promise<string[]> => {
      taken.length = 0;
      await fn();

      return [...taken];
    };

    expect(await during(() => createWorktreeDb(ctx, A))).toEqual([branch, snapshot]);
    expect(await during(() => forkWorktreeDb(ctx, A, B))).toEqual([branch, snapshot]);
    expect(await during(() => saveCheckpoint(ctx, A, "one"))).toEqual([branch, snapshot]);
    expect(await during(() => restoreCheckpoint(ctx, A, "one"))).toEqual([branch, snapshot]);
    expect(await during(() => promoteWorktreeDb(ctx, promoteRequest(A)))).toEqual([branch, snapshot]);
    // A merge holds the branch's for all of it, and needs the snapshot's only to make a copy.
    const merge = () => withBranchLock(ctx, A, () => privateStart(ctx, A));

    expect(await during(merge)).toEqual([branch, snapshot]);
    expect(await during(merge)).toEqual([branch]);
    changeBase("v2");
    await createWorktreeDb(ctx, B);
    await dropCheckpoint(ctx, A, "one");
    // The snapshot's only when there is a starting copy to drop, and after the branch's.
    expect(await during(() => dropWorktreeDb(ctx, A))).toEqual([branch, snapshot]);
    expect(await during(() => dropWorktreeDb(ctx, B))).toEqual([`branchkit:${B}`]);
  });

  it("refuse the snapshot as a branch, which would wait for itself", async () => {
    const { ctx } = project();

    ctx.withLock = lock([]);
    await expect(withBranchLock(ctx, "app_snap", () => Promise.resolve())).rejects.toThrow(/it is the snapshot database/);
    await expect(createWorktreeDb(ctx, "app_snap")).rejects.toThrow(/it is the snapshot database/);
  });
});

describe("the check of what base has changed", () => {
  it("is only done to keep a start that a branch needs", async () => {
    const { ctx } = project();
    let checks = 0;
    const sync = ctx.snapshotSync as SnapshotSync;
    const { check } = sync;

    sync.check = (...args) => {
      checks += 1;

      return check(...args);
    };

    await createWorktreeDb(ctx, A);
    await dropWorktreeDb(ctx, A);
    await createWorktreeDb(ctx, A);
    expect(checks).toBe(0);
    await createWorktreeDb(ctx, B);
    expect(checks).toBe(1);
  });
});

describe("a start is never lost, wherever branchkit is killed", () => {
  /** A connection that stops working after `queries` queries, for good. */
  function killedAfter(connector: PgConnector, queries: number): PgConnector {
    let left = queries;

    return interceptQueries(connector, (run, text, values) => (left-- > 0 ? run(text, values) : Promise.reject(new Error("killed"))));
  }

  it.each([
    ["new", (ctx: WorktreeOpsContext) => createWorktreeDb(ctx, "app_dev_wt_c")],
    ["reset", (ctx: WorktreeOpsContext) => createWorktreeDb(ctx, B)],
    ["refresh", (ctx: WorktreeOpsContext) => refreshSnapshot(ctx)],
    ["promote", (ctx: WorktreeOpsContext) => promoteWorktreeDb(ctx, promoteRequest(B))],
    ["rm", (ctx: WorktreeOpsContext) => dropWorktreeDb(ctx, B)],
    ["checkpoint restore", (ctx: WorktreeOpsContext) => restoreCheckpoint(ctx, B, "one")],
    ["merge", (ctx: WorktreeOpsContext) => privateStart(ctx, B)],
  ])("in %s", async (_name, run) => {
    let [killed, finished] = [0, false];

    while (!finished) {
      const { changeBase, copies, ctx, pg, startData } = project();

      await createWorktreeDb(ctx, B);
      const checkpoint = await saveCheckpoint(ctx, B, "one");

      changeBase("v2");
      await createWorktreeDb(ctx, A);
      changeBase("v3");

      try {
        await run({ ...ctx, connector: killedAfter(pg, killed) });
        finished = true;
      } catch {
        killed += 1;
      }

      expect([startData(A), startData(checkpoint)], `killed after ${killed} queries`).toEqual([["v2"], ["v1"]]);

      // And nothing it left behind stands in the way, or stays once the last branch is gone.
      await createWorktreeDb(ctx, "app_dev_wt_d");
      expect([startData(A), startData(checkpoint), startData("app_dev_wt_d")]).toEqual([["v2"], ["v1"], pg.applied.get("app_dev")]);
      await dropCheckpointsOf(ctx, B);

      for (const db of [A, B, "app_dev_wt_c", "app_dev_wt_d"]) {
        await dropWorktreeDb(ctx, db);
      }

      expect(copies()).toEqual([]);
    }

    expect(killed).toBeGreaterThan(2);
  });
});
