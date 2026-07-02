import { describe, expect, it } from "vitest";
import { type MigrationAdapter, NoneAdapter, PrismaMigrationAdapter } from "./migration-adapter";
import type { OnEvent, PgConnector, WorktreeOpEvent } from "./pg-ports";
import { FakePg } from "./testing/fake-pg";
import type { NamingConfig } from "./worktree-naming";
import {
  assertNamingSafe,
  backupBase,
  createWorktreeDb,
  dropBackupDb,
  dropWorktreeDb,
  ensureShadowDb,
  ensureWorktreeDb,
  listWorktreeDbs,
  markWorktreeRemoved,
  parseDbMeta,
  promoteWorktreeDb,
  readDbMeta,
  refreshSnapshot,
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
  private readonly onDisk: Record<string, string[]>;
  private readonly appliedByDb: Record<string, string[] | null>;
  constructor(onDisk: Record<string, string[]>, appliedByDb: Record<string, string[] | null>) {
    this.onDisk = onDisk;
    this.appliedByDb = appliedByDb;
  }
  listOnDiskMigrations(dir: string): Promise<string[]> {
    return Promise.resolve(this.onDisk[dir] ?? []);
  }
  listAppliedMigrations(_c: PgConnector, db: string): Promise<string[] | null> {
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
  it("clones from snapshot via TEMPLATE and stamps provenance", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_snap", ["m1"]);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
    expect(pg.sqlLog.some((s) => s.includes('CREATE DATABASE "app_dev_wt_x" TEMPLATE "app_snap"'))).toBe(true);
    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({ clonedFrom: "app_snap" });
    expect(pg.applied.get("app_dev_wt_x")).toEqual(["m1"]);
    // base and snapshot in sync -> no refresh dump.
    expect(pg.dumps).toEqual([]);
  });

  it("refreshes the snapshot first when it has drifted from base", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    pg.applied.set("app_dev", ["m1", "m2"]);
    pg.applied.set("app_snap", ["m1"]); // behind by m2
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dumps).toContainEqual({ from: "app_dev", to: "app_snap" });
    expect(logText(events)).toMatch(/snapshot drifted/);
    // Clone should carry the refreshed (m1,m2) history.
    expect(pg.applied.get("app_dev_wt_x")).toEqual(["m1", "m2"]);
  });

  it("builds the snapshot when it is missing", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.applied.set("app_dev", ["m1"]);
    const { ctx, events } = makeCtx(pg, new PrismaMigrationAdapter());

    await createWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_snap")).toBe(true);
    expect(pg.dumps).toContainEqual({ from: "app_dev", to: "app_snap" });
    expect(logText(events)).toMatch(/snapshot "app_snap" missing/);
  });

  it("refuses to clone over the base or snapshot database", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(createWorktreeDb(ctx, "app_dev")).rejects.toThrow(/it is the base database/);
    await expect(createWorktreeDb(ctx, "app_snap")).rejects.toThrow(/it is the snapshot database/);
    // No DROP/TEMPLATE ever ran against the reserved names.
    expect(pg.sqlLog.some((s) => s.includes("DROP DATABASE") || s.includes("TEMPLATE"))).toBe(false);
  });
});

describe("ensureWorktreeDb", () => {
  it("skips cloning when the database already exists", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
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
    pg.dbs.add("app_snap");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_snap", ["m1"]);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await ensureWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
  });
});

