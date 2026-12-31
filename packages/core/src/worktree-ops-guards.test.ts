/**
 * What the operations refuse, each guard by itself: a database that only this guard keeps from being dropped, replaced or
 * renamed. A refusal comes before the first statement that changes anything.
 */
import { describe, expect, it } from "vitest";

import { NoneAdapter } from "./adapters/none";
import { PrismaMigrationAdapter } from "./adapters/prisma";
import { listProjectDbs } from "./db-catalog";
import { isRefusalError } from "./errors";
import type { SnapshotSync, WorktreeOpEvent } from "./pg-ports";
import { FakePg, interceptQueries } from "./testing/fake-pg";
import { backupDbName, defaultNamingForBase, type NamingConfig, stagingDbNames } from "./worktree-naming";
import {
  assertNotProtectedDb,
  backupBase,
  createWorktreeDb,
  dropBackupDb,
  dropCheckpoint,
  dropProjectDbs,
  dropWorktreeDb,
  ensureShadowDb,
  ensureWorktreeDb,
  forgetBase,
  forkWorktreeDb,
  linkWorktreeDb,
  markWorktreeRemoved,
  noteLeftOver,
  privateStart,
  promoteWorktreeDb,
  purgeProjectDbs,
  readDbMeta,
  refreshSnapshot,
  repairCollation,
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
const DB = "app_dev_wt_x";
const BACKUP = "app_dev_bak_20260101000000";
const LINK = { worktreePath: "/w/x", worktreeToken: "wt_aaaaaaaaaaaa" };
const PINNED = { protectedAt: "2026-01-01T00:00:00.000Z" };

function setup(dbs: string[], naming: Partial<NamingConfig> = {}) {
  const pg = new FakePg();

  for (const db of dbs) {
    pg.dbs.add(db);
  }

  if (dbs.includes(NAMING.snapshotDbName)) {
    pg.addSnapshot(NAMING.snapshotDbName);
  }

  const events: WorktreeOpEvent[] = [];

  const ctx: WorktreeOpsContext = {
    connector: pg,
    migrations: new NoneAdapter(),
    naming: { ...NAMING, ...naming },
    onEvent: (event) => events.push(event),
    tools: pg,
  };

  return {
    /** The statements that change something. */
    changes: () => pg.sqlLog.filter((sql) => !/^(SELECT (?!pg_(?!catalog\.shobj))|SHOW|SET)/.test(sql)),
    ctx,
    events,
    messages: () => events.map((event) => event.data).join("\n"),
    pg,
  };
}

/** Every operation on a database that is given by name. */
const ON_A_BRANCH: [string, (ctx: WorktreeOpsContext, db: string) => Promise<unknown>][] = [
  ["createWorktreeDb", (ctx, db) => createWorktreeDb(ctx, db)],
  ["ensureWorktreeDb", (ctx, db) => ensureWorktreeDb(ctx, db, LINK)],
  ["linkWorktreeDb", (ctx, db) => linkWorktreeDb(ctx, db, LINK)],
  ["dropWorktreeDb", (ctx, db) => dropWorktreeDb(ctx, db)],
  ["markWorktreeRemoved", (ctx, db) => markWorktreeRemoved(ctx, db)],
  ["noteLeftOver", (ctx, db) => noteLeftOver(ctx, { meta: {}, name: db }, "2026-01-01T00:00:00.000Z")],
  ["sweepOrphanDbs", (ctx, db) => sweepOrphanDbs(ctx, [DB, db])],
  ["setWorktreeDbProtected", (ctx, db) => setWorktreeDbProtected(ctx.connector, ctx.naming, db, true)],
  ["saveCheckpoint", (ctx, db) => saveCheckpoint(ctx, db, "good")],
  ["restoreCheckpoint", (ctx, db) => restoreCheckpoint(ctx, db, "good")],
  ["dropCheckpoint", (ctx, db) => dropCheckpoint(ctx, db, "good")],
  ["forkWorktreeDb from it", (ctx, db) => forkWorktreeDb(ctx, db, "app_dev_wt_fork")],
  ["forkWorktreeDb into it", (ctx, db) => forkWorktreeDb(ctx, DB, db)],
  ["promoteWorktreeDb", (ctx, db) => promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: db, worktreePath: "/w/x" })],
  ["dropBackupDb", (ctx, db) => dropBackupDb(ctx, db)],
  ["restoreBackupDb", (ctx, db) => restoreBackupDb(ctx, db, "/main")],
  ["withBranchLock", (ctx, db) => withBranchLock(ctx, db, () => ctx.tools.dumpRestore(DB, db, () => {}))],
  ["privateStart", (ctx, db) => privateStart(ctx, db)],
  [
    "withStartCopies",
    (ctx, db) =>
      withStartCopies(
        ctx,
        db,
        () => Promise.resolve(true),
        () => Promise.resolve()
      ),
  ],
];

describe.each(ON_A_BRANCH)("%s", (_name, run) => {
  it.each([NAMING.baseDbName, NAMING.snapshotDbName])("refuses %s and leaves everything as it is", async (reserved) => {
    const { changes, ctx, pg } = setup([NAMING.baseDbName, NAMING.snapshotDbName, DB]);

    await expect(run(ctx, reserved)).rejects.toSatisfy(isRefusalError);
    expect(changes()).toEqual([]);
    expect(pg.dumps).toEqual([]);
  });
});

// But for a lock's name, which is a value to Postgres and never a part of a statement.
describe.each(ON_A_BRANCH.filter(([name]) => !name.startsWith("with")))("%s", (_name, run) => {
  it("refuses a name that is not only letters, digits and underscores", async () => {
    const { changes, ctx, pg } = setup([NAMING.baseDbName, NAMING.snapshotDbName, DB]);

    await expect(run(ctx, `${NAMING.devDbPrefix}y"; DROP DATABASE "app_dev`)).rejects.toSatisfy(isRefusalError);
    expect(changes()).toEqual([]);
    expect(pg.dumps).toEqual([]);
  });
});

describe("ensureShadowDb", () => {
  it("refuses a name that can't be one, and one whose shadow is the snapshot", async () => {
    const { changes, ctx } = setup([DB], { snapshotDbName: `${DB}_shadow` });

    await expect(ensureShadowDb(ctx, DB)).rejects.toThrow(/it is the snapshot database/);

    await expect(ensureShadowDb(ctx, 'x"y')).rejects.toMatchObject({
      code: "BAD_NAME",
      message: expect.stringMatching(/^invalid database name/),
    });

    expect(changes()).toEqual([]);
  });
});

