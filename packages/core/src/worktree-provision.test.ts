import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PrismaMigrationAdapter } from "./adapters/prisma";
import type { OnEvent, WorktreeOpEvent } from "./pg-ports";
import { FakePg } from "./testing/fake-pg";
import type { NamingConfig } from "./worktree-naming";
import type { WorktreeOpsContext } from "./worktree-ops";
import { type ProvisionRequest, provisionWorktreeDb } from "./worktree-provision";

const NAMING: NamingConfig = {
  baseDbName: "app_dev",
  snapshotDbName: "app_snap",
  devDbPrefix: "app_dev_wt_",
  backupInfix: "_bak_",
};

function makeCtx(pg: FakePg): { ctx: WorktreeOpsContext; events: WorktreeOpEvent[] } {
  const events: WorktreeOpEvent[] = [];
  const onEvent: OnEvent = (e) => events.push(e);

  return { ctx: { connector: pg, tools: pg, naming: NAMING, migrations: new PrismaMigrationAdapter(), onEvent }, events };
}

function seed(pg: FakePg): void {
  pg.dbs.add("app_dev");
  pg.addSnapshot("app_snap");
  pg.applied.set("app_dev", ["m1"]);
  pg.applied.set("app_snap", ["m1"]);
}

async function tmp(): Promise<string> {
  return mkdtemp(join(tmpdir(), "branchkit-provision-"));
}

function request(worktreePath: string, overrides: Partial<ProvisionRequest> = {}): ProvisionRequest {
  return {
    connectionStringForDb: (dbName) => `postgres://localhost/${dbName}`,
    destructive: false,
    injection: { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
    shadowDb: false,
    worktreePath,
    ...overrides,
  };
}

describe("provisionWorktreeDb", () => {
  it("makes nothing when the name of the shadow is taken by a branch", async () => {
    const pg = new FakePg();

    seed(pg);
    pg.dbs.add("app_dev_wt_x_shadow");
    pg.comments.set("app_dev_wt_x_shadow", { clonedFrom: "app_snap", worktreeBranch: "x-shadow" });
    const { ctx } = makeCtx(pg);

    await expect(provisionWorktreeDb(ctx, "app_dev_wt_x", request(await tmp(), { shadowDb: true }))).rejects.toThrow(/it is not one/);
    expect(pg.dbs.has("app_dev_wt_x")).toBe(false);
  });

  it("clones when missing and writes the env file", async () => {
    const pg = new FakePg();

    seed(pg);
    const dir = await tmp();
    const { ctx } = makeCtx(pg);

    const outcome = await provisionWorktreeDb(ctx, "app_dev_wt_x", request(dir));

    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);

    expect(outcome).toMatchObject({
      dbName: "app_dev_wt_x",
      connectionString: "postgres://localhost/app_dev_wt_x",
      wroteFile: join(dir, ".env.local"),
    });

    expect(await readFile(join(dir, ".env.local"), "utf8")).toBe("DATABASE_URL=postgres://localhost/app_dev_wt_x\n");
  });

  it("writes the env file even when the database already exists (repair path)", async () => {
    const pg = new FakePg();

    seed(pg);
    pg.dbs.add("app_dev_wt_x");
    const dir = await tmp();

    // A copy-files convention propagated an env pointing at base.
    await writeFile(join(dir, ".env.local"), "DATABASE_URL=postgres://localhost/app_dev\n");
    const { ctx } = makeCtx(pg);

    await provisionWorktreeDb(ctx, "app_dev_wt_x", request(dir));

    expect(pg.sqlLog.some((s) => s.includes("TEMPLATE"))).toBe(false); // no re-clone
    expect(await readFile(join(dir, ".env.local"), "utf8")).toBe("DATABASE_URL=postgres://localhost/app_dev_wt_x\n");
  });

  it("destructive: true re-clones an existing database", async () => {
    const pg = new FakePg();

    seed(pg);
    pg.dbs.add("app_dev_wt_x");
    const dir = await tmp();
    const { ctx } = makeCtx(pg);

    await provisionWorktreeDb(ctx, "app_dev_wt_x", request(dir, { destructive: true }));

    expect(pg.sqlLog.some((s) => s.includes('CREATE DATABASE "app_snap_next" TEMPLATE "app_snap"'))).toBe(true);
  });

  it("provisions the shadow and injects SHADOW_DATABASE_URL only when enabled", async () => {
    const pg = new FakePg();

    seed(pg);
    const dir = await tmp();
    const { ctx, events } = makeCtx(pg);

    const outcome = await provisionWorktreeDb(ctx, "app_dev_wt_x", request(dir, { shadowDb: true }));

    expect(pg.dbs.has("app_dev_wt_x_shadow")).toBe(true);
    expect(outcome.shadowConnectionString).toBe("postgres://localhost/app_dev_wt_x_shadow");
    const content = await readFile(join(dir, ".env.local"), "utf8");

    expect(content).toContain("DATABASE_URL=postgres://localhost/app_dev_wt_x");
    expect(content).toContain("SHADOW_DATABASE_URL=postgres://localhost/app_dev_wt_x_shadow");
    expect(events.map((e) => e.data).join("\n")).toMatch(/wrote DATABASE_URL, SHADOW_DATABASE_URL to/);
  });

  it("skips the shadow when disabled", async () => {
    const pg = new FakePg();

    seed(pg);
    const dir = await tmp();
    const { ctx } = makeCtx(pg);

    const outcome = await provisionWorktreeDb(ctx, "app_dev_wt_x", request(dir));

    expect(pg.dbs.has("app_dev_wt_x_shadow")).toBe(false);
    expect(outcome.shadowConnectionString).toBeUndefined();
    expect(await readFile(join(dir, ".env.local"), "utf8")).not.toContain("SHADOW_");
  });

  it("display mode provisions without touching disk", async () => {
    const pg = new FakePg();

    seed(pg);
    const { ctx } = makeCtx(pg);

    const outcome = await provisionWorktreeDb(ctx, "app_dev_wt_x", request("/nonexistent", { injection: { mode: "display" } }));

    expect(pg.dbs.has("app_dev_wt_x")).toBe(true);
    expect(outcome.wroteFile).toBeUndefined();
  });

  it("command mode reports the command it ran instead of a file", async () => {
    const pg = new FakePg();

    seed(pg);
    const dir = await tmp();
    const { ctx, events } = makeCtx(pg);

    const outcome = await provisionWorktreeDb(
      ctx,
      "app_dev_wt_x",
      request(dir, { injection: { mode: "command", key: "DATABASE_URL", command: "true" } })
    );

    expect(outcome.wroteFile).toBeUndefined();
    expect(outcome.ranCommand).toBe("true");
    expect(events.map((e) => e.data).join("\n")).toMatch(/ran command: true/);
  });
});
