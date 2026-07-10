/**
 * Tier 1 — the full CLI × adapter × real-Postgres matrix. One suite, run once per
 * adapter via {@link AdapterFixture}, driving the real `runCli()` against a
 * testcontainer with real temp git repos/worktrees, hand-authored on-disk migrations,
 * and SQL-seeded ledgers. No mocking of any CLI boundary.
 *
 * Docker + pg tools required; the suite skips (never fails) without them.
 */
import { join } from "node:path";

import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { readEnvLine } from "../config";
import { type AdapterFixture, drizzleFixture, prismaFixture } from "./adapter-fixtures";
import { createRepo, type GitRepo, makeTmpParent, rmTmp } from "./git-fixture";
import { assertNotHostRepo, cli, type E2eServer, hasDocker, resetE2e, startServer, stubE2eEnv } from "./harness";
import { containerMajorFor, resolvePgTools } from "./pg-tools-fixture";

const BASE_DB = "e2e_base";
const SNAPSHOT_DB = "e2e_base_snapshot";

const tools = hasDocker() ? resolvePgTools() : null;
const suite = tools ? describe : describe.skip;
if (hasDocker() && !tools) {
  console.warn("[e2e cli-matrix] Docker present but pg tools unavailable — suite skipped");
}

/** Query an arbitrary connection string (proves an env-file URL is genuinely connectable). */
async function querySql(url: string, sql: string): Promise<Record<string, unknown>[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(sql)).rows as Record<string, unknown>[];
  } finally {
    await client.end();
  }
}

function devDbFor(branch: string): string {
  // Mirrors defaultNamingForBase("e2e_base") → prefix "e2e_base_dev_", slug of the branch.
  return `e2e_base_dev_${branch.replace(/[^a-z0-9]+/gi, "_")}`;
}

suite("CLI × adapter × real Postgres (testcontainers)", () => {
  // Non-null within the active suite (suite === describe only when tools resolved).
  const activeTools = tools;
  if (!activeTools) {
    return;
  }
  let server: E2eServer;

  beforeAll(async () => {
    server = await startServer(containerMajorFor(activeTools));
  }, 180_000);

  afterAll(async () => {
    await server?.stop();
  });

  let tmp: string;
  beforeEach(async () => {
    await server.dropAllE2e();
    tmp = makeTmpParent();
    // A nonexistent config path → the CLI takes the app-free prisma-then-drizzle
    // auto-detect fallback (the entry never matches, cliProjectsPath returns null).
    stubE2eEnv({ toolsRoot: activeTools.rootDir, configPath: join(tmp, "no-config.json") });
  });
  afterEach(() => {
    resetE2e();
    rmTmp(tmp);
  });

  /** Repo with `names` committed on main + `e2e_base` (widget table + seeded ledger). */
  async function setupBase(fx: AdapterFixture, names: readonly string[]): Promise<GitRepo> {
    const repo = createRepo(tmp);
    assertNotHostRepo(repo.root);
    await fx.writeMigrations(repo.root, names);
    repo.commitAll("feat: migrations");
    await server.run("postgres", `CREATE DATABASE "${BASE_DB}"`);
    await server.run(BASE_DB, "CREATE TABLE widget (id int); INSERT INTO widget VALUES (1),(2),(3);");
    await fx.seedLedger(server.run, BASE_DB, names);
    return repo;
  }

  describe.each([prismaFixture, drizzleFixture])("$name", (fx) => {
    const [m1, m2] = fx.migrations;

    it(
      "scenario 1: ensure provisions the dev DB, survives the ledger through clone, injects a connectable env, and is idempotent",
      async () => {
        const repo = await setupBase(fx, [m1, m2]);
        const wt = repo.addWorktree("feat-a");
        const devDb = devDbFor("feat-a");
        const url = server.uriFor(BASE_DB);

        const first = await cli(["ensure", "--worktree", wt, "--url", url]);
        expect(first.code).toBe(0);

        // Snapshot + dev DB exist; the applied-migration ledger survived dump/restore
        // into the snapshot AND the TEMPLATE clone into the dev DB.
        expect(await server.dbExists(SNAPSHOT_DB)).toBe(true);
        expect(await server.dbExists(devDb)).toBe(true);
        expect(await fx.countApplied(server.run, devDb)).toBe(2);

        // The injected .env.local carries the dev DB URL and is genuinely connectable,
        // seeing the cloned widget data — not the base DB.
        const envUrl = readEnvLine(join(wt, ".env.local"), "DATABASE_URL");
        if (envUrl === null) {
          throw new Error(".env.local has no DATABASE_URL line");
        }
        expect(envUrl).toContain(devDb);
        const widgets = await querySql(envUrl, "SELECT count(*)::int AS c FROM widget");
        expect(Number(widgets[0].c)).toBe(3);

        // A second ensure preserves branch-local data (idempotent — no re-clone).
        await server.run(devDb, "INSERT INTO widget VALUES (999)");
        const second = await cli(["ensure", "--worktree", wt, "--url", url]);
        expect(second.code).toBe(0);
        const after = await server.run(devDb, "SELECT count(*)::int AS c FROM widget");
        expect(Number(after[0].c)).toBe(4);
      },
      120_000
    );
  });
});