describe("a naming in which a branch could get the name of the base or the snapshot", () => {
  it.each<[string, (ctx: WorktreeOpsContext) => Promise<unknown>]>([
    ["refreshSnapshot", (ctx) => refreshSnapshot(ctx)],
    ["backupBase", (ctx) => backupBase(ctx)],
    ["repairCollation", (ctx) => repairCollation(ctx)],
    ["dropBackupDb", (ctx) => dropBackupDb(ctx, BACKUP)],
    ["restoreBackupDb", (ctx) => restoreBackupDb(ctx, BACKUP, "/main")],
    ["createWorktreeDb", (ctx) => createWorktreeDb(ctx, DB)],
    ["promoteWorktreeDb", (ctx) => promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: DB, worktreePath: "/w/x" })],
    ["purgeProjectDbs", (ctx) => purgeProjectDbs(ctx)],
    ["saveCheckpoint", (ctx) => saveCheckpoint(ctx, DB, "good")],
    ["forkWorktreeDb", (ctx) => forkWorktreeDb(ctx, DB, "app_dev_wt_fork")],
  ])("is refused by %s", async (_name, run) => {
    const { changes, ctx } = setup([NAMING.baseDbName, "app_dev_wt_snapshot", DB, BACKUP], { snapshotDbName: "app_dev_wt_snapshot" });

    await expect(run(ctx)).rejects.toThrow(/is a prefix of the base or snapshot database name/);
    expect(changes()).toEqual([]);
  });
});

describe("a database that is no branch of the project", () => {
  it("is not checkpointed, forked or swept", async () => {
    const { changes, ctx } = setup([NAMING.baseDbName, NAMING.snapshotDbName, "billing"]);
    const expected = '"billing": not a worktree clone (expected prefix "app_dev_wt_")';

    await expect(saveCheckpoint(ctx, "billing", "good")).rejects.toThrow(`refusing to checkpoint ${expected}`);
    await expect(forkWorktreeDb(ctx, "billing", DB)).rejects.toThrow(`refusing to fork from ${expected}`);
    await expect(sweepOrphanDbs(ctx, ["billing"])).rejects.toThrow(`refusing to sweep ${expected}`);
    expect(changes()).toEqual([]);
  });

  it("is not pinned either when a comment from before kinds were written says what it is", async () => {
    const { changes, ctx, pg } = setup([DB]);

    pg.comments.set(DB, { clonedFrom: "app_dev_wt", snapshotAt: "2026-01-01T00:00:00.000Z" });
    await expect(setWorktreeDbProtected(pg, ctx.naming, DB, true)).rejects.toThrow(/it is recorded as a snapshot, of another project/);
    expect(changes()).toEqual([]);
  });

  it("is only skipped by a sweep that finds it gone", async () => {
    const { ctx } = setup([DB]);

    expect(await sweepOrphanDbs(ctx, [DB, "app_dev_wt_gone"])).toEqual({ dropped: [DB, "app_dev_wt_gone"], skipped: [] });
  });
});

describe("a pinned database", () => {
  it("is refused to whoever asks before a destructive operation of their own", async () => {
    const { pg } = setup([DB, "app_dev_wt_y"]);

    pg.comments.set(DB, PINNED);

    await expect(assertNotProtectedDb(pg, DB)).rejects.toMatchObject({
      code: "PROTECTED",
      message: expect.stringContaining(`refusing to operate on "${DB}": it is protected`),
    });

    expect(await assertNotProtectedDb(pg, "app_dev_wt_y")).toBeUndefined();
  });
});

describe("a pin", () => {
  it("does not make a database without a record one of a branch, and keeps what an older record has", async () => {
    const { pg } = setup([DB, "app_dev_wt_y"]);

    pg.comments.set("app_dev_wt_y", { shadowOf: DB });

    for (const name of [DB, "app_dev_wt_y"]) {
      await setWorktreeDbProtected(pg, NAMING, name, true);
    }

    expect(await readDbMeta(pg, DB)).toEqual({ protectedAt: expect.any(String) });
    expect(await readDbMeta(pg, "app_dev_wt_y")).toMatchObject({ kind: "shadow", protectedAt: expect.any(String), shadowOf: DB });

    // Pinned by 0.3.0, which wrote a kind.
    pg.comments.set(DB, { kind: "branch", ...PINNED });
    await setWorktreeDbProtected(pg, NAMING, DB, false);
    expect(await readDbMeta(pg, DB)).toEqual({});
  });
});

describe("a backup", () => {
  it("can be restored and dropped once it is no longer pinned", async () => {
    const { ctx, pg } = setup([NAMING.baseDbName, NAMING.snapshotDbName, BACKUP]);

    await setWorktreeDbProtected(pg, NAMING, BACKUP, true);
    await setWorktreeDbProtected(pg, NAMING, BACKUP, false);
    expect(await readDbMeta(pg, BACKUP)).toEqual({ kind: "backup" });
    await restoreBackupDb(ctx, BACKUP, "/main");
    expect(await readDbMeta(pg, NAMING.baseDbName)).toMatchObject({ restoredFrom: BACKUP });
    await dropBackupDb(ctx, BACKUP);
    expect(pg.dbs.has(BACKUP)).toBe(false);
  });

  it("is never the base, however long its name", async () => {
    // It looks like a backup of a database with the name before that. Its own backups end in a hash of its whole name.
    const baseDbName = `${"b".repeat(44)}${NAMING.backupInfix}20260101000000`;
    const { changes, ctx } = setup([baseDbName], { baseDbName });

    await expect(dropBackupDb(ctx, baseDbName)).rejects.toThrow(`refusing to drop "${baseDbName}" — not a backup database`);
    await expect(restoreBackupDb(ctx, baseDbName, "/main")).rejects.toThrow(`refusing to restore "${baseDbName}" — not a backup database`);
    expect(changes()).toEqual([]);
  });
});