describe("dropWorktreeDb", () => {
  it("drops with FORCE", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev_wt_x");
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await dropWorktreeDb(ctx, "app_dev_wt_x");

    expect(pg.dbs.has("app_dev_wt_x")).toBe(false);
    expect(pg.sqlLog.some((s) => s.includes('DROP DATABASE IF EXISTS "app_dev_wt_x" WITH (FORCE)'))).toBe(true);
  });

  it("refuses to drop the base or snapshot database", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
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

describe("parseDbMeta", () => {
  it("parses a JSON comment and tolerates garbage", () => {
    expect(parseDbMeta('{"clonedFrom":"app_snap"}')).toEqual({ clonedFrom: "app_snap" });
    expect(parseDbMeta(null)).toEqual({});
    expect(parseDbMeta("not json")).toEqual({});
    expect(parseDbMeta('"a string"')).toEqual({});
  });
});

describe("setWorktreeDbProtected", () => {
  it("merges the pin into existing provenance and unpin removes only the pin", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });

    await setWorktreeDbProtected(pg, NAMING, "app_dev_wt_x", true);
    expect(pg.comments.get("app_dev_wt_x")).toMatchObject({ clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });
    expect((await readDbMeta(pg, "app_dev_wt_x")).protectedAt).toBeTruthy();

    await setWorktreeDbProtected(pg, NAMING, "app_dev_wt_x", false);
    expect(pg.comments.get("app_dev_wt_x")).toEqual({ clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });
  });

  it("refuses to pin the base or snapshot database", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");

    await expect(setWorktreeDbProtected(pg, NAMING, "app_dev", true)).rejects.toThrow(/it is the base database/);
    await expect(setWorktreeDbProtected(pg, NAMING, "app_snap", true)).rejects.toThrow(/it is the snapshot database/);
  });
});

describe("protected pin guards", () => {
  it("dropWorktreeDb refuses a pinned database", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(dropWorktreeDb(ctx, "app_dev_wt_x")).rejects.toThrow(/protected \(pinned\)/);
    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
  });

  it("createWorktreeDb refuses to re-clone over a pinned database", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.comments.set("app_dev_wt_x", { protectedAt: "2026-01-01T00:00:00.000Z" });
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await expect(createWorktreeDb(ctx, "app_dev_wt_x")).rejects.toThrow(/protected \(pinned\)/);
    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
    expect(pg.sqlLog.some((s) => s.includes("DROP DATABASE") || s.includes("TEMPLATE"))).toBe(false);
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
    expect(logText(events)).toMatch(/swept 1 orphaned database\(s\), skipped 1 protected/);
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

describe("assertNamingSafe — reserved-namespace overlap", () => {
  it("rejects a devDbPrefix that is a prefix of the base or snapshot name", () => {
    expect(() => assertNamingSafe({ ...NAMING, baseDbName: "app_dev_wt_main", devDbPrefix: "app_dev_wt_" })).toThrow(
      /is a prefix of the base or snapshot database name/
    );
    expect(() => assertNamingSafe({ ...NAMING, snapshotDbName: "app_dev_wt_snap", devDbPrefix: "app_dev_wt_" })).toThrow(
      /is a prefix of the base or snapshot database name/
    );
  });

  it("accepts a prefix that only partially overlaps the base name", () => {
    // "app_dev" does not start with "app_dev_wt_", so no branch slug can derive it.
    expect(() => assertNamingSafe(NAMING)).not.toThrow();
  });
});

describe("refreshSnapshot", () => {
  it("throws when base does not exist", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    await expect(refreshSnapshot(ctx)).rejects.toThrow(/base database "app_dev" does not exist/);
  });

  it("does NOT fire onSnapshotRebuildStart when refused before touching the snapshot", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    let started = false;
    ctx.onSnapshotRebuildStart = () => {
      started = true;
    };
    await expect(refreshSnapshot(ctx)).rejects.toThrow();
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
    expect(pg.dumps).toContainEqual({ from: "app_dev", to: "app_snap" });
    expect(pg.comments.get("app_snap")).toHaveProperty("snapshotAt");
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
    expect(pg.dbs.has(name)).toBe(true);
    expect(pg.dumps).toContainEqual({ from: "app_dev", to: name });
  });

  it("throws when base does not exist", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    await expect(backupBase(ctx)).rejects.toThrow(/nothing to back up/);
  });
});

describe("dropBackupDb", () => {
  it("refuses a name that is not a backup", async () => {
    const pg = new FakePg();
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());
    await expect(dropBackupDb(ctx, "app_dev_wt_x")).rejects.toThrow(/not a backup database/);
  });

  it("drops a valid backup database", async () => {
    const pg = new FakePg();
    const name = "app_dev_bak_20260101000000";
    pg.dbs.add(name);
    const { ctx } = makeCtx(pg, new PrismaMigrationAdapter());

    await dropBackupDb(ctx, name);

    expect(pg.dbs.has(name)).toBe(false);
  });
});

