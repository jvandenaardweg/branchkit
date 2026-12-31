import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MigrationAdapter, PromoteTarget } from "./adapters/adapter";
import { DrizzleMigrationAdapter } from "./adapters/drizzle";
import { NoneAdapter } from "./adapters/none";
import { PrismaMigrationAdapter } from "./adapters/prisma";
import { isRefusalError } from "./errors";
import type { OnEvent, PgConnector, SnapshotSync, SqlClient, WorktreeOpEvent } from "./pg-ports";
import { FakePg, interceptQueries } from "./testing/fake-pg";
import { defaultNamingForBase, devDbNameForBranch, type NamingConfig } from "./worktree-naming";
import {
  assertNamingSafe,
  backupBase,
  backupBehindMain,
  createWorktreeDb,
  dropBackupDb,
  dropWorktreeDb,
  ensureShadowDb,
  ensureWorktreeDb,
  forkWorktreeDb,
  linkWorktreeDb,
  noteLeftBehind,
  listManagedDbs,
  listWorktreeDbsWithMeta,
  listWorktreeDbs,
  markWorktreeRemoved,
  assertPromoteSafe,
  promoteWorktreeDb,
  purgeProjectDbs,
  readDbMeta,
  readDbMetas,
  refreshSnapshot,
  repairCollation,
  restoreBackupDb,
  restoreCheckpoint,
  saveCheckpoint,
  setWorktreeDbAbout,
  setWorktreeDbProtected,
  sweepOrphanDbs,
  type WorktreeOpsContext,
} from "./worktree-ops";

const NAMING: NamingConfig = {
  baseDbName: "app_dev",
  snapshotDbName: "app_snap",
  devDbPrefix: "app_dev_wt_",
  backupInfix: "_bak_",
};

/** Migration adapter double with fully controllable disk + applied state. */
class FakeAdapter implements MigrationAdapter {
  readonly guardsPromote = true;
  readonly migrateCommand = null;
  readonly migrationsRelativePath = null;
  private readonly onDisk: Record<string, string[]>;
  private readonly appliedByDb: Record<string, string[] | null>;
  /** journalDirs received per db name in the last listAppliedMigrations call — for propagation assertions. */
  readonly journalDirsByDb: Record<string, readonly string[] | undefined> = {};
  constructor(onDisk: Record<string, string[]>, appliedByDb: Record<string, string[] | null>) {
    this.onDisk = onDisk;
    this.appliedByDb = appliedByDb;
  }
  hasMigrationsSource(): Promise<boolean> {
    return Promise.resolve(true);
  }
  listOnDiskMigrations(dir: string): Promise<string[]> {
    return Promise.resolve(this.onDisk[dir] ?? []);
  }
  listMigrationsOnRef(): Promise<string[]> {
    return Promise.resolve([]);
  }
  migrationsDir(dir: string): string {
    return dir;
  }
  readMigrationSql(): Promise<string | null> {
    return Promise.resolve(null);
  }
  listAppliedMigrations(_c: PgConnector, db: string, journalDirs?: readonly string[]): Promise<string[] | null> {
    this.journalDirsByDb[db] = journalDirs;

    return Promise.resolve(db in this.appliedByDb ? this.appliedByDb[db] : null);
  }
}

function makeCtx(pg: FakePg, migrations: MigrationAdapter): { ctx: WorktreeOpsContext; events: WorktreeOpEvent[] } {
  const events: WorktreeOpEvent[] = [];
  const onEvent: OnEvent = (e) => events.push(e);

  return { ctx: { connector: pg, tools: pg, naming: NAMING, migrations, onEvent }, events };
}

function logText(events: WorktreeOpEvent[]): string {
  return events.map((e) => e.data).join("\n");
}

/** What the comment of a branch database starts with, whatever else it says. */
const STAMP = { kind: "branch", version: 1 };

describe("listWorktreeDbs", () => {
  it("returns only databases matching the dev prefix, sorted", async () => {
    const pg = new FakePg();

    for (const n of ["app_dev", "app_snap", "app_dev_wt_b", "app_dev_wt_a", "unrelated"]) {
      pg.dbs.add(n);
    }

    expect(await listWorktreeDbs(pg, NAMING)).toEqual(["app_dev_wt_a", "app_dev_wt_b"]);
  });
});

describe("createWorktreeDb", () => {
  it("refuses the bare dev prefix an empty branch slug derives, before any clone", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    const bare = devDbNameForBranch("ñ/é", NAMING);

    expect(bare).toBe("app_dev_wt_");

    await expect(createWorktreeDb(ctx, bare)).rejects.toSatisfy(isRefusalError);
    await expect(ensureWorktreeDb(ctx, bare)).rejects.toThrow(/no letters or digits/);
    expect(pg.dbs.has(bare)).toBe(false);
  });

  it("refuses a branch-derived name that lands in the backup namespace", async () => {
    // Base ending in `_dev` puts `<base>_bak_` inside the dev prefix `<stem>_dev_`.
    const naming = defaultNamingForBase("myapp_dev");
    const pg = new FakePg();

    pg.dbs.add("myapp_dev");
    pg.dbs.add(naming.snapshotDbName);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    ctx.naming = naming;
    const dbName = devDbNameForBranch("bak/20260101000000", naming);

    expect(dbName).toBe("myapp_dev_bak_20260101000000");

    await expect(ensureWorktreeDb(ctx, dbName)).rejects.toThrow(/reserved for promote backups/);
    expect(pg.dbs.has(dbName)).toBe(false);
  });

  it("clones from snapshot via TEMPLATE and stamps provenance", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_snap", ["m1"]);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
    expect(pg.sqlLog.some((s) => s.includes('CREATE DATABASE "app_snap_next" TEMPLATE "app_snap"'))).toBe(true);
    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({ clonedFrom: "app_snap" });
    expect(pg.applied.get("app_dev_wt_x")).toEqual(["m1"]);
    // base and snapshot in sync -> no refresh dump.
    expect(pg.dumps).toEqual([]);
  });

  it("builds the snapshot when it is missing", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.applied.set("app_dev", ["m1"]);
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_snap")).toBe(true);
    expect(pg.dumps).toContainEqual({ from: "app_dev", to: "app_snap_next" });
    expect(logText(events)).toMatch(/snapshot "app_snap" missing/);
  });

  it("refuses to clone over the base or snapshot database", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(createWorktreeDb(ctx, "app_dev")).rejects.toThrow(/it is the base database/);
    await expect(createWorktreeDb(ctx, "app_dev")).rejects.toSatisfy(isRefusalError);

    await expect(createWorktreeDb(ctx, "app_snap")).rejects.toMatchObject({
      code: "NOT_A_BRANCH_DATABASE",
      message: expect.stringMatching(/it is the snapshot database/),
    });

    // No DROP/TEMPLATE ever ran against the reserved names.
    expect(pg.sqlLog.some((s) => s.includes("DROP DATABASE") || s.includes("TEMPLATE"))).toBe(false);
  });
});

describe("ensureWorktreeDb", () => {
  it("skips cloning when the database already exists", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await ensureWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dumps).toEqual([]);
    expect(pg.sqlLog.some((s) => s.includes("TEMPLATE"))).toBe(false);
    expect(logText(events)).toMatch(/already exists/);
  });

  it("clones when the database is missing", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_snap", ["m1"]);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await ensureWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
  });

  it("records the worktree link on a fresh clone", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    const { ctx } = makeCtx(pg, new NoneAdapter());

    await ensureWorktreeDb(ctx, "app_dev_wt_x", LINK);

    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({ clonedFrom: "app_snap", ...LINK });
  });

  it("links an existing database without touching its data", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", worktreeRemovedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new NoneAdapter());

    await ensureWorktreeDb(ctx, "app_dev_wt_x", LINK);

    expect(pg.comments.get("app_dev_wt_x")).toEqual({ ...STAMP, clonedFrom: "app_snap", ...LINK });
    expect(pg.sqlLog.some((s) => s.includes("TEMPLATE"))).toBe(false);
  });
});

describe("the snapshot lock", () => {
  it("keeps the database another process created while this one waited, and says that it waited", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx, events } = makeCtx(pg, new NoneAdapter());
    const keys: string[] = [];

    ctx.withLock = (key, fn, onWait) => {
      keys.push(key);
      onWait();
      pg.addSnapshot("app_snap");
      pg.dbs.add("app_dev_wt_x");

      return fn();
    };

    await ensureWorktreeDb(ctx, "app_dev_wt_x");

    expect(keys).toEqual(["branchkit:app_snap"]);
    expect(pg.dumps).toEqual([]);
    expect(pg.sqlLog.some((s) => s.startsWith("DROP") || s.includes("TEMPLATE"))).toBe(false);
    expect(events.filter((event) => event.step === "wait-snapshot").map((event) => event.type)).toEqual(["step:start", "step:done"]);
  });

  it("is taken once by an operation that also rebuilds the snapshot", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx, events } = makeCtx(pg, new NoneAdapter());
    const held = new Set<string>();

    ctx.withLock = async (key, fn) => {
      expect(held).not.toContain(key);
      held.add(key);
      const result = await fn();

      held.delete(key);

      return result;
    };

    await createWorktreeDb(ctx, "app_dev_wt_x");
    await refreshSnapshot(ctx);
    pg.dbs.add("app_dev_bak_20260101000000");
    await restoreBackupDb(ctx, "app_dev_bak_20260101000000", "/main");

    expect(held.size > 0 || events.some((event) => event.step === "wait-snapshot")).toBe(false);
  });
});

const LINK = { worktreeBranch: "feat", worktreePath: "/w/feat", worktreeRepo: "repo_aaaaaaaaaaaa", worktreeToken: "wt_aaaaaaaaaaaa" };

describe("a database for a dump", () => {
  it("lets nobody connect before it is closed to all but its owner, and opens when the dump is in", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new NoneAdapter());
    const statements = () => pg.sqlLog.filter((sql) => /^(CREATE|ALTER|REVOKE|GRANT) .*(CONNECT|PUBLIC)/.test(sql));

    const dumpRestore = async (from: string, to: string) => {
      expect(statements()).toEqual([
        expect.stringMatching(/^CREATE DATABASE "app_snap_next" .* ALLOW_CONNECTIONS false;$/),
        'REVOKE CONNECT, TEMPORARY ON DATABASE "app_snap_next" FROM PUBLIC;',
        'ALTER DATABASE "app_snap_next" ALLOW_CONNECTIONS true;',
      ]);

      await pg.dumpRestore(from, to);
    };

    await refreshSnapshot({ ...ctx, tools: { dumpRestore } });

    expect(statements().slice(3)).toEqual(['GRANT CONNECT, TEMPORARY ON DATABASE "app_snap_next" TO PUBLIC;']);
  });
});

describe("ensureWorktreeDb link", () => {
  const OTHER = { ...LINK, worktreeBranch: "fe/at", worktreePath: "/w/other", worktreeToken: "wt_bbbbbbbbbbbb" };

  it("refuses a database that another worktree made while this one waited, and goes on when it is this one's", async () => {
    for (const { by, isRefused } of [
      { by: OTHER, isRefused: true },
      { by: LINK, isRefused: false },
    ]) {
      const pg = new FakePg();

      pg.dbs.add("app_dev");
      pg.addSnapshot("app_snap");
      const { ctx } = makeCtx(pg, new NoneAdapter());

      const waiting: WorktreeOpsContext = {
        ...ctx,
        withLock: async (_key, fn) => {
          await ensureWorktreeDb(ctx, "app_dev_wt_x", by);

          return fn();
        },
      };

      const made = ensureWorktreeDb(waiting, "app_dev_wt_x", LINK);

      await (isRefused
        ? expect(made).rejects.toThrow(
            'refusing to use "app_dev_wt_x": it belongs to the worktree at /w/other (fe/at), whose branch derives the same name — rename this branch'
          )
        : made);

      expect(pg.comments.get("app_dev_wt_x")).toMatchObject(by);
    }
  });
});