describe("a staging database, which is dropped before every copy", () => {
  it.each<[string, Partial<NamingConfig>, string]>([
    ["the base", { baseDbName: "app_snap_next", snapshotDbName: "app_snap" }, "app_snap_next"],
    ["the snapshot", { snapshotDbName: `${"s".repeat(58)}_next` }, `${"s".repeat(58)}_next`],
    ["a branch", { devDbPrefix: "app_n", snapshotDbName: "app" }, "app_next"],
    ["a backup", { snapshotDbName: "app_dev_bak_snap" }, "app_dev_bak_snap_next"],
    ["a checkpoint", { snapshotDbName: "ckpt_snap" }, "ckpt_snap_next"],
  ])("is refused the name of %s", async (_name, naming, staging) => {
    const { changes, ctx, pg } = setup([], naming);

    pg.dbs.add(ctx.naming.baseDbName);
    pg.addSnapshot(ctx.naming.snapshotDbName);
    await expect(refreshSnapshot(ctx)).rejects.toThrow(`the staging name "${staging}" collides with this project's database naming`);
    expect(changes()).toEqual([]);
  });
});

describe("a database of the user's own with the name of the snapshot", () => {
  const COPIES: [string, (ctx: WorktreeOpsContext) => Promise<unknown>][] = [
    ["a refresh", (ctx) => refreshSnapshot(ctx)],
    ["a new branch", (ctx) => ensureWorktreeDb(ctx, "app_dev_wt_new")],
    ["a reset", (ctx) => createWorktreeDb(ctx, DB)],
    ["a promote", (ctx) => promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: DB, worktreePath: "/w/x" })],
    ["a restored backup", (ctx) => restoreBackupDb(ctx, BACKUP, "/main")],
  ];

  it.each(COPIES)("is not replaced or copied by %s", async (_name, run) => {
    // Without a record, or with that of the base of another project.
    for (const record of [undefined, { promotedFrom: "app_snap_dev_x" }]) {
      const { changes, ctx, pg } = setup(["app_dev", "app_snap", DB, BACKUP]);

      pg.comments.delete("app_snap");

      if (record) {
        pg.comments.set("app_snap", record);
      }

      const error = await run(ctx).catch((thrown: unknown) => thrown);

      expect(isRefusalError(error)).toBe(true);
      expect((error as Error).message).toMatch(/^refusing to use "app_snap": Branchkit did not make it.* Rename that database/);
      expect(changes()).toEqual([]);
      expect(pg.dumps).toEqual([]);
    }
  });
});

describe("a copy that becomes a branch or a checkpoint", () => {
  const CKPT = `ckpt_${DB}_good`;
  const FORK = "app_dev_wt_fork";
  const RECORD = { clonedFrom: "app_snap", kind: "branch", lastPromotedAt: "2026-01-02T00:00:00.000Z" };

  const COPIES: [string, string, string, (ctx: WorktreeOpsContext) => Promise<unknown>][] = [
    ["a reset", "app_snap", DB, (ctx) => createWorktreeDb(ctx, DB)],
    ["a restore", CKPT, DB, (ctx) => restoreCheckpoint(ctx, DB, "good")],
    ["a new branch", "app_snap", FORK, (ctx) => ensureWorktreeDb(ctx, FORK, LINK)],
    ["a fork", DB, FORK, (ctx) => forkWorktreeDb(ctx, DB, FORK)],
    ["a saved checkpoint", DB, `ckpt_${DB}_new`, (ctx) => saveCheckpoint(ctx, DB, "new")],
  ];

  /** A branch with a migration that the snapshot and its checkpoint don't have. */
  function branched() {
    const project = setup(["app_dev", "app_snap", DB, CKPT]);

    project.pg.applied.set("app_dev", ["one"]).set("app_snap", ["one"]).set(CKPT, ["one"]).set(DB, ["one", "mine"]);
    project.pg.comments.set(DB, RECORD).set(CKPT, { checkpointName: "good", checkpointOf: DB });
    const before = [...project.pg.dbs].sort();

    return { ...project, before };
  }

  it.each(COPIES)("leaves everything as it was when %s can't be made", async (_name, source, _target, run) => {
    const { before, ctx, pg } = branched();

    pg.failTemplateDbs.add(source);
    await expect(run(ctx)).rejects.toThrow("being accessed by other users");
    expect([...pg.dbs].sort()).toEqual(before);
    expect(pg.applied.get(DB)).toEqual(["one", "mine"]);
    expect(pg.comments.get(DB)).toEqual(RECORD);
  });

  it.each(COPIES)(
    "never leaves %s half done, wherever it is cut short, and the next command cleans up",
    async (_name, _source, target, run) => {
      for (let last = 1; ; last++) {
        const { ctx, pg } = branched();
        let left = last;

        // From then on nothing reaches the server, as when the process is killed.
        const connector = interceptQueries(pg, (query, text, values) => {
          left -= 1;

          return left >= 0 ? query(text, values) : Promise.reject(new Error("killed"));
        });

        const isDone = await run({ ...ctx, connector }).then(
          () => left >= 0,
          () => false
        );

        // Either what there was, with its record, or the whole copy with that of its own.
        const record = pg.comments.get(target);

        if (target === DB && pg.applied.get(DB)?.includes("mine")) {
          expect(record).toEqual(RECORD);
        } else if (target === DB || pg.dbs.has(target)) {
          expect(record?.restoredAt ?? record?.clonedAt).toBeDefined();
        }

        await createWorktreeDb(ctx, "app_dev_wt_next");
        expect([...pg.dbs].filter((name) => name.includes("_next") && name !== "app_dev_wt_next")).toEqual([]);

        if (isDone) {
          return;
        }
      }
    }
  );

  it("disconnects who uses the branch only once its copy is there, and tries again when somebody comes back", async () => {
    const { ctx, pg } = branched();
    let refusals = 2;
    const during: boolean[] = [];

    pg.clients.add(DB);

    const connector = interceptQueries(pg, (query, text, values) => {
      if (text.startsWith("CREATE DATABASE")) {
        during.push(pg.clients.has(DB));
      }

      if (text.includes(" RENAME TO ") && refusals > 0) {
        refusals -= 1;

        return Promise.reject(Object.assign(new Error("in use"), { code: "55006" }));
      }

      return query(text, values);
    });

    await restoreCheckpoint({ ...ctx, connector }, DB, "good");
    expect(during).toEqual([true]);
    expect(pg.clients).not.toContain(DB);
    expect(pg.applied.get(DB)).toEqual(["one"]);
  });

  it("disconnects a client that connected just before the copy, while Postgres waits for it to leave", async () => {
    const { ctx, pg } = branched();
    let disconnects = 0;

    let left = (): void => {};

    const connector = interceptQueries(pg, async (query, text, values) => {
      if (text.includes("pg_terminate_backend")) {
        disconnects += 1;

        if (disconnects === 2) {
          throw new Error("no connection left for this");
        }

        left();
      }

      if (text.startsWith("CREATE DATABASE")) {
        await new Promise<void>((resolve) => {
          left = resolve;
        });
      }

      return query(text, values);
    });

    await saveCheckpoint({ ...ctx, connector }, DB, "busy");
    expect(disconnects).toBe(3);
    expect(pg.dbs).toContain(CKPT.replace("good", "busy"));
  });

  it("is refused in the place of a database with a subscription, which Postgres does not drop", async () => {
    const { changes, ctx, pg } = branched();

    pg.subscriptions.set(DB, ["orders"]);

    await expect(restoreCheckpoint(ctx, DB, "good")).rejects.toThrow(
      `refusing to replace "${DB}": it has the logical replication subscription "orders". Drop it first`
    );

    expect(changes()).toEqual([]);
  });

  it("is made all the same when the old database can't be dropped, and says what that is called", async () => {
    const { ctx, messages, pg } = branched();

    const connector = interceptQueries(pg, (query, text, values) =>
      text.startsWith('DROP DATABASE IF EXISTS "app_snap_next_base"') && pg.dbs.has("app_snap_next_base")
        ? Promise.reject(new Error("no connection"))
        : query(text, values)
    );

    await createWorktreeDb({ ...ctx, connector }, DB);
    expect(pg.applied.get(DB)).toEqual(["one"]);
    expect(messages()).toContain(`warning: could not drop the old ${DB}, which is called app_snap_next_base now: no connection`);
  });

  it("is made of a new snapshot when Postgres does not copy the old one any more, once", async () => {
    const mismatch = Object.assign(new Error('template database "app_snap" has a collation version mismatch'), { code: "XX000" });
    const once = branched();
    const again = branched();

    for (const [{ ctx, pg }, times] of [
      [once, 1],
      [again, 2],
    ] as const) {
      let left: number = times;

      ctx.connector = interceptQueries(pg, (query, text, values) => {
        if (text.startsWith("CREATE DATABASE") && text.includes('TEMPLATE "app_snap"') && left > 0) {
          left -= 1;

          return Promise.reject(mismatch);
        }

        return query(text, values);
      });
    }

    await createWorktreeDb(once.ctx, DB);
    expect(once.pg.dumps).toEqual([{ from: "app_dev", to: "app_snap_next" }]);
    expect(once.pg.applied.get(DB)).toEqual(["one"]);

    await expect(createWorktreeDb(again.ctx, DB)).rejects.toBe(mismatch);
    expect(again.pg.applied.get(DB)).toEqual(["one", "mine"]);
  });
});

