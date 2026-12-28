import { describe, expect, it } from "vitest";

import { NoneAdapter } from "./adapters/none";
import { isRefusalError } from "./errors";
import type { WorktreeOpEvent } from "./pg-ports";
import { FakePg } from "./testing/fake-pg";
import {
  checkpointDbName,
  cutCheckpointDbName,
  defaultNamingForBase,
  findOrphanDbNames,
  isBackupDbName,
  isWorktreeCloneDbName,
  MAX_IDENTIFIER_LENGTH,
  type NamingConfig,
  slugifyCheckpointName,
} from "./worktree-naming";
import {
  dropCheckpoint,
  dropCheckpointsOf,
  existingCheckpoint,
  forkWorktreeDb,
  listCheckpoints,
  listManagedDbs,
  listWorktreeDbs,
  restoreCheckpoint,
  saveCheckpoint,
  type WorktreeOpsContext,
} from "./worktree-ops";

const NAMING: NamingConfig = { backupInfix: "_bak_", baseDbName: "app_dev", devDbPrefix: "app_dev_wt_", snapshotDbName: "app_snap" };
const DB = "app_dev_wt_feature";
const CKPT = "ckpt_app_dev_wt_feature_good";

function setup(dbs: string[] = [DB]): { ctx: WorktreeOpsContext; events: WorktreeOpEvent[]; pg: FakePg } {
  const pg = new FakePg();

  for (const db of ["app_dev", "app_snap", ...dbs]) {
    pg.dbs.add(db);
  }

  const events: WorktreeOpEvent[] = [];

  return { ctx: { connector: pg, migrations: new NoneAdapter(), naming: NAMING, onEvent: (e) => events.push(e), tools: pg }, events, pg };
}

describe("checkpoint naming", () => {
  it("slugifies a typed label", () => {
    expect(slugifyCheckpointName(" Before Migration! ")).toBe("before_migration");
    expect(slugifyCheckpointName("!!!")).toBe("");
  });

  it("derives ckpt_<parent>_<slug>, truncating the parent to fit the identifier limit", () => {
    expect(checkpointDbName(DB, "good")).toBe(CKPT);
    const longParent = `app_dev_wt_${"x".repeat(52)}`;

    expect(longParent).toHaveLength(MAX_IDENTIFIER_LENGTH);
    const name = checkpointDbName(longParent, "before_migration");

    expect(name).toHaveLength(MAX_IDENTIFIER_LENGTH);
    expect(name).toMatch(/^ckpt_app_dev_wt_x+_[0-9a-f]{8}_before_migration$/);
    expect(checkpointDbName(`${longParent.slice(0, -1)}y`, "before_migration")).not.toBe(name);
  });

  it("still finds, restores and drops a checkpoint of a long name that an older version made, and doesn't save it twice", async () => {
    const { ctx, pg } = setup();
    const long = `app_dev_wt_${"x".repeat(52)}`;
    const old = cutCheckpointDbName(long, "good");

    pg.dbs.add(long).add(old);
    pg.comments.set(long, { clonedFrom: "app_snap" }).set(old, { checkpointName: "good", checkpointOf: long });

    await expect(saveCheckpoint(ctx, long, "good")).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
    await expect(existingCheckpoint(ctx, long, "good")).resolves.toBe(old);
    await restoreCheckpoint(ctx, long, "good");
    expect(pg.comments.get(long)).toMatchObject({ restoredFrom: old });
    await dropCheckpoint(ctx, long, "good");
    expect(pg.dbs.has(old)).toBe(false);
    // The branch that starts the same has its own.
    await expect(existingCheckpoint(ctx, `${long.slice(0, -1)}y`, "good")).rejects.toMatchObject({ code: "NO_CHECKPOINT" });
  });

  it.each([NAMING, defaultNamingForBase("app_development"), defaultNamingForBase("myapp_dev")])(
    "stays outside the worktree-clone, orphan and backup namespaces ($baseDbName)",
    (naming) => {
      const name = checkpointDbName(`${naming.devDbPrefix}feature`, "good");

      expect(isWorktreeCloneDbName(name, naming)).toBe(false);
      expect(isBackupDbName(name, naming)).toBe(false);
      expect(findOrphanDbNames([name], [], naming)).toEqual([]);
    }
  );
});