describe("createWorktreeDb link", () => {
  it("keeps the worktree link across a re-clone", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", ...LINK });
    const { ctx } = makeCtx(pg, new NoneAdapter());

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.comments.get("app_dev_wt_x")).toMatchObject(LINK);
  });

  it("keeps a detached worktree's link (no branch)", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", worktreePath: "/w/x", worktreeToken: LINK.worktreeToken });
    const { ctx } = makeCtx(pg, new NoneAdapter());

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.comments.get("app_dev_wt_x")).not.toHaveProperty("worktreeBranch");
    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({ worktreePath: "/w/x", worktreeToken: LINK.worktreeToken });
  });
});

describe("linkWorktreeDb", () => {
  it("skips the write when the link is current", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", ...LINK });
    const { ctx } = makeCtx(pg, new NoneAdapter());

    await linkWorktreeDb(ctx, "app_dev_wt_x", LINK);

    expect(pg.sqlLog.some((s) => s.startsWith("COMMENT"))).toBe(false);
  });

  it("drops a stale branch when re-linked detached", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", ...LINK, protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new NoneAdapter());

    await linkWorktreeDb(ctx, "app_dev_wt_x", { worktreePath: "/w/feat", worktreeToken: LINK.worktreeToken });

    expect(pg.comments.get("app_dev_wt_x")).toEqual({
      ...STAMP,
      clonedFrom: "app_snap",
      protectedAt: "2026-01-01T00:00:00.000Z",
      worktreePath: "/w/feat",
      worktreeRepo: LINK.worktreeRepo,
      worktreeToken: LINK.worktreeToken,
    });
  });

  it("remembers that a worktree of another clone had the database, also when it is replaced", async () => {
    const pg = new FakePg();

    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", ...LINK });
    const { ctx } = makeCtx(pg, new NoneAdapter());
    const other = { ...LINK, worktreePath: "/other/feat", worktreeRepo: "repo_bbbbbbbbbbbb", worktreeToken: "wt_bbbbbbbbbbbb" };

    const both = {
      worktreeClones: JSON.stringify({ [LINK.worktreeRepo]: LINK.worktreeToken, [other.worktreeRepo]: other.worktreeToken }),
      worktreeRepo: "several",
    };

    await linkWorktreeDb(ctx, "app_dev_wt_x", other);
    expect(pg.comments.get("app_dev_wt_x")).toEqual({ ...STAMP, clonedFrom: "app_snap", ...other, ...both });
    await createWorktreeDb(ctx, "app_dev_wt_x", other);
    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({ ...other, ...both });
  });
});

describe("dropWorktreeDb", () => {
  it("drops with FORCE, unless it must not disconnect anybody", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await dropWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(false);
    expect(pg.sqlLog.some((s) => s.includes('DROP DATABASE IF EXISTS "app_dev_wt_x" WITH (FORCE)'))).toBe(true);

    pg.dbs.add("app_dev_wt_x");
    pg.dbs.add("app_dev_wt_x_shadow");
    pg.comments.set("app_dev_wt_x_shadow", { shadowOf: "app_dev_wt_x" });
    pg.sqlLog.length = 0;
    await dropWorktreeDb(ctx, "app_dev_wt_x", { force: false });

    expect(pg.sqlLog.filter((s) => s.startsWith("DROP"))).toEqual([
      'DROP DATABASE IF EXISTS "app_dev_wt_x_shadow";',
      'DROP DATABASE IF EXISTS "app_dev_wt_x";',
    ]);
  });

  it("keeps rows that a merge left only there, also when it notes them just before the drop", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", leftBehind: "2" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(dropWorktreeDb(ctx, "app_dev_wt_x", { keepLeftBehind: true })).rejects.toThrow(/rows that its last merge left only there/);
    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
    await dropWorktreeDb(ctx, "app_dev_wt_x");
    expect(pg.dbs.has("app_dev_wt_x")).toBe(false);
  });

  it("refuses to drop the base or snapshot database", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(dropWorktreeDb(ctx, "app_dev")).rejects.toThrow(/it is the base database/);
    await expect(dropWorktreeDb(ctx, "app_snap")).rejects.toThrow(/it is the snapshot database/);
    expect(pg.dbs.has("app_dev")).toBe(true);
    expect(pg.dbs.has("app_snap")).toBe(true);
    expect(pg.sqlLog.some((s) => s.includes("DROP DATABASE"))).toBe(false);
  });

  it("drops the shadow database along with its parent (provenance-matched)", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.dbs.add("app_dev_wt_x_shadow");
    pg.comments.set("app_dev_wt_x_shadow", { shadowOf: "app_dev_wt_x" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await dropWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(false);
    expect(pg.dbs.has("app_dev_wt_x_shadow")).toBe(false);
  });

  it("never drops a same-named database that is NOT this parent's shadow (branch named x_shadow)", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    // A real worktree DB for a branch literally named "x_shadow" — clonedFrom, no shadowOf.
    pg.dbs.add("app_dev_wt_x_shadow");
    pg.comments.set("app_dev_wt_x_shadow", { clonedFrom: "app_snap" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await dropWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(false);
    expect(pg.dbs.has("app_dev_wt_x_shadow")).toBe(true);
  });

  it("keeps a pinned shadow when its parent is dropped", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.dbs.add("app_dev_wt_x_shadow");
    pg.comments.set("app_dev_wt_x_shadow", { shadowOf: "app_dev_wt_x", protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await dropWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(false);
    expect(pg.dbs.has("app_dev_wt_x_shadow")).toBe(true);
    expect(logText(events)).toMatch(/keeping app_dev_wt_x_shadow — protected/);
  });

  it("is not taken for its own shadow when an older version would have called that the same", async () => {
    // A max-length identifier ending in "_shadow", which an older version called its shadow too
    // (truncation lands exactly back on the same string) — dropWorktreeDb must not treat itself
    // as its own shadow.
    const dbName = `${"a".repeat(56)}_shadow`;

    expect(dbName).toHaveLength(63);
    const pg = new FakePg();

    pg.dbs.add(dbName);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await dropWorktreeDb(ctx, dbName);

    expect(pg.dbs.has(dbName)).toBe(false);
    expect(pg.sqlLog.filter((s) => s.startsWith("DROP"))).toEqual([`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`]);
  });
});

describe("ensureShadowDb", () => {
  it("creates an empty shadow with provenance pointing at its parent", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    const name = await ensureShadowDb(ctx, "app_dev_wt_x");

    expect(name).toBe("app_dev_wt_x_shadow");
    expect(pg.dbs.has("app_dev_wt_x_shadow")).toBe(true);
    // Empty CREATE, not a TEMPLATE clone — Prisma resets the shadow anyway.
    expect(pg.sqlLog.some((s) => s.includes('CREATE DATABASE "app_dev_wt_x_shadow";'))).toBe(true);
    expect(pg.sqlLog.some((s) => s.includes("TEMPLATE"))).toBe(false);
    expect(pg.comments.get("app_dev_wt_x_shadow")).toMatchObject({ shadowOf: "app_dev_wt_x" });
  });

  it("is idempotent — an existing shadow is left untouched", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x_shadow");
    pg.comments.set("app_dev_wt_x_shadow", { shadowOf: "app_dev_wt_x", clonedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await ensureShadowDb(ctx, "app_dev_wt_x");

    expect(pg.sqlLog.some((s) => s.startsWith("CREATE DATABASE"))).toBe(false);
    expect(pg.comments.get("app_dev_wt_x_shadow")).toEqual({ shadowOf: "app_dev_wt_x", clonedAt: "2026-01-01T00:00:00.000Z" });
  });
});

describe("ensureShadowDb with a branch that has the name of the shadow", () => {
  it("refuses that branch's database", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x_shadow");
    pg.comments.set("app_dev_wt_x_shadow", { clonedFrom: "app_snap", worktreeBranch: "x-shadow" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(ensureShadowDb(ctx, "app_dev_wt_x")).rejects.toThrow(/it is not one, and Prisma would empty it/);
  });

  it("gives two long names each their own, and keeps the one that an older version made", async () => {
    const pg = new FakePg();
    const long = `app_dev_wt_${"x".repeat(45)}`;
    const old = `${long}_shadow`;

    pg.dbs.add(`${long}_csv`).add(old);
    pg.comments.set(old, { shadowOf: `${long}_csv` });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    expect(await ensureShadowDb(ctx, `${long}_csv`)).toBe(old);
    const pdf = await ensureShadowDb(ctx, `${long}_pdf`);

    expect(pdf).toMatch(/_[0-9a-f]{8}_shadow$/);

    await dropWorktreeDb(ctx, `${long}_pdf`);
    expect([pg.dbs.has(old), pg.dbs.has(pdf)]).toEqual([true, false]);
    await dropWorktreeDb(ctx, `${long}_csv`);
    expect(pg.dbs.has(old)).toBe(false);
  });
});

describe("noteLeftBehind", () => {
  it("remembers how many rows a merge left behind, until one leaves none, and keeps the rest", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", ...LINK });
    const { ctx } = makeCtx(pg, new NoneAdapter());
    const writes = (): number => pg.sqlLog.filter((sql) => sql.startsWith("COMMENT ON DATABASE")).length;

    await noteLeftBehind(ctx, "app_dev_wt_x", 0);
    expect(writes()).toBe(0);
    await noteLeftBehind(ctx, "app_dev_wt_x", 80);
    await noteLeftBehind(ctx, "app_dev_wt_x", 80);
    expect(writes()).toBe(1);
    expect(await readDbMeta(pg, "app_dev_wt_x")).toEqual({ clonedFrom: "app_snap", kind: "branch", leftBehind: "80", ...LINK });
    await noteLeftBehind(ctx, "app_dev_wt_x", 0);
    expect(await readDbMeta(pg, "app_dev_wt_x")).toEqual({ clonedFrom: "app_snap", kind: "branch", ...LINK });
  });
});

describe("markWorktreeRemoved", () => {
  it("merges worktreeRemovedAt into existing provenance", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await markWorktreeRemoved(ctx, "app_dev_wt_x");

    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({ clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });
    expect(pg.comments.get("app_dev_wt_x")?.worktreeRemovedAt).toBeTruthy();
  });

  it("is a no-op when the database does not exist", async () => {
    const pg = new FakePg();
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await markWorktreeRemoved(ctx, "app_dev_wt_gone");

    expect(pg.sqlLog.some((s) => s.startsWith("COMMENT ON DATABASE"))).toBe(false);
    expect(logText(events)).toMatch(/nothing to mark/);
  });

  it("refuses the base and snapshot databases", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(markWorktreeRemoved(ctx, "app_dev")).rejects.toThrow(/it is the base database/);
  });
});