describe("a checkpoint", () => {
  it.each<[string, Partial<NamingConfig>]>([
    ["the base", { baseDbName: `ckpt_${DB}_good` }],
    ["the snapshot", { snapshotDbName: `ckpt_${DB}_good` }],
    ["a backup", { backupInfix: "_app_", baseDbName: "ckpt" }],
  ])("is refused the name of %s", async (_name, naming) => {
    const { changes, ctx, pg } = setup([DB], naming);

    pg.dbs.add(ctx.naming.baseDbName).add(ctx.naming.snapshotDbName);
    await expect(saveCheckpoint(ctx, DB, "good")).rejects.toThrow(`"ckpt_${DB}_good" as a checkpoint: it collides`);
    expect(changes()).toEqual([]);
  });

  it("has a name of 24 characters at most", async () => {
    const { ctx, pg } = setup([DB]);

    expect(await saveCheckpoint(ctx, DB, "x".repeat(24))).toBe(`ckpt_${DB}_${"x".repeat(24)}`);
    await expect(saveCheckpoint(ctx, DB, "x".repeat(25))).rejects.toThrow(/must contain 1-24 letters/);
    expect(pg.dbs.size).toBe(2);
  });
});

describe("the kept copy of an old snapshot", () => {
  const startId = "0123456789ab";

  /** A project with a branch that began with the snapshot. */
  function started(naming: Partial<NamingConfig> = {}, snapshot: Record<string, string> = { clonedFrom: "app_dev" }) {
    const project = setup([], naming);
    const { baseDbName, snapshotDbName } = project.ctx.naming;

    project.pg.dbs.add(baseDbName).add(snapshotDbName).add(DB);
    project.pg.comments.set(snapshotDbName, { kind: "snapshot", ...snapshot, startId });
    project.pg.comments.set(DB, { clonedFrom: snapshotDbName, start: startId });

    return project;
  }

  it.each<[string, Partial<NamingConfig>]>([
    ["the base", { baseDbName: `start_app_dev_${startId}` }],
    ["the snapshot", { snapshotDbName: `start_app_dev_${startId}` }],
    ["a backup", { backupInfix: "_app_", baseDbName: "start" }],
  ])("is refused the name of %s", async (_name, naming) => {
    const { ctx, pg } = started(naming);

    await expect(refreshSnapshot(ctx)).rejects.toThrow(`the name "start_app_dev_${startId}" for a starting copy collides`);
    expect(pg.dbs).toContain(ctx.naming.baseDbName);
    expect(pg.dbs).toContain(ctx.naming.snapshotDbName);
  });

  it("is named after the base it was taken of: this one, when it does not say", async () => {
    const other = started({}, { clonedFrom: "app" });

    await refreshSnapshot(other.ctx);
    expect(other.pg.dbs).toContain(`start_app_${startId}`);

    const unsaid = started({}, {});

    await refreshSnapshot(unsaid.ctx);
    expect(unsaid.pg.dbs).toContain(`start_app_dev_${startId}`);
  });

  it("is not made when no branch began with it", async () => {
    const { ctx, pg } = started();

    pg.dbs.delete(DB);
    await refreshSnapshot(ctx);
    expect([...pg.dbs].sort()).toEqual(["app_dev", "app_snap"]);
  });

  it("leaves the snapshot with what was known of it when the update fails after all", async () => {
    const { ctx, pg } = started({}, { clonedFrom: "app_dev", snapshotAt: "2026-01-01T00:00:00.000Z", syncPoint: "point-1" });

    ctx.snapshotSync = {
      check: () => Promise.resolve(null),
      readPoint: () => Promise.resolve("point-2"),
      readStartPoint: () => Promise.resolve("server/1"),
      update: () => Promise.reject(new Error("base's schema changed")),
    };

    pg.clients.add("app_dev");
    ctx.tools = { dumpRestore: () => Promise.reject(new Error("pg_dump not found")) };
    await createWorktreeDb(ctx, "app_dev_wt_y");

    const { startId: next, ...known } = await readDbMeta(pg, "app_snap");

    expect(known).toEqual({ clonedFrom: "app_dev", kind: "snapshot", snapshotAt: "2026-01-01T00:00:00.000Z", syncPoint: "point-1" });
    expect(next).not.toBe(startId);
    expect(await readDbMeta(pg, `start_app_dev_${startId}`)).toMatchObject({ startId, syncPoint: "point-1" });
    expect(await readDbMeta(pg, "app_dev_wt_y")).toMatchObject({ start: next });
  });
});