describe("promoteWorktreeDb — guard", () => {
  const paths = { source: "app_dev_wt_x", worktreePath: "/wt", mainWorktreePath: "/main" };

  function seed(pg: FakePg) {
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m1"]);
  }

  it("blocks when the source is ahead of main", async () => {
    const pg = new FakePg();
    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1", "m2"] }, { app_dev_wt_x: ["m1", "m2"] });
    const { ctx } = makeCtx(pg, adapter);

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toThrow(/not on main checkout/);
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

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toThrow(/would regress the schema/);
  });

  it("blocks when the worktree has pending migrations", async () => {
    const pg = new FakePg();
    seed(pg);
    const adapter = new FakeAdapter({ "/main": ["m1", "m2"], "/wt": ["m1", "m2"] }, { app_dev_wt_x: ["m1"] });
    const { ctx } = makeCtx(pg, adapter);

    await expect(promoteWorktreeDb(ctx, paths)).rejects.toThrow(/pending migration/);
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
});

describe("promoteWorktreeDb — success", () => {
  const paths = { source: "app_dev_wt_x", worktreePath: "/wt", mainWorktreePath: "/main" };

  it("backs up base and re-snapshots via instant TEMPLATE clones, with one dump pass source -> base", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_dev_wt_x", ["m1"]);
    const adapter = new FakeAdapter({ "/main": ["m1"], "/wt": ["m1"] }, { app_dev_wt_x: ["m1"] });
    const { ctx } = makeCtx(pg, adapter);

    await promoteWorktreeDb(ctx, paths);

    const backup = Array.from(pg.dbs).find((n) => /^app_dev_bak_\d{14}$/.test(n));
    expect(backup).toBeDefined();
    // The only dump/restore is source -> base; backup + snapshot are TEMPLATE clones of base.
    expect(pg.dumps).toEqual([{ from: "app_dev_wt_x", to: "app_dev" }]);
    expect(pg.sqlLog.some((s) => s.includes(`CREATE DATABASE "${backup}" TEMPLATE "app_dev"`))).toBe(true);
    expect(pg.sqlLog.some((s) => s.includes('CREATE DATABASE "app_snap" TEMPLATE "app_dev"'))).toBe(true);
    expect(pg.comments.get("app_dev")).toMatchObject({ promotedFrom: "app_dev_wt_x" });
  });

  it("stamps snapshot provenance and the backup carries base's pre-promote history", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m1"]);
    pg.applied.set("app_dev_wt_x", ["m1", "m2"]);
    const adapter = new FakeAdapter({ "/main": ["m1", "m2"], "/wt": ["m1", "m2"] }, { app_dev_wt_x: ["m1", "m2"] });
    const { ctx } = makeCtx(pg, adapter);

    await promoteWorktreeDb(ctx, paths);

    const backup = Array.from(pg.dbs).find((n) => /^app_dev_bak_\d{14}$/.test(n));
    expect(backup).toBeDefined();
    // The TEMPLATE backup was taken BEFORE base was replaced, so it carries base's old history…
    expect(pg.applied.get(backup as string)).toEqual(["m1"]);
    // …while the snapshot was TEMPLATE-cloned from the freshly-promoted base.
    expect(pg.applied.get("app_snap")).toEqual(["m1", "m2"]);
    expect(pg.comments.get("app_snap")).toHaveProperty("snapshotAt");
  });

  it("allows promote with the none adapter and warns that safety is unverified", async () => {
    const pg = new FakePg();
    pg.dbs.add("app_dev");
    pg.dbs.add("app_snap");
    pg.dbs.add("app_dev_wt_x");
    pg.applied.set("app_dev", ["m1"]);
    const { ctx, events } = makeCtx(pg, new NoneAdapter());

    await promoteWorktreeDb(ctx, paths);

    expect(logText(events)).toMatch(/no migration adapter — cannot verify schema safety/);
    expect(pg.comments.get("app_dev")).toMatchObject({ promotedFrom: "app_dev_wt_x" });
  });
});