describe("setWorktreeDbProtected", () => {
  it("writes provenance as an E'' literal so quotes and backslashes round-trip", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    const tricky = String.raw`it's a \path\ "quoted"`;

    pg.comments.set("app_dev_wt_x", { clonedFrom: tricky });

    await setWorktreeDbProtected(pg, NAMING, "app_dev_wt_x", true);

    const sql = pg.sqlLog.find((s) => s.startsWith("COMMENT ON DATABASE"));

    expect(sql).toContain(" IS E'");
    expect(sql).toContain("it''s");
    expect((await readDbMeta(pg, "app_dev_wt_x")).clonedFrom).toBe(tricky);
  });

  it("merges the pin into existing provenance and unpin removes only the pin", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });

    await setWorktreeDbProtected(pg, NAMING, "app_dev_wt_x", true);
    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({ clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });
    expect((await readDbMeta(pg, "app_dev_wt_x")).protectedAt).toBeTruthy();

    await setWorktreeDbProtected(pg, NAMING, "app_dev_wt_x", false);
    expect(pg.comments.get("app_dev_wt_x")).toEqual({ ...STAMP, clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });
  });

  it("keeps the provenance of a branch whose database only looks like a backup, and pins a real one", async () => {
    const naming = { ...NAMING, baseDbName: "shop_dev", devDbPrefix: "shop_dev_", snapshotDbName: "shop_snapshot" };
    const pg = new FakePg();
    const [branch, backup] = ["shop_dev_bak_foo", "shop_dev_bak_20260101000000"];

    pg.dbs.add(branch).add(backup);
    const provenance = { clonedFrom: "shop_snapshot", worktreePath: "/code/x", worktreeToken: "wt_1" };

    pg.comments.set(branch, provenance);

    await setWorktreeDbProtected(pg, naming, branch, true);
    await setWorktreeDbProtected(pg, naming, branch, false);
    expect(pg.comments.get(branch)).toEqual({ ...STAMP, ...provenance });

    await setWorktreeDbProtected(pg, naming, backup, true);
    expect(await readDbMeta(pg, backup)).toEqual({ kind: "backup", protectedAt: expect.any(String) });
  });

  it("goes by the recorded kind before the name, and refuses what can't be pinned", async () => {
    // `shop` and `shop_dev` are two projects: a branch of one has the name of a backup of the other.
    const naming = { ...NAMING, baseDbName: "shop_dev", devDbPrefix: "shop_dev_", snapshotDbName: "shop_dev_snapshot" };
    const pg = new FakePg();
    const [branch, base] = ["shop_dev_bak_20260101000000", "shop_dev_tools"];

    pg.dbs.add(branch).add(base);
    const provenance = { clonedFrom: "shop_snapshot", kind: "branch", worktreePath: "/code/x", worktreeToken: "wt_1" };

    pg.comments.set(branch, provenance);
    pg.comments.set(base, { kind: "base", promotedFrom: "shop_dev_tools_dev_x" });

    await setWorktreeDbProtected(pg, naming, branch, true);
    expect(await readDbMeta(pg, branch)).toMatchObject({ kind: "branch", protectedAt: expect.any(String), worktreeToken: "wt_1" });
    await expect(setWorktreeDbProtected(pg, naming, base, true)).rejects.toThrow("it is recorded as a base, of another project");
    expect(pg.comments.get(base)).toEqual({ kind: "base", promotedFrom: "shop_dev_tools_dev_x" });
  });

  it("keeps the pin of a branch that was made again from a checkpoint, of which an older comment says no more", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { restoredAt: "2026-01-01T00:00:00.000Z", restoredFrom: "ckpt_app_dev_wt_x_a" });

    await setWorktreeDbProtected(pg, NAMING, "app_dev_wt_x", true);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(dropWorktreeDb(ctx, "app_dev_wt_x")).rejects.toThrow(/it is protected/);
  });

  it("refuses to pin the base or snapshot database", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");

    await expect(setWorktreeDbProtected(pg, NAMING, "app_dev", true)).rejects.toThrow(/it is the base database/);
    await expect(setWorktreeDbProtected(pg, NAMING, "app_snap", true)).rejects.toThrow(/it is the snapshot database/);
  });
});

describe("setWorktreeDbAbout", () => {
  const DB = "app_dev_wt_x";
  const provenance = { clonedAt: "2026-01-01T00:00:00.000Z", clonedFrom: "app_snap" };

  const withDb = (meta: Record<string, string>): FakePg => {
    const pg = new FakePg();

    pg.dbs.add(DB);
    pg.comments.set(DB, meta);

    return pg;
  };

  it("records a description on one line beside what is there, replaces it, and takes it away", async () => {
    const pg = withDb(provenance);

    expect(await setWorktreeDbAbout(pg, NAMING, DB, "  Add a\n\u001B sale  ")).toBe("Add a sale");
    expect(pg.comments.get(DB)).toEqual({ ...STAMP, ...provenance, about: "Add a sale" });
    expect(await setWorktreeDbAbout(pg, NAMING, DB, "Tax")).toBe("Tax");
    expect((await readDbMeta(pg, DB)).about).toBe("Tax");
    expect(await setWorktreeDbAbout(pg, NAMING, DB, " ")).toBeNull();
    expect(pg.comments.get(DB)).toEqual({ ...STAMP, ...provenance });
  });

  it("does not make a database of the user into one of Branchkit", async () => {
    const pg = withDb({});

    await setWorktreeDbAbout(pg, NAMING, DB, "Mine");
    expect(await readDbMeta(pg, DB)).toEqual({ about: "Mine" });
    await setWorktreeDbAbout(pg, NAMING, DB, "Still mine");
    expect(await readDbMeta(pg, DB)).toEqual({ about: "Still mine" });
  });

  it("refuses what is no branch's, and a text that is too long", async () => {
    const pg = withDb({ kind: "shadow", shadowOf: "app_dev_wt_y" });
    const naming = { ...NAMING, baseDbName: "shop_dev", devDbPrefix: "shop_dev_", snapshotDbName: "shop_snapshot" };
    const backup = "shop_dev_bak_20260101000000";

    pg.dbs.add(backup);

    await expect(setWorktreeDbAbout(pg, NAMING, DB, "x")).rejects.toThrow("it is recorded as a shadow");
    await expect(setWorktreeDbAbout(pg, naming, backup, "x")).rejects.toThrow("it is recorded as a backup");
    await expect(setWorktreeDbAbout(pg, NAMING, "app_dev", "x")).rejects.toThrow(/it is the base database/);
    await expect(setWorktreeDbAbout(pg, NAMING, DB, "x".repeat(201))).rejects.toThrow("can have 200 characters, and this one has 201");
  });

  it("stays through a reset and a restore, and is not copied to a fork", async () => {
    const pg = withDb({ kind: "branch", ...provenance });

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await setWorktreeDbAbout(pg, NAMING, DB, "Add a sale");
    const about = async (name = DB): Promise<string | undefined> => (await readDbMeta(pg, name)).about;

    await createWorktreeDb(ctx, DB);
    expect(await about()).toBe("Add a sale");
    await saveCheckpoint(ctx, DB, "before");
    await restoreCheckpoint(ctx, DB, "before");
    expect(await about()).toBe("Add a sale");
    await forkWorktreeDb(ctx, DB, "app_dev_wt_y");
    expect(await about("app_dev_wt_y")).toBeUndefined();
  });
});

describe("protected pin guards", () => {
  it("dropWorktreeDb refuses a pinned database", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(dropWorktreeDb(ctx, "app_dev_wt_x")).rejects.toThrow(/it is protected/);
    // Guard refusals are typed so the CLI maps them to exit 2 without string-matching.
    await expect(dropWorktreeDb(ctx, "app_dev_wt_x")).rejects.toSatisfy(isRefusalError);
    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
  });

  it("createWorktreeDb refuses to re-clone over a pinned database", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(createWorktreeDb(ctx, "app_dev_wt_x")).rejects.toThrow(/it is protected/);
    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
    expect(pg.sqlLog.some((s) => s.includes("DROP DATABASE") || s.includes("TEMPLATE"))).toBe(false);
  });
});

describe("a database whose name says something else than its record", () => {
  // The names of two projects on one server can overlap, as those of `shop` and `shop_dev_tools` do.
  const naming = { ...NAMING, baseDbName: "shop_dev", devDbPrefix: "shop_dev_", snapshotDbName: "shop_snapshot" };
  const [snapshot, backupLike, unrecorded] = ["shop_dev_tools_snapshot", "shop_dev_bak_20260101000000", "shop_dev_x"];
  let pg: FakePg;
  let ctx: WorktreeOpsContext;

  beforeEach(() => {
    pg = new FakePg();
    pg.dbs.add("shop_dev").add("shop_snapshot").add(snapshot).add(backupLike).add(unrecorded);
    pg.comments.set(snapshot, { clonedFrom: "shop_dev_tools", kind: "snapshot" });
    pg.comments.set(backupLike, { clonedFrom: "other_snapshot", kind: "branch" });
    ({ ctx } = makeCtx(pg, new PrismaMigrationAdapter()));
    ctx.naming = naming;
  });

  it("is not dropped or replaced as a branch", async () => {
    await expect(dropWorktreeDb(ctx, snapshot)).rejects.toMatchObject({
      code: "NOT_A_BRANCH_DATABASE",
      message: expect.stringContaining(`"${snapshot}": it is recorded as a snapshot, of another project`),
    });

    await expect(createWorktreeDb(ctx, snapshot)).rejects.toSatisfy(isRefusalError);
    // Nor recorded as one, which would let the next command drop it.
    await expect(linkWorktreeDb(ctx, snapshot, { worktreePath: "/w", worktreeToken: "wt_aaaaaaaaaaaa" })).rejects.toSatisfy(isRefusalError);
    expect(await sweepOrphanDbs(ctx, [snapshot, unrecorded])).toEqual({ dropped: [unrecorded], skipped: [snapshot] });
    expect(pg.dbs.has(snapshot)).toBe(true);
  });

  it("is not dropped or restored as a backup", async () => {
    await expect(dropBackupDb(ctx, backupLike)).rejects.toThrow("it is recorded as a branch, of another project");
    await expect(restoreBackupDb(ctx, backupLike, "/main")).rejects.toThrow("it is recorded as a branch, of another project");
    expect(pg.dbs.has(backupLike)).toBe(true);
  });
});

describe("sweepOrphanDbs", () => {
  it("drops unpinned orphans, skips pinned ones, and reports both", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_dead");
    pg.dbs.add("app_dev_wt_pinned");
    pg.comments.set("app_dev_wt_pinned", { protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    const result = await sweepOrphanDbs(ctx, ["app_dev_wt_dead", "app_dev_wt_pinned"]);

    expect(result).toEqual({ dropped: ["app_dev_wt_dead"], skipped: ["app_dev_wt_pinned"] });
    expect(pg.dbs.has("app_dev_wt_dead")).toBe(false);
    expect(pg.dbs.has("app_dev_wt_pinned")).toBe(true);
    expect(logText(events)).toMatch(/skipping app_dev_wt_pinned — protected/);
    expect(logText(events)).toMatch(/swept 1 orphaned database\(s\), skipped 1/);
  });

  it("refuses reserved and non-dev-prefixed names", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.dbs.add("unrelated");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(sweepOrphanDbs(ctx, ["app_dev"])).rejects.toThrow(/it is the base database/);
    await expect(sweepOrphanDbs(ctx, ["unrelated"])).rejects.toThrow(/not a worktree clone/);
    expect(pg.dbs.has("app_dev")).toBe(true);
    expect(pg.dbs.has("unrelated")).toBe(true);
  });
});

describe("readDbMetas", () => {
  it("reads a batch of comments in one query, omitting absent databases", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_wt_a");
    pg.dbs.add("app_dev_wt_b");
    pg.comments.set("app_dev_wt_a", { protectedAt: "2026-01-01T00:00:00.000Z" });

    const metas = await readDbMetas(pg, ["app_dev_wt_a", "app_dev_wt_b", "app_dev_wt_missing"]);

    expect(metas.get("app_dev_wt_a")?.protectedAt).toBeTruthy();
    expect(metas.get("app_dev_wt_b")).toEqual({});
    expect(metas.has("app_dev_wt_missing")).toBe(false);
    expect(pg.sqlLog.filter((sql) => sql.includes("shobj_description"))).toHaveLength(1);
  });

  it("issues no query for an empty batch", async () => {
    const pg = new FakePg();

    expect(await readDbMetas(pg, [])).toEqual(new Map());
    expect(pg.sqlLog).toEqual([]);
  });
});

describe("listWorktreeDbsWithMeta", () => {
  it("returns dev-prefixed databases with parsed provenance in one query", async () => {
    const pg = new FakePg();

    for (const n of ["app_dev", "app_snap", "app_dev_wt_a", "app_dev_wt_b", "unrelated"]) {
      pg.dbs.add(n);
    }

    pg.comments.set("app_dev_wt_a", { clonedFrom: "app_snap", protectedAt: "2026-01-01T00:00:00.000Z" });

    const rows = await listWorktreeDbsWithMeta(pg, NAMING);

    expect(rows.map((r) => r.name)).toEqual(["app_dev_wt_a", "app_dev_wt_b"]);
    expect(rows[0].meta).toMatchObject({ clonedFrom: "app_snap" });
    expect(rows[1].meta).toEqual({});
    expect(pg.sqlLog).toHaveLength(1);
  });
});