describe("the swap at the end of a copy", () => {
  it("leaves the snapshot alone when the finished copy is gone", async () => {
    const { ctx, pg } = setup(["app_dev", "app_snap"]);

    pg.applied.set("app_snap", ["old"]);

    ctx.connector = interceptQueries(pg, (run, text, values) => {
      // Another branchkit's, which has just dropped it to make its own.
      if (text.startsWith("SELECT 1 FROM pg_database") && values?.[0] === "app_snap_next") {
        pg.dbs.delete("app_snap_next");
      }

      return run(text, values);
    });

    await expect(refreshSnapshot(ctx)).rejects.toThrow('the finished copy "app_snap_next" is gone — "app_snap" was left as it was');
    expect(pg.applied.get("app_snap")).toEqual(["old"]);
  });

  it("is done when it runs again because the connection was lost right after it", async () => {
    const { ctx, pg } = setup(["app_dev"]);

    pg.applied.set("app_dev", ["new"]);
    const { connector } = ctx;

    ctx.connector = {
      withClient: (database, fn) =>
        connector.withClient(database, async (client) => {
          let renamed = false;

          const result = await fn({
            query: async (text, values) => {
              const rows = await client.query(text, values);

              renamed ||= text.includes('RENAME TO "app_snap"');

              return rows as never;
            },
          });

          // As the pooled connector does when it never heard back.
          return renamed ? fn(client) : result;
        }),
    };

    await refreshSnapshot(ctx);
    expect(pg.applied.get("app_snap")).toEqual(["new"]);
  });

  it("is done when base was not there and only the answer to its rename got lost", async () => {
    const { ctx, pg } = setup(["app_snap", BACKUP]);

    pg.applied.set(BACKUP, ["saved"]);

    ctx.connector = interceptQueries(pg, async (run, text, values) => {
      const result = await run(text, values);

      if (text.includes('RENAME TO "app_dev"')) {
        throw new Error("connection lost");
      }

      return result;
    });

    await restoreBackupDb(ctx, BACKUP, "/main");
    expect([pg.applied.get("app_dev"), pg.applied.get("app_snap")]).toEqual([["saved"], ["saved"]]);
  });

  it("is not tried again after an error that has nothing to do with clients", async () => {
    const { ctx, events, pg } = setup(["app_dev", "app_snap", DB]);
    let attempts = 0;

    ctx.connector = interceptQueries(pg, (run, text, values) => {
      if (text.includes('RENAME TO "app_dev"')) {
        attempts += 1;

        return Promise.reject(new Error("permission denied"));
      }

      return run(text, values);
    });

    await expect(promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: DB, worktreePath: "/w/x" })).rejects.toThrow(
      "permission denied"
    );

    expect(attempts).toBe(1);

    expect(events.filter((event) => event.type === "error").map((event) => event.data)).toEqual([
      "promote failed: app_dev was not replaced and is as it was.",
    ]);
  });

  it("says nothing about a base that was not there, whichever half fails", async () => {
    for (const [name, errors] of [
      ["app_dev", []],
      ["app_snap", ["app_dev was replaced, but app_snap was not: refresh it before you make new branches."]],
    ] as const) {
      const { ctx, events, pg } = setup(["app_snap", BACKUP]);

      ctx.connector = interceptQueries(pg, (run, text, values) =>
        text.includes(`RENAME TO "${name}"`) ? Promise.reject(new Error("permission denied")) : run(text, values)
      );

      await expect(restoreBackupDb(ctx, BACKUP, "/main")).rejects.toThrow("permission denied");
      expect(events.filter((event) => event.type === "error").map((event) => event.data)).toEqual(errors);
    }
  });
});

describe("the old base, once it is a backup", () => {
  const request = { mainWorktreePath: "/main", source: DB, worktreePath: "/w/x" };

  it("loses its replication slots, or says that it could not", async () => {
    const { ctx, messages, pg } = setup(["app_dev", "app_snap", DB]);

    pg.slots.set("app_dev", ["to_warehouse"]).set("other", ["theirs"]);
    const backup = await promoteWorktreeDb(ctx, request);

    expect(pg.dbs).toContain(backup);
    expect([...pg.slots]).toEqual([["other", ["theirs"]]]);
    expect(messages()).not.toContain("replication");

    const inUse = setup(["app_dev", "app_snap", DB]);

    inUse.ctx.connector = interceptQueries(inUse.pg, (run, text, values) =>
      text.includes("pg_drop_replication_slot") ? Promise.reject(new Error("slot is active")) : run(text, values)
    );

    const kept = await promoteWorktreeDb(inUse.ctx, request);

    expect(inUse.messages()).toContain(`warning: could not drop the replication slots of "${kept}": slot is active`);
  });

  it("is made on Postgres 14 too, which records no collation version", async () => {
    const { ctx, pg } = setup(["app_dev", "app_snap", DB]);

    pg.serverVersionNum = 140_010;
    expect(pg.dbs).toContain(await promoteWorktreeDb(ctx, request));
  });

  it("is only talked about when there was one", async () => {
    const { ctx, messages } = setup([BACKUP]);

    await restoreBackupDb(ctx, BACKUP, "/main");
    expect(messages()).toContain(`replace app_dev with ${BACKUP} (rename)`);
    expect(messages()).not.toMatch(/previous base preserved|keep the old one/);

    const kept = setup(["app_dev", DB]);
    const backup = await promoteWorktreeDb(kept.ctx, request);

    expect(kept.messages()).toContain(`replace app_dev with ${DB}, keep the old one as ${backup} (rename)`);
    expect(kept.messages()).toContain(`previous base preserved as "${backup}"`);
  });
});