describe("saveCheckpoint", () => {
  it("copies the live worktree DB via TEMPLATE and stamps provenance", async () => {
    const { ctx, events, pg } = setup();

    await expect(saveCheckpoint(ctx, DB, "Good")).resolves.toBe(CKPT);

    expect(pg.sqlLog).toContain(`CREATE DATABASE "app_snap_next" TEMPLATE "${DB}" STRATEGY FILE_COPY;`);
    expect(pg.sqlLog.some((sql) => sql.includes("pg_terminate_backend") && sql.includes(`'${DB}'`))).toBe(true);
    expect(pg.comments.get(CKPT)).toMatchObject({ checkpointName: "good", checkpointOf: DB });
    expect(events.map((e) => e.type)).toEqual(["step:start", "step:done"]);
  });

  it("is invisible to the worktree-clone and managed-database catalogs", async () => {
    const { ctx, pg } = setup();

    await saveCheckpoint(ctx, DB, "good");

    expect(await listWorktreeDbs(pg, NAMING)).toEqual([DB]);
    expect((await listManagedDbs(pg, NAMING)).map((db) => db.name)).not.toContain(CKPT);
  });

  it("never overwrites: an existing checkpoint of that name refuses", async () => {
    const { ctx } = setup();

    await saveCheckpoint(ctx, DB, "good");
    await expect(saveCheckpoint(ctx, DB, "good")).rejects.toThrow(/already has a checkpoint "good"/);
  });

  it("refuses a name already taken by a database that is not this branch's checkpoint", async () => {
    const { ctx, pg } = setup([DB, CKPT]);

    pg.comments.set(CKPT, { checkpointName: "good", checkpointOf: "app_dev_wt_other" });
    await expect(saveCheckpoint(ctx, DB, "good")).rejects.toThrow(/is not a checkpoint of/);
    expect(pg.comments.get(CKPT)?.checkpointOf).toBe("app_dev_wt_other");
  });

  it("refuses a missing database and unusable names", async () => {
    const { ctx } = setup([]);

    await expect(saveCheckpoint(ctx, DB, "good")).rejects.toThrow(/does not exist/);
    await expect(saveCheckpoint(ctx, DB, "!!!")).rejects.toThrow(/must contain 1-24/);
    await expect(saveCheckpoint(ctx, DB, "x".repeat(25))).rejects.toSatisfy(isRefusalError);
  });

  it("refuses when the project's own naming swallows the checkpoint prefix", async () => {
    const { ctx, pg } = setup();

    ctx.naming = { backupInfix: "_bak_", baseDbName: "proj", devDbPrefix: "ckpt_", snapshotDbName: "proj_snap" };
    pg.dbs.add("ckpt_feature");
    await expect(saveCheckpoint(ctx, "ckpt_feature", "good")).rejects.toThrow(/collides with this project's database naming/);
  });
});

describe("restoreCheckpoint", () => {
  it("puts back which merges there were, with the data of them", async () => {
    const { ctx, pg } = setup();
    const one = { mergedAt: "2026-01-02T00:00:00.000Z", mergedFrom: "app_dev", merges: "2026-01-02T00:00:00.000Z" };
    const two = { ...one, mergedAt: "2026-01-03T00:00:00.000Z", merges: `${one.merges} 2026-01-03T00:00:00.000Z` };

    await saveCheckpoint(ctx, DB, "none");
    pg.comments.set(DB, one);
    await saveCheckpoint(ctx, DB, "good");
    expect(pg.comments.get(CKPT)).toMatchObject(one);
    pg.comments.set(DB, two);
    await restoreCheckpoint(ctx, DB, "good");
    expect(pg.comments.get(DB)).toMatchObject(one);
    await restoreCheckpoint(ctx, DB, "none");
    expect(pg.comments.get(DB)).not.toHaveProperty("mergedAt");
    expect(pg.comments.get(DB)).not.toHaveProperty("merges");
  });

  it("rolls the database back in place and keeps its provenance", async () => {
    const { ctx, pg } = setup();

    pg.comments.set(DB, { clonedAt: "2026-01-01T00:00:00.000Z", clonedFrom: "app_snap" });
    await saveCheckpoint(ctx, DB, "good");
    pg.sqlLog.length = 0;

    await restoreCheckpoint(ctx, DB, "good");

    expect(pg.sqlLog).toContain(`ALTER DATABASE "${DB}" RENAME TO "app_snap_next_base";`);
    expect(pg.sqlLog).toContain(`CREATE DATABASE "app_snap_next" TEMPLATE "${CKPT}" STRATEGY FILE_COPY;`);
    expect(pg.comments.get(DB)).toMatchObject({ clonedAt: "2026-01-01T00:00:00.000Z", clonedFrom: "app_snap", restoredFrom: CKPT });
    expect(pg.dbs.has(CKPT)).toBe(true);
  });

  it("refuses while the database is pinned, leaving it untouched", async () => {
    const { ctx, pg } = setup();

    await saveCheckpoint(ctx, DB, "good");
    pg.comments.set(DB, { protectedAt: "2026-01-01T00:00:00.000Z" });
    pg.sqlLog.length = 0;

    await expect(restoreCheckpoint(ctx, DB, "good")).rejects.toThrow(/it is protected/);
    expect(pg.sqlLog.some((sql) => sql.startsWith("DROP DATABASE"))).toBe(false);
  });

  it("refuses a checkpoint that does not exist or belongs to another branch", async () => {
    const { ctx, pg } = setup([DB, CKPT]);

    await expect(restoreCheckpoint(ctx, DB, "nope")).rejects.toThrow(/has no checkpoint "nope"/);
    pg.comments.set(CKPT, { checkpointName: "good", checkpointOf: "app_dev_wt_other" });
    await expect(restoreCheckpoint(ctx, DB, "good")).rejects.toSatisfy(isRefusalError);
  });
});

describe("dropCheckpoint / dropCheckpointsOf / listCheckpoints", () => {
  it("only lists a database that says of itself what it is a checkpoint of, and how it is called", async () => {
    const { ctx, pg } = setup([DB, "ckpt_no_name", "ckpt_no_owner", CKPT]);

    pg.comments.set("ckpt_no_name", { checkpointOf: DB });
    pg.comments.set("ckpt_no_owner", { checkpointName: "good" });
    pg.comments.set(CKPT, { checkpointName: "good", checkpointOf: DB });

    for (const dbName of [undefined, DB]) {
      expect(await listCheckpoints(pg, ctx.naming, dbName)).toEqual([{ dbName: CKPT, name: "good", of: DB, savedAt: null }]);
    }
  });

  it("drops one checkpoint, refusing an unknown one", async () => {
    const { ctx, pg } = setup();

    await saveCheckpoint(ctx, DB, "good");
    await expect(dropCheckpoint(ctx, DB, "nope")).rejects.toThrow(/has no checkpoint/);
    await dropCheckpoint(ctx, DB, "good");
    expect(pg.dbs.has(CKPT)).toBe(false);
  });

  it("drops only the given database's checkpoints", async () => {
    const { ctx, pg } = setup([DB, "app_dev_wt_other"]);

    await saveCheckpoint(ctx, DB, "one");
    await saveCheckpoint(ctx, DB, "two");
    await saveCheckpoint(ctx, "app_dev_wt_other", "keep");

    expect(await dropCheckpointsOf(ctx, DB)).toEqual(["one", "two"]);
    expect(pg.dbs.has("ckpt_app_dev_wt_other_keep")).toBe(true);
  });

  it("lists by provenance: this project's only, ignoring foreign and unmarked ckpt_ databases", async () => {
    const { ctx, pg } = setup([DB, "ckpt_unmarked", "ckpt_elsewhere"]);

    pg.comments.set("ckpt_elsewhere", { checkpointName: "x", checkpointOf: "other_project_dev_main" });
    await saveCheckpoint(ctx, DB, "good");

    const all = await listCheckpoints(pg, NAMING);

    expect(all).toEqual([{ dbName: CKPT, name: "good", of: DB, savedAt: expect.any(String) }]);
    expect(await listCheckpoints(pg, NAMING, "app_dev_wt_other")).toEqual([]);
  });
});

describe("forkWorktreeDb", () => {
  const FORK = "app_dev_wt_hotfix";

  it("creates the database from another worktree's database and records the parent", async () => {
    const { ctx, pg } = setup();

    await forkWorktreeDb(ctx, DB, FORK);

    expect(pg.sqlLog).toContain(`CREATE DATABASE "app_snap_next" TEMPLATE "${DB}" STRATEGY FILE_COPY;`);
    expect(pg.comments.get(FORK)).toMatchObject({ clonedFrom: DB });
  });

  it("links the fork to its worktree", async () => {
    const { ctx, pg } = setup();
    const link = { worktreePath: "/w/hotfix", worktreeToken: "wt_aaaaaaaaaaaa" };

    await forkWorktreeDb(ctx, DB, FORK, link);

    expect(pg.comments.get(FORK)).toMatchObject({ clonedFrom: DB, ...link });
  });

  it("never overwrites an existing database", async () => {
    const { ctx } = setup([DB, FORK]);

    await expect(forkWorktreeDb(ctx, DB, FORK)).rejects.toThrow(/already exists/);
  });

  it("refuses a missing source and an unclaimable target", async () => {
    const { ctx } = setup([]);

    await expect(forkWorktreeDb(ctx, DB, FORK)).rejects.toThrow(/does not exist/);
    await expect(forkWorktreeDb(ctx, DB, "app_snap")).rejects.toThrow(/snapshot database/);
    await expect(forkWorktreeDb(ctx, DB, NAMING.devDbPrefix)).rejects.toThrow(/no letters or digits/);
  });
});