describe("listManagedDbs", () => {
  it("returns snapshot, clones, shadows, and backups with pin state — excluding base and foreign DBs", async () => {
    const pg = new FakePg();

    for (const n of ["app_dev", "app_snap", "app_dev_wt_x", "app_dev_wt_x_shadow", "app_dev_bak_20260101000000", "unrelated", "postgres"]) {
      pg.dbs.add(n);
    }

    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", protectedAt: "2026-01-01T00:00:00.000Z" });
    pg.comments.set("app_dev_wt_x_shadow", { shadowOf: "app_dev_wt_x" });

    const managed = await listManagedDbs(pg, NAMING);

    expect(managed.map((d) => d.name)).toEqual(["app_dev_bak_20260101000000", "app_dev_wt_x", "app_dev_wt_x_shadow", "app_snap"]);
    expect(managed.find((d) => d.name === "app_dev_wt_x")?.pinned).toBe(true);
    // A non-pin comment and no comment both read as unpinned.
    expect(managed.find((d) => d.name === "app_dev_wt_x_shadow")?.pinned).toBe(false);
    expect(managed.find((d) => d.name === "app_snap")?.pinned).toBe(false);
  });

  it("leaves out the databases of a project whose names start the same, and those that Branchkit did not make", async () => {
    const pg = new FakePg();
    const naming: NamingConfig = { backupInfix: "_bak_", baseDbName: "shop", devDbPrefix: "shop_dev_", snapshotDbName: "shop_snapshot" };

    const theirs = {
      shop_dev_test: {},
      shop_dev_tools: {},
      shop_dev_tools_dev_feat: { clonedFrom: "shop_dev_tools_snapshot" },
      shop_dev_tools_dev_feat_shadow: { shadowOf: "shop_dev_tools_dev_feat" },
      shop_dev_tools_snapshot: { clonedFrom: "shop_dev_tools", snapshotAt: "2026-01-01T00:00:00.000Z" },
    };

    const mine = { shop_dev_feat: { clonedFrom: "shop_snapshot" }, shop_snapshot: {} };

    for (const [name, meta] of Object.entries({ ...theirs, ...mine, shop: {} })) {
      pg.dbs.add(name);
      pg.comments.set(name, meta);
    }

    expect((await listManagedDbs(pg, naming)).map(({ name }) => name)).toEqual(Object.keys(mine));
  });

  it("includes the staging copies that an interrupted refresh, promote or backup left behind", async () => {
    const pg = new FakePg();
    const names = ["app_snap", "app_snap_next", "app_snap_next_bak", "app_snap_next_base"];

    for (const n of ["app_dev", ...names]) {
      pg.dbs.add(n);
    }

    expect((await listManagedDbs(pg, NAMING)).map((d) => d.name)).toEqual(names);
  });
});

describe("purgeProjectDbs", () => {
  it("drops every managed database — snapshot, clones, shadows, backups, pinned included — and leaves base + foreign DBs", async () => {
    const pg = new FakePg();

    for (const n of [
      "app_dev",
      "app_snap",
      "app_dev_wt_x",
      "app_dev_wt_x_shadow",
      "app_dev_wt_pinned",
      "app_dev_bak_20260101000000",
      "unrelated",
    ]) {
      pg.dbs.add(n);
    }

    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap" });
    pg.comments.set("app_dev_wt_x_shadow", { shadowOf: "app_dev_wt_x" });
    pg.comments.set("app_dev_wt_pinned", { clonedFrom: "app_snap", protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    const dropped = await purgeProjectDbs(ctx);

    expect(dropped).toEqual(["app_dev_bak_20260101000000", "app_dev_wt_pinned", "app_dev_wt_x", "app_dev_wt_x_shadow", "app_snap"]);
    expect(pg.dbs.has("app_dev")).toBe(true);
    expect(pg.dbs.has("unrelated")).toBe(true);
    expect(pg.dbs.has("app_snap")).toBe(false);
    expect(pg.dbs.has("app_dev_wt_pinned")).toBe(false);
    expect(logText(events)).toMatch(/purged 5 managed database\(s\)/);
  });

  it("structurally refuses the base name even if the catalog returns it", async () => {
    // A connector whose enumeration (wrongly) includes base — the explicit
    // per-name check must throw before any DROP is issued.
    const stub: PgConnector = {
      withClient: <T>(_db: string, fn: (client: SqlClient) => Promise<T>) =>
        fn({
          query: <R extends Record<string, unknown>>(text: string) => {
            if (text.startsWith("SELECT datname, pg_catalog.shobj_description")) {
              return Promise.resolve({ rows: [{ comment: null, datname: "app_dev" }] as unknown as R[] });
            }

            if (text.startsWith("SELECT d.datname AS name")) {
              return Promise.resolve({ rows: [] as R[] });
            }

            throw new Error(`unexpected SQL: ${text}`);
          },
        }),
    };

    const events: WorktreeOpEvent[] = [];

    const ctx: WorktreeOpsContext = {
      connector: stub,
      tools: new FakePg(),
      naming: NAMING,
      migrations: new NoneAdapter(),
      onEvent: (e) => events.push(e),
    };

    await expect(purgeProjectDbs(ctx)).rejects.toThrow(/it is the base database/);
  });

  it("fails fast on an unsafe identifier from the catalog", async () => {
    const drops: string[] = [];

    const stub: PgConnector = {
      withClient: <T>(_db: string, fn: (client: SqlClient) => Promise<T>) =>
        fn({
          query: <R extends Record<string, unknown>>(text: string) => {
            if (text.startsWith("SELECT datname, pg_catalog.shobj_description")) {
              return Promise.resolve({
                rows: [{ comment: '{"clonedFrom":"app_snap"}', datname: 'app_dev_wt_evil"; DROP' }] as unknown as R[],
              });
            }

            if (text.startsWith("DROP DATABASE")) {
              drops.push(text);

              return Promise.resolve({ rows: [] as R[] });
            }

            if (text.startsWith("SELECT d.datname AS name")) {
              return Promise.resolve({ rows: [] as R[] });
            }

            throw new Error(`unexpected SQL: ${text}`);
          },
        }),
    };

    const ctx: WorktreeOpsContext = {
      connector: stub,
      tools: new FakePg(),
      naming: NAMING,
      migrations: new NoneAdapter(),
      onEvent: () => {},
    };

    await expect(purgeProjectDbs(ctx)).rejects.toThrow(/invalid database name/);
    expect(drops).toEqual([]);
  });
});

describe("assertNamingSafe — reserved-namespace overlap", () => {
  it("rejects a devDbPrefix that is a prefix of the base or snapshot name", () => {
    expect(() => assertNamingSafe({ ...NAMING, baseDbName: "app_dev_wt_main", devDbPrefix: "app_dev_wt_" })).toThrow(
      /is a prefix of the base or snapshot database name/
    );

    expect(() => assertNamingSafe({ ...NAMING, snapshotDbName: "app_dev_wt_snap", devDbPrefix: "app_dev_wt_" })).toThrow(
      /is a prefix of the base or snapshot database name/
    );
  });
});

describe("refreshSnapshot", () => {
  it("throws when base does not exist", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(refreshSnapshot(ctx)).rejects.toMatchObject({
      code: "NO_BASE",
      message: expect.stringMatching(/base database "app_dev" does not exist/),
    });
  });

  it("does NOT fire onSnapshotRebuildStart when refused before touching the snapshot", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    let started = false;

    ctx.onSnapshotRebuildStart = () => {
      started = true;
    };

    await expect(refreshSnapshot(ctx)).rejects.toThrow(/does not exist/);
    expect(started).toBe(false);
  });

  it("fires onSnapshotRebuildStart once the rebuild actually begins", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    let started = false;

    ctx.onSnapshotRebuildStart = () => {
      started = true;
    };

    await refreshSnapshot(ctx);
    expect(started).toBe(true);
  });

  it("rebuilds the snapshot from base and stamps snapshotAt", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.applied.set("app_dev", ["m1"]);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await refreshSnapshot(ctx);

    expect(pg.dbs.has("app_snap")).toBe(true);
    expect(pg.dumps).toContainEqual({ from: "app_dev", to: "app_snap_next" });
    expect(pg.comments.get("app_snap")).toHaveProperty("snapshotAt");
  });

  it("is rebuilt before a clone when it was taken of another base that derives the same name", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.comments.set("app_snap", { clonedFrom: "app", kind: "snapshot" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await ensureWorktreeDb(ctx, "app_dev_wt_x");
    expect(pg.dumps).toEqual([{ from: "app_dev", to: "app_snap_next" }]);
    expect(pg.comments.get("app_snap")).toMatchObject({ clonedFrom: "app_dev" });

    await ensureWorktreeDb(ctx, "app_dev_wt_y");
    expect(pg.dumps).toHaveLength(1);
  });

  it("is kept when it does not say which base it was taken of, as one made before that was recorded", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.comments.set("app_snap", { snapshotAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await ensureWorktreeDb(ctx, "app_dev_wt_x");
    expect(pg.dumps).toEqual([]);
  });

  it("builds into a staging database and swaps it in, leaving no staging database behind", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.applied.set("app_dev", ["m1", "m2"]);
    pg.applied.set("app_snap", ["m1"]);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await refreshSnapshot(ctx);

    expect(pg.dbs.has("app_snap_next")).toBe(false);
    expect(pg.applied.get("app_snap")).toEqual(["m1", "m2"]);
    const drop = pg.sqlLog.findIndex((s) => s.startsWith('DROP DATABASE IF EXISTS "app_snap" '));
    const rename = pg.sqlLog.indexOf('ALTER DATABASE "app_snap_next" RENAME TO "app_snap";');

    expect(drop).toBeGreaterThan(-1);
    expect(rename).toBeGreaterThan(drop);
  });

  it("keeps the current snapshot when the copy fails", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.comments.set("app_snap", { snapshotAt: "2026-01-01T00:00:00.000Z" });
    pg.dumpRestore = () => Promise.reject(new Error("pg_restore exited with code 1"));
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    let started = false;

    ctx.onSnapshotRebuildStart = () => {
      started = true;
    };

    await expect(refreshSnapshot(ctx)).rejects.toThrow(/pg_restore/);

    expect(pg.dbs.has("app_snap")).toBe(true);
    expect(pg.comments.get("app_snap")).toEqual({ snapshotAt: "2026-01-01T00:00:00.000Z" });
    expect(started).toBe(false);
  });

  it("stamps base's row-write counter, read before the copy", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.writes.set("app_dev", 1234n);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await refreshSnapshot(ctx);

    expect(pg.comments.get("app_snap")).toMatchObject({ baseWrites: "1234" });
  });
});

describe("backupBase", () => {
  it("creates a timestamped backup copy of base", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.applied.set("app_dev", ["m1"]);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    const name = await backupBase(ctx);

    expect(name).toMatch(/^app_dev_bak_\d{14}$/);
    expect([...pg.dbs]).toEqual(["app_dev", name]);
    expect(pg.dumps).toEqual([{ from: "app_dev", to: "app_snap_next_bak" }]);
  });

  it("leaves nothing that looks like a backup when the copy fails, or while it is made", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    let during: string[] = [];

    pg.dumpRestore = () => {
      during = [...pg.dbs];

      return Promise.reject(new Error("pg_dump exited with code 1"));
    };

    await expect(backupBase(ctx)).rejects.toThrow(/^pg_dump exited with code 1$/);
    expect(during).toEqual(["app_dev", "app_snap_next_bak"]);
    expect([...pg.dbs]).toEqual(["app_dev"]);
  });

  it("says why the copy failed, also when what there was of it can't be dropped", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    pg.dumpRestore = () => {
      vi.spyOn(pg, "withClient").mockRejectedValue(new Error("connect ECONNREFUSED"));

      return Promise.reject(new Error("pg_dump exited with code 1"));
    };

    await expect(backupBase(ctx)).rejects.toThrow(/^pg_dump exited with code 1$/);
    expect([...pg.dbs]).toEqual(["app_dev", "app_snap_next_bak"]);
  });

  it("makes one backup of a base at a time, and lets the snapshot be used meanwhile", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    const locks: string[] = [];

    ctx.withLock = (lock, fn) => {
      locks.push(lock);

      return fn();
    };

    await backupBase(ctx);
    expect(locks).toEqual(["branchkit:app_snap_next_bak"]);
  });

  it("throws when base does not exist", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(backupBase(ctx)).rejects.toThrow(/nothing to back up/);
  });
});