describe("our own connection to a finished copy", () => {
  it("is waited for before the copy becomes base: Postgres would refuse the rename", async () => {
    const { ctx, pg } = setup(["app_dev", "app_snap", DB]);

    const sync: SnapshotSync = {
      check: () => Promise.resolve(null),
      // It connects to the database, and the server takes a moment to notice that it left.
      readPoint: (db) => {
        pg.clients.add(db);

        return Promise.resolve("point");
      },
      readStartPoint: () => Promise.resolve("server/1"),
      update: () => Promise.resolve("point"),
    };

    ctx.snapshotSync = sync;

    ctx.connector = interceptQueries(pg, async (run, text, values) => {
      const result = await run(text, values);

      if (text.startsWith("SELECT 1 FROM pg_stat_activity")) {
        pg.clients.delete(String(values?.[0]));
      }

      return result;
    });

    await promoteWorktreeDb(ctx, { mainWorktreePath: "/main", source: DB, worktreePath: "/w/x" });
    expect(await readDbMeta(pg, "app_dev")).toMatchObject({ promotedFrom: DB });
  });
});

describe("a clone", () => {
  it("does not wait for the lock when the database is there already", async () => {
    const { ctx } = setup(["app_dev", "app_snap", DB]);

    ctx.withLock = () => Promise.reject(new Error("held by another branchkit"));
    await ensureWorktreeDb(ctx, DB);
  });

  it("has no half of a worktree link when it is made again", async () => {
    for (const half of [{ worktreePath: "/w/x" }, { worktreeToken: LINK.worktreeToken }] as Record<string, string>[]) {
      const { ctx, pg } = setup(["app_dev", "app_snap", DB]);

      pg.comments.set(DB, { clonedFrom: "app_snap", ...half });
      await createWorktreeDb(ctx, DB);
      expect(Object.keys(await readDbMeta(pg, DB)).sort()).toEqual(["clonedAt", "clonedFrom", "kind"]);
    }
  });

  it("is taken from the snapshot as it is, without a word, when there is no base", async () => {
    const { ctx, messages, pg } = setup(["app_snap"]);
    const never = () => Promise.reject(new Error("not called"));

    ctx.snapshotSync = { check: never, readPoint: never, readStartPoint: () => Promise.resolve("server/1"), update: never };
    pg.comments.set("app_snap", { clonedFrom: "app_dev", kind: "snapshot", syncPoint: "point-1" });
    await createWorktreeDb(ctx, DB);
    expect(pg.dbs).toContain(DB);
    expect(messages()).not.toContain("warning");
  });

  it("says that the age of the snapshot is unknown when it can't be updated", async () => {
    const { ctx, messages, pg } = setup(["app_dev", "app_snap"]);

    pg.comments.set("app_snap", { kind: "snapshot" });
    pg.clients.add("app_dev");

    ctx.snapshotSync = {
      check: () => Promise.resolve(null),
      readPoint: () => Promise.reject(new Error("no")),
      readStartPoint: () => Promise.resolve("server/1"),
      update: () => Promise.resolve("point"),
    };

    ctx.tools = { dumpRestore: () => Promise.reject(new Error("pg_dump not found")) };
    await createWorktreeDb(ctx, DB);
    expect(messages()).toContain("with app_dev's data from an unknown time: pg_dump not found");
  });
});

describe("a database that is not there", () => {
  it("is named in the refusal of a checkpoint and a fork, before Postgres is asked to copy it", async () => {
    const { changes, ctx } = setup([]);

    await expect(saveCheckpoint(ctx, DB, "good")).rejects.toThrow(`"${DB}" does not exist — nothing to checkpoint`);
    await expect(forkWorktreeDb(ctx, DB, "app_dev_wt_fork")).rejects.toThrow(`cannot fork from "${DB}": it does not exist`);
    expect(changes()).toEqual([]);
  });
});

describe("promoteWorktreeDb", () => {
  const request = { mainWorktreePath: "/nowhere", source: DB, worktreePath: "/w/x" };

  it("does not take the base or the snapshot for a branch", async () => {
    const { ctx } = setup(["app_dev", "app_snap"]);

    for (const source of ["app_dev", "app_snap"]) {
      await expect(promoteWorktreeDb(ctx, { ...request, source })).rejects.toThrow(`refusing to promote "${source}" onto itself`);
    }
  });

  it("says that nothing guards it only when nothing does, and where it looked for migrations", async () => {
    const without = setup(["app_dev", "app_snap", DB]);

    await promoteWorktreeDb(without.ctx, request);
    expect(without.messages()).toContain("no migration adapter — cannot verify schema safety");
    expect(without.messages()).toContain(`copy ${DB} (pg_dump | pg_restore)`);

    const guarded = setup(["app_dev", "app_snap", DB]);

    guarded.ctx.migrations = new PrismaMigrationAdapter("db/migrations");

    await expect(promoteWorktreeDb(guarded.ctx, request)).rejects.toThrow(
      'no readable migrations at "db/migrations" in the main checkout (/nowhere)'
    );

    expect(guarded.messages()).not.toContain("no migration adapter");
  });
});

describe("a snapshot that is only known by its migrations", () => {
  /** A project with Prisma and no snapshotSync, like the app's. */
  function tracked(base: string[] | "error", snapshot: string[]) {
    const project = setup(["app_dev", "app_snap"]);

    project.ctx.migrations = new PrismaMigrationAdapter();
    project.pg.applied.set("app_dev", base).set("app_snap", snapshot);

    return project;
  }

  it("is refreshed when base has other migrations, whichever of the two has more", async () => {
    for (const [base, snapshot, text] of [
      [["one", "two"], ["one"], "(1 behind, 0 ahead) — refreshing before clone:\ntwo"],
      [["one"], ["one", "squashed"], "(0 behind, 1 ahead) — refreshing before clone:\nsquashed"],
    ] as const) {
      const { ctx, messages, pg } = tracked([...base], [...snapshot]);

      await createWorktreeDb(ctx, DB);
      expect(messages()).toContain(`snapshot drifted from base ${text}`);
      expect(pg.applied.get(DB)).toEqual(base);
    }
  });

  it("is used as it is when they are the same, and with a warning when they can't be read", async () => {
    const same = tracked(["one"], ["one"]);

    await createWorktreeDb(same.ctx, DB);
    expect(same.messages()).not.toMatch(/drifted|warning/);

    const unknown = tracked("error", ["one"]);

    await createWorktreeDb(unknown.ctx, DB);
    expect(unknown.messages()).toContain("warning: could not compare base/snapshot migrations — using snapshot as-is");
    expect(unknown.pg.applied.get(DB)).toEqual(["one"]);
  });

  it("is used without a word in a project that has none", async () => {
    const { ctx, messages } = setup(["app_dev", "app_snap"]);

    await createWorktreeDb(ctx, DB);
    expect(messages()).not.toContain("warning");
  });
});

