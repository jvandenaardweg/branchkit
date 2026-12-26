import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import { injectConnection } from "@branchkit/core/env-injection";
import { isRefusalError } from "@branchkit/core/errors";
import type { Doubt } from "@branchkit/core/orphans";
import type { PgToolRunner, WorktreeOpEvent } from "@branchkit/core/pg-ports";
import { FakePg } from "@branchkit/core/testing/fake-pg";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import type { WorktreeOpsContext } from "@branchkit/core/worktree-ops";
import { describe, expect, it } from "vitest";

import type { InjectionSettings, ProvisioningSettings } from "../shared/domain";
import { type RunActionDeps, runAction, type WorktreeOps } from "./actions";

const NAMING: NamingConfig = {
  baseDbName: "app_dev",
  snapshotDbName: "app_snap",
  devDbPrefix: "app_dev_wt_",
  backupInfix: "_bak_",
};

type Call = [string, ...unknown[]];

function fakeOps(dbNames: string[] = []): { ops: WorktreeOps; calls: Call[] } {
  const calls: Call[] = [];
  const ops: WorktreeOps = {
    refreshSnapshot: () => {
      calls.push(["refresh"]);
      return Promise.resolve();
    },
    repairCollation: () => {
      calls.push(["repairCollation"]);
      return Promise.resolve();
    },
    backupBase: () => {
      calls.push(["backup"]);
      return Promise.resolve("app_dev_bak_20260101000000");
    },
    dropBackupDb: (_ctx, name) => {
      calls.push(["dropBackup", name]);
      return Promise.resolve();
    },
    restoreBackupDb: (_ctx, name, mainWorktreePath) => {
      calls.push(["restoreBackup", name, mainWorktreePath]);
      return Promise.resolve();
    },
    provisionWorktreeDb: async (_ctx, dbName, req) => {
      calls.push(["provision", dbName, { destructive: req.destructive, shadowDb: req.shadowDb }]);
      // Delegate to the real injector so the file-mode test still proves runAction
      // threads injection/worktreePath through the provision request.
      const outcome = await injectConnection(req.injection, req.worktreePath, req.connectionStringForDb(dbName));
      return { dbName, ...outcome };
    },
    dropWorktreeDb: (_ctx, dbName) => {
      calls.push(["drop", dbName]);
      return Promise.resolve();
    },
    listWorktreeDbs: () => {
      calls.push(["listWorktreeDbs"]);
      return Promise.resolve(dbNames);
    },
    listWorktreeDbsWithMeta: () => {
      calls.push(["listWorktreeDbs"]);
      return Promise.resolve(dbNames.map((name) => ({ meta: {}, name })));
    },
    promoteWorktreeDb: (_ctx, args) => {
      calls.push(["promote", args]);
      return Promise.resolve();
    },
    purgeProjectDbs: () => {
      calls.push(["purgeProject"]);
      return Promise.resolve(["app_snap"]);
    },
    sweepOrphanDbs: (_ctx, names) => {
      calls.push(["sweep", names]);
      return Promise.resolve({ dropped: names, skipped: [] });
    },
  };
  return { ops, calls };
}

const PROVISIONING: ProvisioningSettings = { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false };

const LEFT_OVER = new Map<string, Doubt | null>([
  ["app_dev_wt_dead_a", null],
  ["app_dev_wt_dead_b", null],
  ["app_dev_wt_gone", null],
  ["app_dev_wt_theirs", { message: "made for a worktree of another clone: /x", reason: "clone" }],
  ["app_dev_wt_unknown", { message: "git failed", reason: "unknown" }],
]);

function makeDeps({ ctx, ...overrides }: Partial<Omit<RunActionDeps, "ctx">> & { ctx?: Partial<WorktreeOpsContext> } = {}): RunActionDeps {
  return {
    ctx: {
      naming: NAMING,
      connector: new FakePg(),
      tools: {} as unknown as PgToolRunner,
      migrations: new NoneAdapter(),
      onEvent: () => {},
      ...ctx,
    },
    injection: { mode: "display" },
    provisioning: PROVISIONING,
    getBranchForPath: () => Promise.resolve("feature/foo"),
    getMainWorktreeRoot: () => Promise.resolve("/repo"),
    leftOver: (_repoDir, _naming, dbs) => Promise.resolve(new Map([...LEFT_OVER].filter(([name]) => dbs.some((db) => db.name === name)))),
    linkState: (path) => Promise.resolve({ context: { liveWorktrees: new Map() }, identity: { branch: null, path, token: null } }),
    listWorktrees: () =>
      Promise.resolve([
        { path: "/repo", branch: "main", isMain: true, head: "aaa" },
        { path: "/repo/wt", branch: "feature/foo", isMain: false, head: "bbb" },
        { path: process.cwd(), branch: "main", isMain: false, head: "ccc" },
      ]),
    connectionStringForDb: (db) => `postgres://u:p@localhost:5432/${db}`,
    fetchOrigin: () => Promise.resolve({ refUpdates: [] }),
    resolveOriginMigrations: () => Promise.resolve({ defaultBranch: null, lastFetchedAt: null, migrations: null }),
    ...overrides,
  };
}