describe("repairCollation", () => {
  it("reindexes connected to base and refreshes the collation version from the maintenance DB", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await repairCollation(ctx);

    // REINDEX only works connected to the target DB; ALTER runs from postgres.
    expect(pg.reindexed).toEqual([{ connection: "app_dev", db: "app_dev" }]);
    expect(pg.collationRefreshed).toEqual([{ connection: "postgres", db: "app_dev" }]);
    expect(logText(events)).toMatch(/reindexing app_dev/);
    expect(logText(events)).toMatch(/collation repaired/);
  });

  it("throws when base does not exist", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(repairCollation(ctx)).rejects.toThrow(/nothing to repair/);
    expect(pg.reindexed).toEqual([]);
  });
});

describe("dropBackupDb", () => {
  it("refuses a name that is not a backup", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(dropBackupDb(ctx, "app_dev_wt_x")).rejects.toThrow(/not a backup database/);
  });

  it("refuses a pinned backup and leaves it in place", async () => {
    const pg = new FakePg();
    const name = "app_dev_bak_20260101000000";

    pg.dbs.add(name);
    pg.comments.set(name, { protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(dropBackupDb(ctx, name)).rejects.toThrow(/it is protected/);
    expect(pg.dbs.has(name)).toBe(true);
  });

  it("drops a valid backup database", async () => {
    const pg = new FakePg();
    const name = "app_dev_bak_20260101000000";

    pg.dbs.add(name);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await dropBackupDb(ctx, name);

    expect(pg.dbs.has(name)).toBe(false);
  });

  it("refuses a backup-shaped name that IS the base or snapshot database (naming overlap)", async () => {
    // A misconfigured snapshot name that happens to look like a backup of base —
    // isBackupDbName passes, but the reserved-name check must still refuse it.
    const overlapNaming: NamingConfig = {
      baseDbName: "app_dev",
      snapshotDbName: "app_dev_bak_20260101000000",
      devDbPrefix: "app_dev_wt_",
      backupInfix: "_bak_",
    };

    const pg = new FakePg();

    pg.addSnapshot(overlapNaming.snapshotDbName);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    ctx.naming = overlapNaming;

    await expect(dropBackupDb(ctx, overlapNaming.snapshotDbName)).rejects.toThrow(/refusing to drop protected database/);
    expect(pg.dbs.has(overlapNaming.snapshotDbName)).toBe(true);
  });
});

describe("restoreBackupDb", () => {
  const BACKUP = "app_dev_bak_20260101000000";

  it("restores base + snapshot from the backup via TEMPLATE clones only, preserving the current base", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add(BACKUP);
    pg.applied.set("app_dev", ["m1", "m2"]);
    pg.applied.set("app_snap", ["m1", "m2"]);
    pg.applied.set(BACKUP, ["m1"]);
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await restoreBackupDb(ctx, BACKUP, "/main");

    // All TEMPLATE — restore never dump/restores, so the lazy pg-tool runner is never provisioned.
    expect(pg.dumps).toEqual([]);
    // The current base was preserved as a NEW timestamped backup carrying its old history…
    const preserved = [...pg.dbs].find((n) => /^app_dev_bak_\d{14}$/.test(n) && n !== BACKUP);

    expect(preserved).toBeDefined();
    expect(pg.applied.get(preserved as string)).toEqual(["m1", "m2"]);
    // …while base and snapshot now carry the backup's history.
    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    expect(pg.applied.get("app_snap")).toEqual(["m1"]);
    // The restored backup survives (TEMPLATE never destroys its source).
    expect(pg.dbs.has(BACKUP)).toBe(true);
    expect(pg.comments.get("app_dev")).toMatchObject({ restoredFrom: BACKUP });
    expect(pg.comments.get("app_snap")).toHaveProperty("snapshotAt");
    expect(logText(events)).toMatch(/previous base preserved as/);
  });

  it("refuses a name that is not a backup", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(restoreBackupDb(ctx, "app_dev_wt_x", "/main")).rejects.toThrow(/not a backup database/);
    await expect(restoreBackupDb(ctx, "app_dev", "/main")).rejects.toThrow(/not a backup database/);
  });

  it("refuses a backup-shaped name that IS the base or snapshot database (naming overlap)", async () => {
    const overlapNaming: NamingConfig = {
      baseDbName: "app_dev",
      snapshotDbName: "app_dev_bak_20260101000000",
      devDbPrefix: "app_dev_wt_",
      backupInfix: "_bak_",
    };

    const pg = new FakePg();

    pg.addSnapshot(overlapNaming.snapshotDbName);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    ctx.naming = overlapNaming;

    await expect(restoreBackupDb(ctx, overlapNaming.snapshotDbName, "/main")).rejects.toThrow(/refusing to restore protected database/);
  });

  it("never drops an earlier backup of the same second, such as the one being restored", async () => {
    vi.useFakeTimers();

    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const pg = new FakePg();

      pg.dbs.add("app_dev");
      pg.dbs.add(BACKUP); // BACKUP === "app_dev_bak_20260101000000", matching the frozen timestamp
      const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

      const restored = restoreBackupDb(ctx, BACKUP, "/main");

      await vi.advanceTimersByTimeAsync(1000);
      await restored;

      expect(pg.sqlLog.join("\n")).not.toContain(`DROP DATABASE IF EXISTS "${BACKUP}"`);
      expect([...pg.dbs]).toEqual(expect.arrayContaining(["app_dev", BACKUP, "app_dev_bak_20260101000001"]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws when the backup does not exist", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(restoreBackupDb(ctx, BACKUP, "/main")).rejects.toThrow(/nothing to restore/);
    expect(pg.dbs.has("app_dev")).toBe(true);
  });

  it("skips the preservation backup when base does not exist and still refreshes the snapshot", async () => {
    const pg = new FakePg();

    pg.dbs.add(BACKUP);
    pg.applied.set(BACKUP, ["m1"]);
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await restoreBackupDb(ctx, BACKUP, "/main");

    // No preservation backup was created (only the restored one matches the pattern).
    expect([...pg.dbs].filter((n) => /^app_dev_bak_\d{14}$/.test(n))).toEqual([BACKUP]);
    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    expect(pg.applied.get("app_snap")).toEqual(["m1"]);
    expect(logText(events)).toMatch(/no preservation backup needed/);
  });

  it("fires onSnapshotRebuildStart only once the snapshot is actually mutated", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    let started = false;

    ctx.onSnapshotRebuildStart = () => {
      started = true;
    };

    await expect(restoreBackupDb(ctx, BACKUP, "/main")).rejects.toThrow(/nothing to restore/);
    expect(started).toBe(false);

    pg.dbs.add(BACKUP);
    await restoreBackupDb(ctx, BACKUP, "/main");
    expect(started).toBe(true);
  });

  it("warns — without blocking — when the backup is behind the main checkout", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.dbs.add(BACKUP);
    const adapter = new FakeAdapter({ "/main": ["m1", "m2"] }, { [BACKUP]: ["m1"] });
    const { ctx, events } = makeCtx(pg, adapter);

    await restoreBackupDb(ctx, BACKUP, "/main");

    expect(logText(events)).toMatch(/warning: "app_dev_bak_20260101000000" is 1 migration\(s\) behind the main checkout/);
    expect(pg.comments.get("app_dev")).toMatchObject({ restoredFrom: BACKUP });
  });

  it("stays silent when behind-main is unknown (none adapter)", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.dbs.add(BACKUP);
    const { ctx, events } = makeCtx(pg, new NoneAdapter());

    await restoreBackupDb(ctx, BACKUP, "/main");

    expect(logText(events)).not.toMatch(/behind the main checkout/);
  });
});

describe("backupBehindMain", () => {
  const BACKUP = "app_dev_bak_20260101000000";

  it("lists the main-checkout migrations missing from the backup", async () => {
    const adapter = new FakeAdapter({ "/main": ["m1", "m2"] }, { [BACKUP]: ["m1"] });

    expect(await backupBehindMain(adapter, new FakePg(), BACKUP, "/main")).toEqual(["m2"]);
  });

  it("knows the names of Drizzle's migrations, which are only in the main checkout", async () => {
    const main = await mkdtemp(join(tmpdir(), "pg-wt-"));

    await mkdir(join(main, "drizzle/meta"), { recursive: true });
    const entries = ["0000_init", "0001_more"].map((tag, idx) => ({ idx, tag, when: idx }));

    await writeFile(join(main, "drizzle/meta/_journal.json"), JSON.stringify({ entries }));
    const pg = new FakePg();

    pg.dbs.add(BACKUP);
    pg.drizzleApplied.set(BACKUP, [{ created_at: "0", hash: "h" }]);
    expect(await backupBehindMain(new DrizzleMigrationAdapter(), pg, BACKUP, main)).toEqual(["0001_more"]);
  });

  it("returns null when the adapter does not guard or the history is unknown", async () => {
    expect(await backupBehindMain(new NoneAdapter(), new FakePg(), BACKUP, "/main")).toBeNull();
    const unknownHistory = new FakeAdapter({ "/main": ["m1"] }, { [BACKUP]: null });

    expect(await backupBehindMain(unknownHistory, new FakePg(), BACKUP, "/main")).toBeNull();
  });

  it("returns null (best-effort) when listing migrations throws", async () => {
    const throwing: MigrationAdapter = {
      guardsPromote: true,
      migrateCommand: null,
      migrationsRelativePath: null,
      listOnDiskMigrations: () => Promise.reject(new Error("disk read failed")),
      hasMigrationsSource: () => Promise.resolve(true),
      listMigrationsOnRef: () => Promise.resolve([]),
      migrationsDir: (d) => d,
      readMigrationSql: () => Promise.resolve(null),
      listAppliedMigrations: () => Promise.resolve(["m1"]),
    };

    expect(await backupBehindMain(throwing, new FakePg(), BACKUP, "/main")).toBeNull();
  });
});