describe("restoreBackupDb", () => {
  it("only says that the backup is behind when it is", async () => {
    const { ctx, messages, pg } = setup(["app_dev", BACKUP]);

    ctx.migrations = new PrismaMigrationAdapter();
    pg.applied.set(BACKUP, ["one"]);
    await restoreBackupDb(ctx, BACKUP, "/nowhere");
    expect(messages()).not.toContain("behind the main checkout");
    expect(messages()).toContain(`copy ${BACKUP} (TEMPLATE)`);
  });
});

describe("a copy on the oldest server that can choose how", () => {
  it("copies the files, which Postgres 15 no longer does by itself", async () => {
    const { ctx, pg } = setup(["app_dev", "app_snap"]);

    pg.serverVersionNum = 150_000;
    await createWorktreeDb(ctx, DB);
    expect(pg.sqlLog).toContain(`CREATE DATABASE "app_snap_next" TEMPLATE "app_snap" STRATEGY FILE_COPY;`);
  });
});

describe("linkWorktreeDb", () => {
  it("notes that the worktree of a current link is back", async () => {
    const { ctx, pg } = setup([DB]);

    for (const gone of ["leftOverSince", "worktreeRemovedAt"]) {
      pg.comments.set(DB, { clonedFrom: "app_snap", kind: "branch", ...LINK, [gone]: "2026-01-01T00:00:00.000Z" });
      await linkWorktreeDb(ctx, DB, LINK);
      expect(await readDbMeta(pg, DB)).toEqual({ clonedFrom: "app_snap", kind: "branch", ...LINK });
    }
  });
});

describe("noteLeftOver", () => {
  const SINCE = "2026-01-01T00:00:00.000Z";

  it("keeps the rest of what the database says, and takes it back", async () => {
    const { ctx, pg } = setup([DB]);

    pg.comments.set(DB, { clonedFrom: "app_snap", kind: "branch", ...LINK });
    const seen = await readDbMeta(pg, DB);

    expect(await noteLeftOver(ctx, { meta: seen, name: DB }, SINCE)).toBe(true);
    const noted = await readDbMeta(pg, DB);

    expect(noted).toEqual({ ...seen, leftOverSince: SINCE });
    expect(await noteLeftOver(ctx, { meta: noted, name: DB }, null)).toBe(true);
    expect(await readDbMeta(pg, DB)).toEqual(seen);
  });

  it("changes nothing once a worktree has it", async () => {
    const { changes, ctx, pg } = setup([DB]);

    pg.comments.set(DB, { clonedFrom: "app_snap", kind: "branch", ...LINK });
    expect(await noteLeftOver(ctx, { meta: { clonedFrom: "app_snap", kind: "branch" }, name: DB }, SINCE)).toBe(false);
    expect(changes()).toEqual([]);
  });
});