/** A None-like adapter carrying a runnable migrate command, for migrateBase tests. */
function adapterWithCommand(command: string): MigrationAdapter {
  return Object.assign(new NoneAdapter(), { migrateCommand: command });
}

function collect(): { onEvent: (e: WorktreeOpEvent) => void; events: WorktreeOpEvent[] } {
  const events: WorktreeOpEvent[] = [];
  return { onEvent: (e) => events.push(e), events };
}

describe("runAction", () => {
  it("create resolves the branch db name, provisions destructively, and reports the connection string", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "create", worktreePath: "/repo/wt" }, onEvent, undefined, ops);

    expect(calls).toContainEqual(["provision", "app_dev_wt_feature_foo", { destructive: true, shadowDb: false }]);
    // The activity-log echo masks the password; no event leaks the real secret.
    expect(events.map((e) => e.data)).toContainEqual("connection string: postgres://u:***@localhost:5432/app_dev_wt_feature_foo");
    expect(events.some((e) => e.data.includes("u:p@"))).toBe(false);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("ensure provisions non-destructively and carries the project's shadow setting", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(
      makeDeps({ provisioning: { ...PROVISIONING, shadowDb: true } }),
      { kind: "ensure", worktreePath: "/repo/wt" },
      onEvent,
      undefined,
      ops
    );

    expect(calls).toContainEqual(["provision", "app_dev_wt_feature_foo", { destructive: false, shadowDb: true }]);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("ensure requires a worktree path", async () => {
    const { ops } = fakeOps();
    const { onEvent } = collect();
    await expect(runAction(makeDeps(), { kind: "ensure" }, onEvent, undefined, ops)).rejects.toThrow(/ensure requires a worktree/);
  });

  it("create in file mode writes the connection string into the worktree file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "branchkit-action-"));
    const injection: InjectionSettings = { mode: "file", targetFile: ".env", key: "DATABASE_URL" };
    const { ops } = fakeOps();
    const { onEvent } = collect();

    const listWorktrees = () => Promise.resolve([{ path: dir, branch: "feature/foo", isMain: false, head: "bbb" }]);
    await runAction(makeDeps({ injection, listWorktrees }), { kind: "create", worktreePath: dir }, onEvent, undefined, ops);

    expect(await readFile(join(dir, ".env"), "utf8")).toContain("DATABASE_URL=postgres://u:p@localhost:5432/app_dev_wt_feature_foo");
  });

  it("promote passes the resolved source db + main worktree path", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();

    await runAction(makeDeps(), { kind: "promote", worktreePath: "/repo/wt" }, onEvent, undefined, ops);

    expect(calls).toContainEqual([
      "promote",
      {
        source: "app_dev_wt_feature_foo",
        worktreePath: "/repo/wt",
        mainWorktreePath: "/repo",
        defaultBranch: null,
        originMigrations: null,
      },
    ]);
  });

  it("promote threads the resolved origin state into the guard", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    const deps = makeDeps({
      resolveOriginMigrations: () =>
        Promise.resolve({ defaultBranch: "origin/main", lastFetchedAt: 1_752_800_000_000, migrations: ["m1", "m2"] }),
    });

    await runAction(deps, { kind: "promote", worktreePath: "/repo/wt" }, onEvent, undefined, ops);

    expect(calls).toContainEqual([
      "promote",
      {
        source: "app_dev_wt_feature_foo",
        worktreePath: "/repo/wt",
        mainWorktreePath: "/repo",
        defaultBranch: "origin/main",
        originMigrations: ["m1", "m2"],
      },
    ]);
  });

  it("promote requires a worktree path", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    await expect(runAction(makeDeps(), { kind: "promote" }, onEvent, undefined, ops)).rejects.toThrow(/promote requires a worktree/);
    expect(calls).toEqual([]);
  });

  it("drop resolves the branch db name and drops the worktree db", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "drop", worktreePath: "/repo/wt" }, onEvent, undefined, ops);

    expect(calls).toContainEqual(["drop", "app_dev_wt_feature_foo"]);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it.each(["create", "drop", "promote"] as const)(
    "%s refuses when the worktree has another database than the user was asked about",
    async (kind) => {
      const { ops, calls } = fakeOps();
      const { onEvent } = collect();
      const run = (dbName: string): Promise<void> =>
        runAction(makeDeps(), { dbName, kind, worktreePath: "/repo/wt" }, onEvent, undefined, ops);

      await expect(run("app_dev_wt_before")).rejects.toThrow(/is on feature\/foo now, whose database is "app_dev_wt_feature_foo"/);
      expect(calls).toEqual([]);
      await run("app_dev_wt_feature_foo");
      expect(calls).toHaveLength(1);
    }
  );

  it("drop requires a worktree path", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    await expect(runAction(makeDeps(), { kind: "drop" }, onEvent, undefined, ops)).rejects.toThrow(/drop requires a worktree/);
    expect(calls).toEqual([]);
  });

  it("refresh dispatches to the snapshot rebuild op and exits cleanly", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "refresh" }, onEvent, undefined, ops);

    expect(calls).toEqual([["refresh"]]);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("backup dispatches to the base backup op and exits cleanly", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "backup" }, onEvent, undefined, ops);

    expect(calls).toEqual([["backup"]]);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("dropBackup drops a valid backup database", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "dropBackup", dbName: "app_dev_bak_20260101000000" }, onEvent, undefined, ops);

    expect(calls).toContainEqual(["dropBackup", "app_dev_bak_20260101000000"]);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("rejects dropBackup with a non-backup name", async () => {
    const { ops } = fakeOps();
    const { onEvent } = collect();
    await expect(runAction(makeDeps(), { kind: "dropBackup", dbName: "app_dev_wt_x" }, onEvent, undefined, ops)).rejects.toThrow(
      /valid backup database name/
    );
  });

  it("echoes a passwordless connection string unredacted", async () => {
    const { ops } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(
      makeDeps({ connectionStringForDb: (db) => `postgres://localhost:5432/${db}` }),
      { kind: "create", worktreePath: "/repo/wt" },
      onEvent,
      undefined,
      ops
    );

    expect(events.map((e) => e.data)).toContainEqual("connection string: postgres://localhost:5432/app_dev_wt_feature_foo");
  });

  it("echoes an unparseable connection string verbatim", async () => {
    const { ops } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(
      makeDeps({ connectionStringForDb: () => "not a url" }),
      { kind: "create", worktreePath: "/repo/wt" },
      onEvent,
      undefined,
      ops
    );

    expect(events.map((e) => e.data)).toContainEqual("connection string: not a url");
  });

  it("restoreBackup forwards a valid backup name and the main worktree path (behind-main warning)", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "restoreBackup", dbName: "app_dev_bak_20260101000000" }, onEvent, undefined, ops);

    expect(calls).toContainEqual(["restoreBackup", "app_dev_bak_20260101000000", "/repo"]);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("rejects restoreBackup with a non-backup name", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    await expect(runAction(makeDeps(), { kind: "restoreBackup", dbName: "app_dev_wt_x" }, onEvent, undefined, ops)).rejects.toThrow(
      /valid backup database name/
    );
    expect(calls).toEqual([]);
  });

  it("refuses to create a db for a detached HEAD worktree", async () => {
    const { ops } = fakeOps();
    const { onEvent } = collect();
    await expect(
      runAction(
        makeDeps({ getBranchForPath: () => Promise.resolve(null) }),
        { kind: "create", worktreePath: "/repo/wt" },
        onEvent,
        undefined,
        ops
      )
    ).rejects.toThrow(/detached HEAD/);
  });

  it("dropOrphan drops a database the fresh orphan set contains", async () => {
    const { ops, calls } = fakeOps(["app_dev_wt_gone", "app_dev_wt_main"]);
    const { onEvent } = collect();

    await runAction(makeDeps(), { kind: "dropOrphan", dbName: "app_dev_wt_gone" }, onEvent, undefined, ops);

    expect(calls).toContainEqual(["drop", "app_dev_wt_gone"]);
  });

  it("dropOrphan keeps a database with rows that are nowhere else, unless the user asked for it", async () => {
    const { ops, calls } = fakeOps(["app_dev_wt_gone"]);
    const { onEvent } = collect();
    const pg = new FakePg();
    pg.dbs.add("app_dev_wt_gone");
    pg.comments.set("app_dev_wt_gone", { leftBehind: "2" });
    const drop = (unattended: boolean): Promise<void> =>
      runAction(
        makeDeps({ ctx: { connector: pg } }),
        { dbName: "app_dev_wt_gone", kind: "dropOrphan", unattended },
        onEvent,
        undefined,
        ops
      );

    await expect(drop(true)).rejects.toThrow(/rows that its last merge left only there/);
    expect(calls.some(([name]) => name === "drop")).toBe(false);
    await drop(false);
    expect(calls).toContainEqual(["drop", "app_dev_wt_gone"]);
  });

  it("dropOrphan rejects a non-worktree-clone name without touching the catalog", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();

    await expect(runAction(makeDeps(), { kind: "dropOrphan", dbName: "app_dev" }, onEvent, undefined, ops)).rejects.toThrow(
      /worktree-clone database name/
    );
    expect(calls).toEqual([]);
  });

  it("dropOrphan refuses a database a live worktree claims (stale renderer)", async () => {
    // The graph said orphaned, but by execution time a worktree has it again.
    const { ops, calls } = fakeOps(["app_dev_wt_main"]);
    const { onEvent } = collect();

    await expect(runAction(makeDeps(), { kind: "dropOrphan", dbName: "app_dev_wt_main" }, onEvent, undefined, ops)).rejects.toThrow(
      /a live worktree claims it/
    );
    expect(calls.some(([name]) => name === "drop")).toBe(false);
  });

  it("dropOrphan drops one that may still be in use only when that was accepted, and none when git can't say", async () => {
    const { ops, calls } = fakeOps(["app_dev_wt_theirs", "app_dev_wt_unknown"]);
    const { onEvent } = collect();
    const drop = (dbName: string, acceptDoubt?: boolean): Promise<void> =>
      runAction(makeDeps(), { acceptDoubt, dbName, kind: "dropOrphan" }, onEvent, undefined, ops);

    await expect(drop("app_dev_wt_theirs")).rejects.toThrow(/may still be in use: made for a worktree of another clone/);
    await expect(drop("app_dev_wt_unknown", true)).rejects.toThrow(/git failed/);
    expect(calls.some(([name]) => name === "drop")).toBe(false);
    await drop("app_dev_wt_theirs", true);
    expect(calls).toContainEqual(["drop", "app_dev_wt_theirs"]);
  });

  it("sweepOrphans passes only what is left over for certain, looked up again", async () => {
    const { ops, calls } = fakeOps([
      "app_dev_wt_dead_a",
      "app_dev_wt_dead_b",
      "app_dev_wt_main",
      "app_dev_wt_theirs",
      "app_dev_wt_unknown",
    ]);
    const { onEvent } = collect();

    await runAction(makeDeps(), { kind: "sweepOrphans" }, onEvent, undefined, ops);

    expect(calls).toContainEqual(["sweep", ["app_dev_wt_dead_a", "app_dev_wt_dead_b"]]);
  });

  it("sweepOrphans exits cleanly without sweeping when there are no orphans", async () => {
    const { ops, calls } = fakeOps(["app_dev_wt_main"]);
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "sweepOrphans" }, onEvent, undefined, ops);

    expect(calls.some(([name]) => name === "sweep")).toBe(false);
    expect(events.map((e) => e.data)).toContainEqual("no orphaned databases");
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("purgeProject delegates to purgeProjectDbs and exits cleanly", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "purgeProject" }, onEvent, undefined, ops);

    expect(calls).toEqual([["purgeProject"]]);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("repairCollation dispatches to the collation repair op and exits cleanly", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();

    await runAction(makeDeps(), { kind: "repairCollation" }, onEvent, undefined, ops);

    expect(calls).toEqual([["repairCollation"]]);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("migrateBase throws when no worktree is supplied", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    await expect(
      runAction(makeDeps({ ctx: { migrations: adapterWithCommand("true") } }), { kind: "migrateBase" }, onEvent, undefined, ops)
    ).rejects.toThrow(/migrateBase requires a worktree/);
    expect(calls).toEqual([]);
  });

  it.each(["create", "ensure", "drop", "promote", "migrateBase"] as const)(
    "%s refuses a path that is not a worktree of the project, before touching anything",
    async (kind) => {
      const { ops, calls } = fakeOps();
      const { onEvent } = collect();
      const deps = makeDeps({ ctx: { migrations: adapterWithCommand("true") } });
      await expect(runAction(deps, { kind, worktreePath: "/etc" }, onEvent, undefined, ops)).rejects.toSatisfy(
        (e: unknown) => isRefusalError(e) && /not a worktree of this project/.test(String(e))
      );
      expect(calls).toEqual([]);
    }
  );

  it("migrateBase throws when the adapter has no migrate command", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    await expect(runAction(makeDeps(), { kind: "migrateBase", worktreePath: process.cwd() }, onEvent, undefined, ops)).rejects.toThrow(
      /no migration command configured/
    );
    expect(calls).toEqual([]);
  });

  it("migrateBase runs the command against base, then refreshes the snapshot", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();
    let rebuildStarted = false;
    const deps = makeDeps({
      ctx: {
        migrations: adapterWithCommand("true"),
        onSnapshotRebuildStart: () => {
          rebuildStarted = true;
        },
      },
    });

    await runAction(deps, { kind: "migrateBase", worktreePath: process.cwd() }, onEvent, undefined, ops);

    expect(calls).toEqual([["refresh"]]);
    expect(rebuildStarted).toBe(true);
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("migrateBase does NOT refresh the snapshot when the migration command fails", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    const deps = makeDeps({ ctx: { migrations: adapterWithCommand("exit 1") } });

    await expect(runAction(deps, { kind: "migrateBase", worktreePath: process.cwd() }, onEvent, undefined, ops)).rejects.toThrow(
      /exited with code 1/
    );
    expect(calls).toEqual([]);
  });

  it("fetchOrigin calls the dep, logs each ref update + the outcome, touches no ops, and exits 0", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent, events } = collect();
    let fetched = 0;
    const deps = makeDeps({
      fetchOrigin: () => {
        fetched += 1;
        return Promise.resolve({ refUpdates: ["abc123..def456  main       -> origin/main"] });
      },
    });

    await runAction(deps, { kind: "fetchOrigin" }, onEvent, undefined, ops);

    expect(fetched).toBe(1);
    expect(calls).toEqual([]);
    expect(events).toContainEqual({ type: "log", data: "fetching origin…" });
    expect(events).toContainEqual({ type: "log", data: "abc123..def456  main       -> origin/main" });
    expect(events).toContainEqual({ type: "log", data: "origin fetched — 1 ref updated" });
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("fetchOrigin logs the up-to-date outcome when nothing moved", async () => {
    const { ops } = fakeOps();
    const { onEvent, events } = collect();
    const deps = makeDeps({ fetchOrigin: () => Promise.resolve({ refUpdates: [] }) });

    await runAction(deps, { kind: "fetchOrigin" }, onEvent, undefined, ops);

    expect(events).toContainEqual({ type: "log", data: "origin fetched — already up to date" });
    expect(events.at(-1)).toEqual({ type: "exit", data: "0" });
  });

  it("fetchOrigin propagates the git failure (no exit 0)", async () => {
    const { ops } = fakeOps();
    const { onEvent, events } = collect();
    const deps = makeDeps({ fetchOrigin: () => Promise.reject(new Error("git fetch origin failed: auth")) });

    await expect(runAction(deps, { kind: "fetchOrigin" }, onEvent, undefined, ops)).rejects.toThrow(/git fetch origin failed: auth/);
    expect(events.some((e) => e.type === "exit")).toBe(false);
  });

  it("throws on an unknown action kind", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    await expect(
      runAction(makeDeps(), { kind: "bogus" } as unknown as Parameters<typeof runAction>[1], onEvent, undefined, ops)
    ).rejects.toThrow(/unknown action: bogus/);
    expect(calls).toEqual([]);
  });

  it("aborts before running when the signal is already aborted", async () => {
    const { ops, calls } = fakeOps();
    const { onEvent } = collect();
    await expect(runAction(makeDeps(), { kind: "refresh" }, onEvent, AbortSignal.abort(), ops)).rejects.toThrow(/cancelled/);
    expect(calls).toEqual([]);
  });
});