describe("promoteWorktreeDb — guard", () => {
  const paths = { source: "app_dev_wt_x", worktreePath: "/wt", mainWorktreePath: "/main" };

  function seed(pg: FakePg) {
    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m1"]);
  }

  it("blocks when the source is ahead of main", async () => {
    const pg = new FakePg();

    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1", "m2"] }, { app_dev_wt_x: ["m1", "m2"] });
    const { ctx } = makeCtx(pg, adapter);

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toThrow(/not on main checkout/);
    await expect(promoteWorktreeDb(ctx, paths)).rejects.toSatisfy(isRefusalError);
    // Guard fires before any mutation. An empty dumps list alone no longer proves the
    // backup never ran (it's a TEMPLATE clone now) — assert no clone/drop SQL at all.
    expect(pg.dumps).toEqual([]);
    expect(pg.sqlLog.some((s) => s.includes("DROP DATABASE") || s.includes("TEMPLATE") || s.includes("CREATE DATABASE"))).toBe(false);
  });

  it("does NOT fire onSnapshotRebuildStart on a safety refusal (snapshot untouched)", async () => {
    const pg = new FakePg();

    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1", "m2"] }, { app_dev_wt_x: ["m1", "m2"] });
    const { ctx } = makeCtx(pg, adapter);
    let started = false;

    ctx.onSnapshotRebuildStart = () => {
      started = true;
    };

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toThrow(/not on main checkout/);
    expect(started).toBe(false);
  });

  it("blocks when the source is behind main", async () => {
    const pg = new FakePg();

    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1", "m2"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"] });
    const { ctx } = makeCtx(pg, adapter);

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toMatchObject({
      code: "MIGRATIONS_BEHIND",
      message: expect.stringMatching(/would regress the schema/),
    });
  });

  it("blocks when the worktree has pending migrations", async () => {
    const pg = new FakePg();

    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1", "m2"], "/wt": ["m1", "m2"] }, { app_dev_wt_x: ["m1"] });
    const { ctx } = makeCtx(pg, adapter);

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toMatchObject({
      code: "MIGRATIONS_PENDING",
      message: expect.stringMatching(/pending migration/),
    });
  });

  it("goes by the main branch instead of the main checkout's files, when those are of the branch itself", async () => {
    const pg = new FakePg();

    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1", "m2"] }, { app_dev_wt_x: ["m1", "m2"] });
    const { ctx } = makeCtx(pg, adapter);
    const opts = (...migrations: string[]) => ({ ...paths, mainBranch: { migrations, name: "trunk" }, worktreePath: "/main" });

    await expect(promoteWorktreeDb(ctx, opts("m1"))).rejects.toMatchObject({
      code: "MIGRATIONS_AHEAD",
      message: expect.stringMatching(/not on the branch trunk\. Merge first/),
    });

    await expect(promoteWorktreeDb(ctx, opts("m1", "m2", "m3"))).rejects.toThrow(/on the branch trunk but missing from "app_dev_wt_x"/);
    await expect(assertPromoteSafe(ctx, opts("m1", "m2"))).resolves.toBeUndefined();
  });

  it("advises a pull instead of a merge when every ahead migration is already on origin", async () => {
    const pg = new FakePg();

    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1", "m2"] }, { app_dev_wt_x: ["m1", "m2"] });
    const { ctx } = makeCtx(pg, adapter);
    const opts = { ...paths, defaultBranch: "origin/main", originMigrations: ["m1", "m2"] };

    await expect(promoteWorktreeDb(ctx, opts)).rejects.toThrow(/already on origin\/main.*Pull main first/s);
    // Not knowing which branch the main checkout is on, it is the checkout that has to pull.
    const pulled = { ...opts, mainBranch: { migrations: ["m1"], name: "trunk" } };

    await expect(promoteWorktreeDb(ctx, pulled)).rejects.toThrow(/already on origin\/main/);
    await expect(promoteWorktreeDb(ctx, opts)).rejects.toSatisfy(isRefusalError);
  });

  it("keeps the merge advice when only some ahead migrations are on origin", async () => {
    const pg = new FakePg();

    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1", "m2", "m3"] }, { app_dev_wt_x: ["m1", "m2", "m3"] });
    const { ctx } = makeCtx(pg, adapter);

    await expect(promoteWorktreeDb(ctx, { ...paths, originMigrations: ["m1", "m2"] })).rejects.toMatchObject({
      code: "MIGRATIONS_AHEAD",
      message: expect.stringMatching(/Merge first/),
    });
  });

  it("blocks when the main checkout is behind origin, before any mutation", async () => {
    const pg = new FakePg();

    seed(pg);
    // Worktree and main agree, but origin (as fetched) has m3 nobody has locally.
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"] });
    const { ctx } = makeCtx(pg, adapter);
    const opts = { ...paths, defaultBranch: "origin/main", originMigrations: ["m1", "m3"] };

    await expect(promoteWorktreeDb(ctx, opts)).rejects.toMatchObject({
      code: "MAIN_BEHIND_ORIGIN",
      message: expect.stringMatching(/behind origin\/main.*Pull main first/s),
    });

    await expect(promoteWorktreeDb(ctx, opts)).rejects.toSatisfy(isRefusalError);
    expect(pg.dumps).toEqual([]);
    expect(pg.sqlLog.some((s) => s.includes("DROP DATABASE") || s.includes("TEMPLATE") || s.includes("CREATE DATABASE"))).toBe(false);
  });

  it("refuses to promote onto base or snapshot itself", async () => {
    const pg = new FakePg();

    seed(pg);
    const { ctx } = makeCtx(pg, new FakeAdapter({}, {}));

    await expect(promoteWorktreeDb(ctx, { ...paths, source: "app_dev" })).rejects.toThrow(/onto itself/);
  });

  it("throws when the source does not exist", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx } = makeCtx(pg, new FakeAdapter({}, {}));

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toThrow(/nothing to promote/);
  });

  it("refuses when the main checkout's migrations source is missing, instead of assessing [] as in sync", async () => {
    const pg = new FakePg();

    seed(pg);
    const adapter = new FakeAdapter({}, { app_dev_wt_x: [] });

    adapter.hasMigrationsSource = () => Promise.resolve(false);
    const { ctx } = makeCtx(pg, adapter);

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toThrow(/no readable migrations/);
    await expect(promoteWorktreeDb(ctx, paths)).rejects.toSatisfy(isRefusalError);
    expect(pg.sqlLog.some((s) => s.includes("DROP DATABASE") || s.includes("TEMPLATE"))).toBe(false);
  });

  it("throws when the source's applied migrations cannot be read", async () => {
    const pg = new FakePg();

    seed(pg);
    // No entry for app_dev_wt_x in appliedByDb -> listAppliedMigrations resolves null.
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, {});
    const { ctx } = makeCtx(pg, adapter);

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toThrow(/could not read applied migrations from "app_dev_wt_x"/);
    await expect(promoteWorktreeDb(ctx, paths)).rejects.toSatisfy(isRefusalError);
  });
});

describe("promoteWorktreeDb — success", () => {
  const paths = { source: "app_dev_wt_x", worktreePath: "/wt", mainWorktreePath: "/main" };

  it("judges the copy it installs, not the source that got a migration meanwhile", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    // Main and the source both get m2 while the copy, which still has only m1, is being made.
    const onDisk = { "/main": ["m1"], "/wt": ["m1"] };
    const applied: Record<string, string[]> = { app_dev_wt_x: ["m1"], app_snap_next: ["m1"] };
    const { ctx } = makeCtx(pg, new FakeAdapter(onDisk, applied));

    pg.dumpRestore = () => {
      onDisk["/main"] = ["m1", "m2"];
      onDisk["/wt"] = ["m1", "m2"];
      applied.app_dev_wt_x = ["m1", "m2"];

      return Promise.resolve();
    };

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toMatchObject({
      code: "MIGRATIONS_PENDING",
      message: expect.stringMatching(/pending migration/),
    });

    expect(pg.sqlLog.join("\n")).not.toMatch(/RENAME TO|pg_stat_activity WHERE datname = E'app_dev'/);
    // The copies would otherwise stay behind, as large as base.
    expect([...pg.dbs]).toEqual(["app_dev", "app_snap", "app_dev_wt_x"]);
  });

  it("keeps the new base when the connection is lost right after the rename and the swap runs again", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m0"]);
    pg.applied.set("app_dev_wt_x", ["m1"]);
    const { ctx } = makeCtx(pg, new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"], app_snap_next: ["m1"] }));
    // As @branchkit/node's pooled connector does: the whole callback again, once.
    let lose = true;
    const { connector } = ctx;

    const retrying: PgConnector = {
      withClient: (database, fn) =>
        connector.withClient(database, async (client) => {
          const losing: SqlClient = {
            query: async (text, values) => {
              const result = await client.query(text, values);

              if (lose && text.includes('RENAME TO "app_dev"')) {
                lose = false;

                throw new Error("Connection terminated unexpectedly");
              }

              return result as never;
            },
          };

          return fn(losing).catch((error: Error) => {
            if (error.message.includes("terminated")) {
              return fn(client);
            }

            throw error;
          });
        }),
    };

    await promoteWorktreeDb({ ...ctx, connector: retrying }, paths);

    expect(lose).toBe(false);
    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    const backups = [...pg.dbs].filter((name) => name.includes("_bak_"));

    expect(backups.map((name) => pg.applied.get(name))).toEqual([["m0"]]);
  });

  it("copies the source once and that copy once more, then renames base to the backup and the copies into place", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_dev_wt_x", ["m1"]);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"], app_snap_next: ["m1"] });
    const { ctx } = makeCtx(pg, adapter);

    const backup = await promoteWorktreeDb(ctx, paths);

    expect(backup).toMatch(/^app_dev_bak_\d{14}$/);
    expect(pg.dbs).toContain(backup);
    expect(pg.dumps).toEqual([{ from: "app_dev_wt_x", to: "app_snap_next" }]);

    // Base's clients are disconnected only once nothing is left to copy.
    expect(
      pg.sqlLog.filter((sql) => /^(ALTER DATABASE \S+ (?!ALLOW_)|CREATE DATABASE .* TEMPLATE ")|datname = E'app_dev'/.test(sql))
    ).toEqual([
      'CREATE DATABASE "app_snap_next_base" TEMPLATE "app_snap_next" STRATEGY FILE_COPY;',
      expect.stringContaining("pg_terminate_backend"),
      `ALTER DATABASE "app_dev" RENAME TO "${backup}";`,
      'ALTER DATABASE "app_snap_next_base" RENAME TO "app_dev";',
      'ALTER DATABASE "app_snap_next" RENAME TO "app_snap";',
    ]);

    // A slot follows its database, so base's would keep the server's WAL on behalf of the backup.
    expect(pg.sqlLog.some((sql) => sql.includes("pg_drop_replication_slot"))).toBe(true);
    expect(pg.comments.get("app_dev")).toMatchObject({ promotedFrom: "app_dev_wt_x" });
    // assertPromoteSafe passes [mainWorktreePath, worktreePath] as journalDirs for the source.
    expect(adapter.journalDirsByDb.app_dev_wt_x).toEqual(["/main", "/wt"]);
  });

  it("gives the new snapshot the sync point of the copy that becomes base", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev").add("app_dev_wt_x");
    pg.addSnapshot("app_snap");
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"], app_snap_next: ["m1"] });
    const { ctx } = makeCtx(pg, adapter);
    const notCalled = () => Promise.reject(new Error("not called"));

    ctx.snapshotSync = {
      check: notCalled,
      readPoint: (db) => Promise.resolve(`point of ${db}`),
      readStartPoint: () => Promise.resolve("server/1"),
      update: notCalled,
    };

    await promoteWorktreeDb(ctx, paths);

    expect(pg.comments.get("app_snap")).toMatchObject({ clonedFrom: "app_dev", syncPoint: "point of app_snap_next_base" });
    expect(pg.comments.get("app_dev")).not.toHaveProperty("syncPoint");
  });

  it("stamps lastPromotedAt on the source, preserving its existing provenance", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z", leftBehind: "2" });
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_dev_wt_x", ["m1"]);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"], app_snap_next: ["m1"] });
    const { ctx } = makeCtx(pg, adapter);

    await promoteWorktreeDb(ctx, paths);

    // Base has all of its rows now.
    expect(pg.comments.get("app_dev_wt_x")).not.toHaveProperty("leftBehind");

    // The source keeps its clone provenance and gains the durable promoted mark —
    // base's promotedFrom only names the LAST promote, this survives later ones.
    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({
      clonedFrom: "app_snap",
      clonedAt: "2026-01-01T00:00:00.000Z",
      lastPromotedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
  });

  it("stamps snapshot provenance and the backup carries base's pre-promote history", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_dev_wt_x", ["m1", "m2"]);
    pg.comments.set("app_dev", { promotedAt: "2026-01-01T00:00:00.000Z", promotedFrom: "app_dev_wt_earlier" });

    const adapter = new FakeAdapter(
      { "/main": ["m1", "m2"], "/wt": ["m1", "m2"] },
      { app_dev_wt_x: ["m1", "m2"], app_snap_next: ["m1", "m2"] }
    );

    const { ctx } = makeCtx(pg, adapter);

    await promoteWorktreeDb(ctx, paths);

    const backup = [...pg.dbs].find((n) => /^app_dev_bak_\d{14}$/.test(n));

    expect(backup).toBeDefined();
    // The backup is the old base itself, without what it said about where base came from…
    expect(pg.applied.get(backup as string)).toEqual(["m1"]);
    expect(pg.comments.has(backup as string)).toBe(false);
    // …while the snapshot is a copy of the new one.
    expect(pg.applied.get("app_snap")).toEqual(["m1", "m2"]);
    expect(pg.comments.get("app_snap")).toHaveProperty("snapshotAt");
  });

  it("allows promote with the none adapter and warns that safety is unverified", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m1"]);
    const { ctx, events } = makeCtx(pg, new NoneAdapter());

    await promoteWorktreeDb(ctx, paths);

    expect(logText(events).match(/no migration adapter — cannot verify schema safety/g)).toHaveLength(1);
    expect(pg.comments.get("app_dev")).toMatchObject({ promotedFrom: "app_dev_wt_x" });
  });

  it("does not promote an upgrade of the migration tool that the main checkout, or the main branch, lacks", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev").add("app_dev_wt_x");

    const adapter = Object.assign(new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"], app_snap_next: ["m1"] }), {
      lacksUpgrade: () => Promise.resolve(true),
    });

    adapter.listAppliedMigrations = (_connector, _database, _dirs, onto?: PromoteTarget) =>
      Promise.resolve([...(onto?.lacksUpgrade ? ["the upgrade"] : []), "m1"]);

    const { ctx } = makeCtx(pg, adapter);
    const refusal = { code: "MIGRATIONS_AHEAD", message: expect.stringMatching(/Merge first:\nthe upgrade$/) };

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toMatchObject(refusal);
    const mainBranch = { lacksUpgrade: true, migrations: ["m1"], name: "main" };

    await expect(promoteWorktreeDb(ctx, { ...paths, mainBranch })).rejects.toMatchObject(refusal);
    expect(pg.dumps).toEqual([]);
    expect(await promoteWorktreeDb(ctx, { ...paths, mainBranch: { ...mainBranch, lacksUpgrade: false } })).toMatch(/_bak_/);
  });

  it("does not promote a migration that an upgraded tool would run again, and says how to bring it over", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev").add("app_dev_wt_x");

    for (const worktree of [["m1", "m2"], ["m1"]]) {
      const adapter = new FakeAdapter({ "/main": ["m1", "m2"], "/wt": worktree }, {});

      adapter.listAppliedMigrations = (_connector, _database, _dirs, onto?: PromoteTarget) => Promise.resolve(onto ? ["m1"] : ["m1", "m2"]);

      await expect(promoteWorktreeDb(makeCtx(pg, adapter).ctx, paths)).rejects.toMatchObject({
        code: "MIGRATIONS_PENDING",
        message:
          'refusing to promote: an older version of the migration tool ran 1 migration(s) in "app_dev_wt_x" after a newer one was used there, which would run them again. Run them on "app_dev" with the newer version and merge the rows instead:\nm2',
      });
    }
  });

  it("does not promote what Drizzle ran on only one of the two databases when it does not know the folder", async () => {
    const [init, sale, tax] = ["a", "b", "c"].map((letter, at) => ({ created_at: String(at), hash: letter.repeat(64) }));

    const promote = async (
      base: object[],
      branch: object[] | null,
      { hasBase = true, later, migrations = new NoneAdapter() }: { hasBase?: boolean; later?: object[]; migrations?: MigrationAdapter } = {}
    ): Promise<string | null> => {
      const pg = new FakePg();

      pg.dbs.add("app_dev_wt_x");

      if (hasBase) {
        pg.dbs.add("app_dev");
      }

      pg.drizzleApplied.set("app_dev", base as never).set("app_dev_wt_x", (branch ?? "missing") as never);

      if (later) {
        // What the branch runs once the copy of it is made.
        const { dumpRestore } = pg;

        pg.dumpRestore = async (from, to) => {
          await dumpRestore.call(pg, from, to);
          pg.drizzleApplied.set(from, later as never);
        };
      }

      return promoteWorktreeDb(makeCtx(pg, migrations).ctx, paths);
    };

    await expect(promote([init, sale], [init, { ...tax, name: "20260103120000_fix_tax" }])).rejects.toMatchObject({
      code: "MIGRATIONS_DIFFER",
      message:
        "Drizzle ran migrations on only one of the two databases, and Branchkit can't check them, as it doesn't know their folder\nonly on app_dev: bbbbbbbbbbbb\nonly on app_dev_wt_x: 20260103120000_fix_tax\nIf that folder is not on the main branch yet, merge the code first. If it is, set it as the project's migrations path, or run them on the other database too",
    });

    await expect(promote([init], null)).rejects.toThrow(/folder\nonly on app_dev: a{12}\nIf/);
    // Two migrations can have the same SQL.
    await expect(promote([init], [init, init])).rejects.toThrow(/folder\nonly on app_dev_wt_x: a{12}\nIf/);
    // The same ones, of which only one of the two databases has the names.
    expect(await promote([init, sale], [sale, { ...init, name: "20260101120000_init" }])).toMatch(/_bak_/);
    // What becomes the base is the copy.
    expect(await promote([init], [init], { later: [init, sale] })).toMatch(/_bak_/);
    // Somebody added a comment to the file in between.
    expect(await promote([init, { ...sale, hash: "edited" }], [init, sale])).toMatch(/_bak_/);
    expect(await promote([], [init], { hasBase: false })).toBeNull();
    // Another tool is checked: then a log that Drizzle left behind says nothing.
    const migrations = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"], app_snap_next: ["m1"] });

    expect(await promote([init], null, { migrations })).toMatch(/_bak_/);
  });
});