describe("an uninstall", () => {
  const SHADOW = "app_dev_wt_x_shadow";
  const CHECKPOINT = "ckpt_app_dev_wt_x_good";

  const project = () => {
    const made = setup([NAMING.baseDbName, NAMING.snapshotDbName, DB, BACKUP, CHECKPOINT, SHADOW, "start_app_dev_1"]);

    made.pg.comments.set(NAMING.snapshotDbName, { clonedFrom: "app_dev", kind: "snapshot" });
    made.pg.comments.set(DB, { clonedFrom: "app_snap", kind: "branch" });
    made.pg.comments.set(CHECKPOINT, { checkpointName: "good", checkpointOf: DB });
    made.pg.comments.set(SHADOW, { shadowOf: DB });
    made.pg.comments.set("start_app_dev_1", { clonedFrom: "app_dev", startId: "1" });

    return made;
  };

  const kinds = async (pg: FakePg): Promise<Record<string, string>> =>
    Object.fromEntries((await listProjectDbs(pg, NAMING, null)).own.map(({ kind, name }) => [name, kind]));

  it("knows what each database is, and which are not of the project", async () => {
    const { pg } = project();

    const others: Array<[string, Record<string, string>]> = [
      ["app_dev_bak_old", {}],
      ["app_dev_wt_mine", {}],
      ["app_dev_wt_tools", {}],
      ["tools_snap", { clonedFrom: "app_dev_wt_tools", kind: "snapshot" }],
      ["start_other_1", { clonedFrom: "other", startId: "1" }],
      ["ckpt_other_x_good", { checkpointName: "good", checkpointOf: "other_x" }],
    ];

    for (const [name, meta] of others) {
      pg.dbs.add(name);
      pg.comments.set(name, meta);
    }

    // Its branch is gone.
    pg.dbs.add("ckpt_app_dev_wt_gone_good");
    pg.comments.set("ckpt_app_dev_wt_gone_good", { checkpointName: "good", checkpointOf: "app_dev_wt_gone" });

    expect(await kinds(pg)).toEqual({
      [BACKUP]: "backup",
      [CHECKPOINT]: "checkpoint",
      [DB]: "branch",
      [NAMING.snapshotDbName]: "copy",
      [SHADOW]: "copy",
      ckpt_app_dev_wt_gone_good: "checkpoint",
      start_app_dev_1: "copy",
    });
  });

  it.each([{}, { clonedFrom: "app", kind: "snapshot" }])("leaves a snapshot that is not of this base: %o", async (meta) => {
    const { pg } = project();

    pg.comments.set(NAMING.snapshotDbName, meta as Record<string, string>);
    expect(await kinds(pg)).not.toHaveProperty(NAMING.snapshotDbName);
  });

  it("drops only what was agreed to and is the project's, checkpoints first", async () => {
    const { ctx, pg } = project();

    pg.dbs.add("app_dev_wt_mine");
    const agreed = [NAMING.baseDbName, "app_dev_wt_mine", NAMING.snapshotDbName, BACKUP, DB, CHECKPOINT, "gone"];

    expect(await dropProjectDbs(ctx, null, agreed)).toEqual({ dropped: [CHECKPOINT, DB, BACKUP, NAMING.snapshotDbName], failed: [] });
    expect([...pg.dbs].toSorted()).toEqual([NAMING.baseDbName, "app_dev_wt_mine", SHADOW, "start_app_dev_1"]);
  });

  it("drops nothing when one is pinned", async () => {
    const { changes, ctx, pg } = project();

    pg.comments.set(BACKUP, PINNED);
    await expect(dropProjectDbs(ctx, null, [DB, BACKUP])).rejects.toMatchObject({ code: "PROTECTED" });
    expect(changes()).toEqual([]);
  });

  it("goes on after one that can't be dropped", async () => {
    const { ctx } = project();
    const error = new Error("disk on fire");

    const connector = interceptQueries(ctx.connector, (run, text, values) =>
      text.startsWith("DROP") && text.includes(`"${DB}"`) ? Promise.reject(error) : run(text, values)
    );

    expect(await dropProjectDbs({ ...ctx, connector }, null, [DB, BACKUP])).toEqual({ dropped: [BACKUP], failed: [{ error, name: DB }] });
  });

  it("keeps what a database that stays began with", async () => {
    const { ctx, pg } = project();

    pg.comments.set(NAMING.snapshotDbName, { clonedFrom: "app_dev", kind: "snapshot", startId: "2" });
    pg.comments.set(DB, { clonedFrom: "app_snap", kind: "branch", start: "2" });

    const connector = interceptQueries(ctx.connector, (run, text, values) =>
      text.startsWith("DROP") && text.includes(`"${DB}"`) ? Promise.reject(new Error("disk on fire")) : run(text, values)
    );

    const { dropped, failed } = await dropProjectDbs({ ...ctx, connector }, null, [DB, NAMING.snapshotDbName, "start_app_dev_1"]);

    expect(dropped).toEqual(["start_app_dev_1"]);
    expect(failed.map(({ name }) => name)).toEqual([DB, NAMING.snapshotDbName]);
    expect(failed[1].error).toMatchObject({ code: "IN_USE", message: `${DB} began with it, and a merge needs that` });

    // Of another project.
    pg.dbs.add("start_app_dev_1");
    pg.comments.set("start_app_dev_1", { clonedFrom: "app_dev", startId: "1" });
    pg.dbs.add("other_dev_x");
    pg.comments.set("other_dev_x", { clonedFrom: "other_snapshot", start: "1" });
    const { needed, own } = await listProjectDbs(pg, NAMING, null);

    expect(needed).toEqual(["start_app_dev_1"]);
    expect(own.map(({ name }) => name)).not.toContain("start_app_dev_1");
    expect(own.map(({ name }) => name)).toContain(NAMING.snapshotDbName);
  });

  it("takes its own note off the base, and leaves a comment of the user's", async () => {
    const { changes, ctx, pg } = project();

    await forgetBase(ctx);
    expect(changes()).toEqual([]);
    pg.comments.set(NAMING.baseDbName, { kind: "base", promotedAt: "2026-01-01T00:00:00.000Z" });
    await forgetBase(ctx);
    expect(pg.comments.has(NAMING.baseDbName)).toBe(false);
  });

  it("does not take the backup or a staging copy of a base with a long name for another base", async () => {
    const base = "the_shop_with_a_very_long_name_that_goes_on_and_on_dev";
    const naming = defaultNamingForBase(base);
    const { pg } = setup([], naming);

    for (const name of [base, backupDbName("20260101000000", naming), ...Object.values(stagingDbNames(naming))]) {
      pg.dbs.add(name);
    }

    pg.dbs.add(`${naming.devDbPrefix}a`);
    pg.comments.set(`${naming.devDbPrefix}a`, { clonedFrom: naming.snapshotDbName, kind: "branch" });
    const { own, unsure } = await listProjectDbs(pg, naming, null);

    expect(unsure).toBeNull();
    expect(own.map(({ name }) => name)).toContain(`${naming.devDbPrefix}a`);
  });

  it("leaves what can be of another base with the same names, unless its record names this clone", async () => {
    const REPO = "repo_aaaaaaaaaaaa@/code/shop/.git";
    const naming = defaultNamingForBase("shop");
    const branch = (worktreeRepo?: string) => ({ clonedFrom: "shop_snapshot", kind: "branch", ...(worktreeRepo && { worktreeRepo }) });

    const { ctx, pg } = setup([], naming);

    for (const [name, meta] of Object.entries<Record<string, string>>({
      ckpt_shop_dev_a_good: { checkpointName: "good", checkpointOf: "shop_dev_a" },
      ckpt_shop_dev_b_good: { checkpointName: "good", checkpointOf: "shop_dev_b" },
      shop: {},
      shop_bak_20260101000000: {},
      shop_dev_a: branch(REPO),
      shop_dev_a_shadow: { shadowOf: "shop_dev_a" },
      shop_dev_b: branch("repo_bbbbbbbbbbbb@/code/other/.git"),
      shop_dev_old: branch(),
      shop_snapshot: { clonedFrom: "shop", kind: "snapshot" },
    })) {
      pg.dbs.add(name);
      pg.comments.set(name, meta);
    }

    const unsure = ["ckpt_shop_dev_b_good", "shop_dev_b", "shop_dev_old"];

    expect((await listProjectDbs(pg, naming, REPO)).unsure).toBeNull();
    pg.dbs.add("shop_development");
    const listed = await listProjectDbs(pg, naming, REPO);

    expect(listed.unsure).toMatchObject({ base: "shop_development" });
    expect(listed.unsure?.names.toSorted()).toEqual(unsure);
    expect((await listProjectDbs(pg, naming, null)).unsure?.names).toHaveLength(6);

    await dropProjectDbs(ctx, REPO, [...pg.dbs]);
    expect([...pg.dbs].toSorted()).toEqual(["shop", "shop_development", ...unsure].toSorted());

    // The other base is gone, but the snapshot is of that one.
    pg.dbs.delete("shop_development");
    pg.dbs.add("shop_snapshot");
    pg.comments.set("shop_snapshot", { clonedFrom: "shop_development", kind: "snapshot" });
    expect((await listProjectDbs(pg, naming, REPO)).own).toEqual([]);
    pg.comments.set("shop_snapshot", { kind: "snapshot" });
    expect((await listProjectDbs(pg, naming, REPO)).unsure).toBeNull();
  });
});