describe("a clone with a snapshotSync", () => {
  /** A project whose snapshot was taken at `point-1`, and a sync that moves it to `point-2`. */
  function setup(update: SnapshotSync["update"] = () => Promise.resolve("point-2")) {
    const pg = new FakePg();

    pg.dbs.add("app_dev").add("app_snap");
    pg.writes.set("app_dev", 7n);
    pg.comments.set("app_snap", { clonedFrom: "app_dev", snapshotAt: "2026-01-01T00:00:00.000Z", syncPoint: "point-1" });
    const { ctx, events } = makeCtx(pg, new NoneAdapter());

    const sync = {
      check: vi.fn(() => Promise.resolve(null)),
      readPoint: vi.fn(() => Promise.resolve("point-3")),
      readStartPoint: vi.fn(() => Promise.resolve("server/1")),
      update: vi.fn(update),
    };

    ctx.snapshotSync = sync;

    return { ctx, events, pg, sync };
  }

  const refuse = (): Promise<string> => Promise.reject(new Error("base's schema changed\nand more"));

  it("copies only the changed rows into the snapshot first, and remembers where base stood", async () => {
    const { ctx, events, pg, sync } = setup();

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(sync.update).toHaveBeenCalledWith("app_dev", "app_snap", "point-1");
    expect(pg.comments.get("app_snap")).toMatchObject({ baseWrites: "7", clonedFrom: "app_dev", syncPoint: "point-2" });
    expect(pg.comments.get("app_snap")?.snapshotAt).not.toBe("2026-01-01T00:00:00.000Z");
    expect(pg.dumps).toEqual([]);
    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
    expect(events.filter((e) => e.type === "step:start").map((e) => e.step)).toEqual(["sync-snapshot", "clone-db"]);
  });

  it("makes a full copy when the sync refuses, naming the reason: of base's files while nobody uses it", async () => {
    const { ctx, events, pg } = setup(refuse);

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.sqlLog).toContain('CREATE DATABASE "app_snap_next" TEMPLATE "app_dev" STRATEGY FILE_COPY;');
    expect(pg.sqlLog.some((s) => s.includes("pg_terminate_backend") && s.includes("'app_dev'"))).toBe(false);
    expect(pg.dumps).toEqual([]);
    expect(logText(events)).toContain("refresh app_snap from app_dev (full copy: base's schema changed)");
    // The refused sync is over too, or a progress line would go back to it once the copy is done.
    expect(events.filter((e) => e.type === "step:done").map((e) => e.step)).toEqual(["sync-snapshot", "refresh-snapshot", "clone-db"]);
    expect(pg.comments.get("app_snap")).toMatchObject({ clonedFrom: "app_dev", syncPoint: "point-3" });
  });

  it("dumps base while someone uses it, or when its files can't be copied", async () => {
    const inUse = setup(refuse);

    inUse.pg.clients.add("app_dev");
    await createWorktreeDb(inUse.ctx, "app_dev_wt_x");
    expect(inUse.pg.sqlLog.some((s) => s.includes('TEMPLATE "app_dev"'))).toBe(false);
    expect(inUse.pg.dumps).toEqual([{ from: "app_dev", to: "app_snap_next" }]);

    const justConnected = setup(refuse);

    justConnected.pg.failTemplateDbs.add("app_dev");
    await createWorktreeDb(justConnected.ctx, "app_dev_wt_x");
    expect(justConnected.pg.dumps).toEqual([{ from: "app_dev", to: "app_snap_next" }]);
    expect(logText(justConnected.events)).toMatch(/could not copy the files of app_dev: .*accessed by other users/);
  });

  it("makes one full copy of a snapshot from a version without sync points", async () => {
    const { ctx, pg, sync } = setup();

    pg.comments.set("app_snap", { clonedFrom: "app_dev", snapshotAt: "2026-01-01T00:00:00.000Z" });
    await createWorktreeDb(ctx, "app_dev_wt_x");
    expect(sync.update).not.toHaveBeenCalled();
    expect(pg.comments.get("app_snap")?.syncPoint).toBe("point-3");

    await createWorktreeDb(ctx, "app_dev_wt_y");
    expect(sync.update).toHaveBeenCalledWith("app_dev", "app_snap", "point-3");
  });

  it("clones the snapshot as it is, with a warning, when it can't be updated at all", async () => {
    const { ctx, events, pg } = setup(refuse);

    pg.clients.add("app_dev");
    ctx.tools = { dumpRestore: () => Promise.reject(new Error("pg_dump not found")) };
    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(logText(events)).toMatch(/warning: could not update app_snap, so it is used as it is, .* from 2026-01-01.*: pg_dump not found/);
    expect(pg.comments.get("app_snap")?.syncPoint).toBe("point-1");
    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
  });

  it("takes a snapshot without a sync point when base's can't be read", async () => {
    const { ctx, pg, sync } = setup(refuse);

    sync.readPoint.mockRejectedValue(new Error("pg_dump not found"));
    await refreshSnapshot(ctx);
    expect(pg.comments.get("app_snap")).not.toHaveProperty("syncPoint");
  });

  it("copies files on Postgres 14 without the option it doesn't know", async () => {
    const { ctx, pg } = setup(refuse);

    pg.serverVersionNum = 140_000;
    await createWorktreeDb(ctx, "app_dev_wt_x");
    expect(pg.sqlLog).toContain('CREATE DATABASE "app_snap_next" TEMPLATE "app_dev";');
  });

  it("shares the files from Postgres 18 on, and copies them where the file system can't", async () => {
    const copy = 'CREATE DATABASE "app_snap_next" TEMPLATE "app_snap" STRATEGY FILE_COPY;';
    const disconnect = expect.stringMatching(/^SELECT pg_terminate_backend.*'app_snap'/);

    const last = (pg: FakePg): string[] =>
      pg.sqlLog.slice(pg.sqlLog.indexOf("SET file_copy_method = 'clone';"), pg.sqlLog.lastIndexOf(copy) + 1);

    const shared = setup();

    shared.pg.serverVersionNum = 180_000;
    await createWorktreeDb(shared.ctx, "app_dev_wt_x");
    expect(last(shared.pg)).toEqual(["SET file_copy_method = 'clone';", disconnect, copy]);

    const copied = setup();

    copied.pg.serverVersionNum = 180_000;
    copied.pg.failClone = true;
    await createWorktreeDb(copied.ctx, "app_dev_wt_x");

    expect(last(copied.pg)).toEqual([
      "SET file_copy_method = 'clone';",
      disconnect,
      copy,
      "SET file_copy_method = 'copy';",
      disconnect,
      copy,
    ]);

    // Trying the other way would only wait for the client once more.
    const inUse = setup();

    inUse.pg.serverVersionNum = 180_000;
    inUse.pg.failTemplateDbs.add("app_snap");
    await expect(createWorktreeDb(inUse.ctx, "app_dev_wt_x")).rejects.toThrow(/being accessed/);
    expect(inUse.pg.sqlLog.filter((sql) => sql === copy)).toHaveLength(1);
  });
});

describe("syncSnapshotBeforeClone edge cases", () => {
  it("clones with a warning when comparing migrations throws", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");

    const throwing: MigrationAdapter = {
      guardsPromote: true,
      migrateCommand: null,
      migrationsRelativePath: null,
      listOnDiskMigrations: () => Promise.resolve([]),
      hasMigrationsSource: () => Promise.resolve(true),
      listMigrationsOnRef: () => Promise.resolve([]),
      migrationsDir: (d) => d,
      readMigrationSql: () => Promise.resolve(null),
      listAppliedMigrations: () => Promise.reject(new Error("connection reset")),
    };

    const { ctx, events } = makeCtx(pg, throwing);

    await createWorktreeDb(ctx, "app_dev_wt_t");
    expect(logText(events)).toMatch(/could not compare base\/snapshot migrations/);
    expect(pg.dbs.has("app_dev_wt_t")).toBe(true);
  });
});

describe("promoteWorktreeDb best-effort stamp", () => {
  it("warns but still succeeds when stamping lastPromotedAt on the source fails", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.dbs.add("app_dev_wt_src");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_dev_wt_src", ["m1"]);
    pg.failCommentDbs.add("app_dev_wt_src"); // only the source's stamp comment fails
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_src: ["m1"], app_snap_next: ["m1"] });
    const { ctx, events } = makeCtx(pg, adapter);

    await promoteWorktreeDb(ctx, { source: "app_dev_wt_src", worktreePath: "/wt", mainWorktreePath: "/main" });
    expect(logText(events)).toMatch(/could not stamp lastPromotedAt/);
    expect(pg.comments.get("app_dev")).toMatchObject({ promotedFrom: "app_dev_wt_src" });
  });
});

describe("refreshSnapshot after a promote that was cut short", () => {
  it("drops the copy it left behind", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap_next_base");
    await refreshSnapshot(makeCtx(pg, new NoneAdapter()).ctx);
    expect([...pg.dbs]).toEqual(["app_dev", "app_snap"]);
  });
});

describe("replaceBaseAndSnapshot failure path", () => {
  const request = { mainWorktreePath: "/main", source: "app_dev_wt_src", worktreePath: "/wt" };

  function setup() {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_src");
    pg.applied.set("app_dev", ["m0"]);
    pg.applied.set("app_dev_wt_src", ["m1"]);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_src: ["m1"], app_snap_next: ["m1"] });

    return { pg, ...makeCtx(pg, adapter) };
  }

  const backupsOf = (pg: FakePg): string[] => [...pg.dbs].filter((name) => /^app_dev_bak_\d{14}$/.test(name));
  const errorsOf = (events: WorktreeOpEvent[]): string[] => events.filter((e) => e.type === "error").map((e) => e.data);

  it("undoes the first rename when a later statement of the swap fails, and says that base is as it was", async () => {
    const { ctx, events, pg } = setup();

    pg.failCommentDbs.add("app_dev"); // The last statement: both renames have run by then.

    await expect(promoteWorktreeDb(ctx, request)).rejects.toThrow(/COMMENT rejected/);

    expect(pg.applied.get("app_dev")).toEqual(["m0"]);
    expect(backupsOf(pg)).toEqual([]);
    expect([...pg.dbs]).toEqual(["app_dev", "app_snap", "app_dev_wt_src"]);
    expect(errorsOf(events)).toEqual(["promote failed: app_dev was not replaced and is as it was."]);
  });

  it("does not claim to know the outcome when the server is gone", async () => {
    const { ctx, events, pg } = setup();
    let gone = false;

    ctx.connector = interceptQueries(pg, (run, text, values) => {
      gone ||= text.includes('RENAME TO "app_dev"');

      return gone ? Promise.reject(new Error("server closed the connection")) : run(text, values);
    });

    await expect(promoteWorktreeDb(ctx, request)).rejects.toThrow(/server closed/);

    expect(errorsOf(events)).toEqual([
      expect.stringMatching(
        /^promote was interrupted\. If there is a database "app_dev_bak_\d{14}", that is the old app_dev: .* app_snap still needs a refresh/
      ),
    ]);
  });

  it("goes on when only the answer to the swap got lost, so that the snapshot follows", async () => {
    const { ctx, events, pg } = setup();

    ctx.connector = interceptQueries(pg, async (run, text, values) => {
      const result = await run(text, values);

      if (text.includes('RENAME TO "app_dev"')) {
        throw new Error("server closed the connection");
      }

      return result;
    });

    const backup = await promoteWorktreeDb(ctx, request);

    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    expect(pg.applied.get("app_snap")).toEqual(["m1"]);
    expect(backupsOf(pg)).toEqual([backup]);
    expect(errorsOf(events)).toEqual([]);
  });

  it("tries the swap again when a client connected just before it, but not for ever", async () => {
    const { ctx, events, pg } = setup();
    let refusals = 2;

    ctx.connector = interceptQueries(pg, (run, text, values) => {
      if (text.includes('RENAME TO "app_dev"') && refusals > 0) {
        refusals -= 1;

        return Promise.reject(Object.assign(new Error('database "app_dev" is being accessed by other users'), { code: "55006" }));
      }

      return run(text, values);
    });

    await promoteWorktreeDb(ctx, request);
    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    expect(errorsOf(events)).toEqual([]);

    refusals = Number.POSITIVE_INFINITY;
    await expect(promoteWorktreeDb(ctx, request)).rejects.toThrow(/being accessed by other users/);
    expect(errorsOf(events)).toEqual(["promote failed: app_dev was not replaced and is as it was."]);
  });

  it("refuses a base that would make a bad backup before it copies anything", async () => {
    const { ctx, pg } = setup();

    pg.subscriptions.set("app_dev", ["from_staging"]);

    await expect(promoteWorktreeDb(ctx, request)).rejects.toMatchObject({
      code: "HAS_SUBSCRIPTION",
      message: expect.stringMatching(/refusing to promote: app_dev has the .* subscription "from_staging"/),
    });

    pg.subscriptions.clear();
    pg.collations.set("app_dev", { actual: "2.41", recorded: "2.36" });
    const refused = promoteWorktreeDb(ctx, request);

    await expect(refused).rejects.toThrow(/REINDEX DATABASE "app_dev";/);
    await expect(refused).rejects.toSatisfy(isRefusalError);
    expect(pg.dumps).toEqual([]);
    expect([...pg.dbs]).toEqual(["app_dev", "app_snap", "app_dev_wt_src"]);
  });

  it("names the backup and the old snapshot when only the snapshot could not follow", async () => {
    const { ctx, events, pg } = setup();

    ctx.connector = interceptQueries(pg, (run, text, values) =>
      text.includes('RENAME TO "app_snap"') ? Promise.reject(new Error("rename failed")) : run(text, values)
    );

    await expect(promoteWorktreeDb(ctx, request)).rejects.toThrow(/rename failed/);

    expect(pg.applied.get("app_dev")).toEqual(["m1"]);
    const [backup] = backupsOf(pg);

    expect(pg.applied.get(backup)).toEqual(["m0"]);

    expect(errorsOf(events)).toEqual([
      `app_dev was replaced, but app_snap was not: refresh it before you make new branches. The old app_dev is kept as "${backup}".`,
    ]);
  });
});

describe("promoteWorktreeDb when the copy fails", () => {
  it("leaves base and snapshot as they were, with no backup made and nobody disconnected", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    pg.dbs.add("app_dev_wt_src");
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_src: ["m1"] });
    const { ctx, events } = makeCtx(pg, adapter);

    pg.dumpRestore = () => Promise.reject(new Error("pg_restore exited with code 1"));

    await expect(promoteWorktreeDb(ctx, { source: "app_dev_wt_src", worktreePath: "/wt", mainWorktreePath: "/main" })).rejects.toThrow(
      /pg_restore/
    );

    expect([...pg.dbs]).toEqual(expect.arrayContaining(["app_dev", "app_snap", "app_dev_wt_src"]));
    expect([...pg.dbs].some((name) => name.includes("_bak_"))).toBe(false);
    expect(pg.sqlLog.join("\n")).not.toMatch(/pg_terminate_backend|DROP DATABASE IF EXISTS "(app_dev|app_snap)" /);
    expect(events.some((e) => e.type === "error")).toBe(false);
  });
});

describe("step events", () => {
  function steps(events: WorktreeOpEvent[]): [string, string][] {
    return events.filter((e) => e.type === "step:start" || e.type === "step:done").map((e) => [e.type, e.step as string]);
  }

  it("promote emits copy-source, copy-base, replace-base, refresh-snapshot as bracketed steps in order", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.dbs.add("app_dev_wt_src");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_dev_wt_src", ["m1"]);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_src: ["m1"], app_snap_next: ["m1"] });
    const { ctx, events } = makeCtx(pg, adapter);

    await promoteWorktreeDb(ctx, { source: "app_dev_wt_src", worktreePath: "/wt", mainWorktreePath: "/main" });

    expect(steps(events)).toEqual([
      ["step:start", "copy-source"],
      ["step:done", "copy-source"],
      ["step:start", "copy-base"],
      ["step:done", "copy-base"],
      ["step:start", "replace-base"],
      ["step:done", "replace-base"],
      ["step:start", "refresh-snapshot"],
      ["step:done", "refresh-snapshot"],
    ]);

    const start = events.find((e) => e.type === "step:start" && e.step === "replace-base");

    expect(start?.data).toContain("replace app_dev with app_dev_wt_src");
  });

  it("restore emits the same steps, also when there is no base to keep", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev_bak_20260101000000");
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await restoreBackupDb(ctx, "app_dev_bak_20260101000000", "/main");

    expect(steps(events)).toEqual([
      ["step:start", "copy-source"],
      ["step:done", "copy-source"],
      ["step:start", "copy-base"],
      ["step:done", "copy-base"],
      ["step:start", "replace-base"],
      ["step:done", "replace-base"],
      ["step:start", "refresh-snapshot"],
      ["step:done", "refresh-snapshot"],
    ]);
  });

  it("refreshSnapshot and backupBase emit their single step; a failing phase emits no step:done", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await refreshSnapshot(ctx);
    await backupBase(ctx);

    expect(steps(events)).toEqual([
      ["step:start", "refresh-snapshot"],
      ["step:done", "refresh-snapshot"],
      ["step:start", "backup-base"],
      ["step:done", "backup-base"],
    ]);

    const failing = new FakePg();

    failing.dbs.add("app_dev");
    const { ctx: failCtx, events: failEvents } = makeCtx(failing, new PrismaMigrationAdapter());

    failing.dumpRestore = () => Promise.reject(new Error("pg_dump exited with code 1"));
    await expect(refreshSnapshot(failCtx)).rejects.toThrow(/pg_dump/);
    expect(steps(failEvents)).toEqual([["step:start", "refresh-snapshot"]]);
  });

  it("ensure/create emit a clone-db step when cloning from the snapshot", async () => {
    const pg = new FakePg();

    pg.dbs.add("app_dev");
    pg.addSnapshot("app_snap");
    const { ctx, events } = makeCtx(pg, new NoneAdapter());

    await ensureWorktreeDb(ctx, "app_dev_wt_feature");

    expect(steps(events)).toEqual([
      ["step:start", "clone-db"],
      ["step:done", "clone-db"],
    ]);

    // Already-exists path clones nothing and therefore emits no steps.
    const { ctx: againCtx, events: againEvents } = makeCtx(pg, new NoneAdapter());

    await ensureWorktreeDb(againCtx, "app_dev_wt_feature");
    expect(steps(againEvents)).toEqual([]);
  });
});
