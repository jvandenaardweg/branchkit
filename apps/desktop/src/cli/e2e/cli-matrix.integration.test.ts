/**
 * Tier 1 — the full CLI × adapter × real-Postgres matrix. One suite, run once per
 * adapter via {@link AdapterFixture}, driving the real `runCli()` against a
 * testcontainer with real temp git repos/worktrees, hand-authored on-disk migrations,
 * and SQL-seeded ledgers. No mocking of any CLI boundary.
 *
 * Docker + pg tools required; the suite skips (never fails) without them.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { CliProjectEntry } from "../config";
import { readEnvLine } from "../config";
import { type AdapterFixture, drizzleFixture, prismaFixture } from "./adapter-fixtures";
import { createRepo, type GitRepo, makeTmpParent, rmTmp } from "./git-fixture";
import {
  assertNotHostRepo,
  cli,
  type E2eServer,
  hasDocker,
  parseJsonLine,
  resetE2e,
  startServer,
  type StatusJson,
  stubE2eEnv,
} from "./harness";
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

const execFileAsync = promisify(execFile);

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

  /** setupBase([m1,m2]) + a `feat-a` worktree ensured to the in-sync state (dev DB applied == disk == [m1,m2]). */
  async function ensureInSync(fx: AdapterFixture): Promise<{ repo: GitRepo; wt: string; devDb: string; url: string }> {
    const [m1, m2] = fx.migrations;
    const repo = await setupBase(fx, [m1, m2]);
    const wt = repo.addWorktree("feat-a");
    const devDb = devDbFor("feat-a");
    const url = server.uriFor(BASE_DB);
    const ensured = await cli(["ensure", "--worktree", wt, "--url", url]);
    expect(ensured.code).toBe(0);
    return { repo, wt, devDb, url };
  }

  describe.each([prismaFixture, drizzleFixture])("$name", (fx) => {
    const [m1, m2, m3] = fx.migrations;

    it("scenario 1: ensure provisions the dev DB, survives the ledger through clone, injects a connectable env, and is idempotent", async () => {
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
    }, 120_000);

    it("scenario 2a: status --json reports in_sync + promotable when applied == disk", async () => {
      const { wt, url } = await ensureInSync(fx);
      const res = await cli(["status", "--json", "--worktree", wt, "--url", url]);
      expect(res.code).toBe(0);
      const status = parseJsonLine(res.out);
      expect(status.exists).toBe(true);
      expect(status.guarded).toBe(true);
      expect(status.migrations.state).toBe("in_sync");
      expect(status.migrations.promotable).toBe(true);
      expect(status.migrations.ahead).toEqual([]);
      expect(status.migrations.behind).toEqual([]);
      expect(status.migrations.pending).toEqual([]);
    }, 120_000);

    it("scenario 2b: status --json reports pending (m3 on disk in the worktree, unapplied)", async () => {
      const { wt, url } = await ensureInSync(fx);
      await fx.writeMigrations(wt, [m1, m2, m3]);
      const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);
      expect(status.migrations.state).toBe("pending");
      expect(status.migrations.pending).toEqual([m3]);
      expect(status.migrations.promotable).toBe(false);
    }, 120_000);

    it("scenario 2c: status --json reports behind (m3 committed on main only)", async () => {
      const { repo, wt, url } = await ensureInSync(fx);
      // m3 lands on the MAIN checkout only; the worktree's on-disk set stays [m1,m2].
      await fx.writeMigrations(repo.root, [m1, m2, m3]);
      repo.commitAll("feat: m3 on main");
      const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);
      expect(status.migrations.state).toBe("behind");
      expect(status.migrations.behind).toEqual([m3]);
      expect(status.migrations.promotable).toBe(false);
    }, 120_000);

    it("scenario 2d: status --json reports ahead (m3 applied in the dev DB, absent from main)", async () => {
      const { wt, devDb, url } = await ensureInSync(fx);
      // m3 applied in the dev DB; on the worktree disk too, so a hash-tracked adapter can
      // name the row via its journal — but absent from the main checkout, hence "ahead".
      await fx.writeMigrations(wt, [m1, m2, m3]);
      await fx.seedLedger(server.run, devDb, [m1, m2, m3]);
      const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);
      expect(status.migrations.state).toBe("ahead");
      expect(status.migrations.ahead).toEqual([m3]);
      expect(status.migrations.promotable).toBe(false);
    }, 120_000);

    it("scenario 3a: promote succeeds when in_sync, terminating a held base connection and copying data + ledger into base", async () => {
      const { wt, devDb, url } = await ensureInSync(fx);
      await server.run(devDb, "INSERT INTO widget VALUES (777)"); // a branch-local marker to prove the copy

      // A live connection on BASE: promote's rename of base to its backup
      // must pg_terminate_backend it, or Postgres refuses with 55006 (object in use).
      const held = new Client({ connectionString: server.uriFor(BASE_DB) });
      // The server-side terminate surfaces as an async 'error' event; swallow it so the
      // expected termination isn't an unhandled exception (same idiom as pg-client's pool).
      held.on("error", () => {});
      await held.connect();
      try {
        const res = await cli(["promote", "--yes", "--worktree", wt, "--url", url]);
        expect(res.code).toBe(0);
      } finally {
        await held.end().catch(() => {
          // already terminated by promote — expected
        });
      }

      const marker = await server.run(BASE_DB, "SELECT count(*)::int AS c FROM widget WHERE id = 777");
      expect(Number(marker[0].c)).toBe(1);
      expect(await fx.countApplied(server.run, BASE_DB)).toBe(2);
    }, 120_000);

    it("scenario 3b: promote refuses without --yes off a TTY (exit 2)", async () => {
      const { wt, url } = await ensureInSync(fx);
      const res = await cli(["promote", "--worktree", wt, "--url", url]);
      expect(res.code).toBe(2);
      expect(res.err.join("")).toContain("refusing to proceed without confirmation");
    }, 120_000);

    it.each([
      { drift: "pending", apply: "worktree" },
      { drift: "behind", apply: "main" },
      { drift: "ahead", apply: "applied" },
    ] as const)(
      "scenario 3c: promote --yes refuses when $drift, naming the migration (exit 2)",
      async ({ apply }) => {
        const { repo, wt, devDb, url } = await ensureInSync(fx);
        if (apply === "worktree") {
          await fx.writeMigrations(wt, [m1, m2, m3]);
        } else if (apply === "main") {
          await fx.writeMigrations(repo.root, [m1, m2, m3]);
          repo.commitAll("feat: m3 on main");
        } else {
          await fx.writeMigrations(wt, [m1, m2, m3]);
          await fx.seedLedger(server.run, devDb, [m1, m2, m3]);
        }
        const res = await cli(["promote", "--yes", "--worktree", wt, "--url", url]);
        expect(res.code).toBe(2);
        const stderr = res.err.join("");
        expect(stderr).toContain("refusing to promote");
        expect(stderr).toContain(m3);
        // base was never overwritten (the guard fired before any mutation).
        expect(await fx.countApplied(server.run, BASE_DB)).toBe(2);
      },
      120_000
    );

    it("scenario 4: the app-free fallback detects the adapter (guarded), with no cli-projects.json entry", async () => {
      // The whole matrix already runs on a nonexistent config path; this asserts the
      // fallbackEntry picked THIS adapter (guarded=true) rather than the none adapter.
      const { wt, url } = await ensureInSync(fx);
      const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);
      expect(status.guarded).toBe(true);
      expect(status.migrations.state).toBe("in_sync");
    }, 120_000);

    it("scenario 5: full lifecycle over real git — list, drop, removed (tag), orphans, sweep, claude-create", async () => {
      const repo = await setupBase(fx, [m1, m2]);
      // A repo .env so claude-create's internal ensure (which passes no --url) resolves the connection.
      const url = server.uriFor(BASE_DB);
      writeFileSync(join(repo.root, ".env"), `DATABASE_URL=${url}\n`);

      const wtA = repo.addWorktree("feat-a");
      const wtB = repo.addWorktree("feat-b");
      const devA = devDbFor("feat-a");
      const devB = devDbFor("feat-b");
      expect((await cli(["ensure", "--worktree", wtA, "--url", url])).code).toBe(0);
      expect((await cli(["ensure", "--worktree", wtB, "--url", url])).code).toBe(0);

      // A decoy the managed-DB LIKE must NOT over-match: `_` are escaped to literals,
      // so "e2e_baseXdevXdecoy" (X where the prefix has "_") is outside the namespace.
      const decoy = "e2e_baseXdevXdecoy";
      await server.run("postgres", `CREATE DATABASE "${decoy}"`);

      // list --json: both worktree DBs, never the decoy or base/snapshot.
      const listed = parseJsonLine<Array<{ name: string; meta: Record<string, unknown> }>>(
        (await cli(["list", "--json", "--repo", repo.root, "--url", url])).out
      );
      const names = listed.map((r) => r.name);
      expect(names).toContain(devA);
      expect(names).toContain(devB);
      expect(names).not.toContain(decoy);

      // drop --yes: feat-a's DB is gone.
      expect((await cli(["drop", "--yes", "--worktree", wtA, "--url", url])).code).toBe(0);
      expect(await server.dbExists(devA)).toBe(false);

      // removed: feat-b's dir is gone but its git record remains → autoDrop=false marks it.
      repo.removeWorktree(wtB);
      expect((await cli(["removed", "--worktree", wtB, "--repo", repo.root, "--url", url])).code).toBe(0);
      expect(await server.dbExists(devB)).toBe(true);
      const comment = await server.run(
        "postgres",
        "SELECT shobj_description(d.oid, 'pg_database') AS c FROM pg_database d WHERE datname = $1",
        [devB]
      );
      expect(String(comment[0].c)).toContain("worktreeRemovedAt");

      // orphans/sweep: prune feat-b's record so no live branch claims its DB.
      repo.git(["worktree", "prune"]);
      const orphans = parseJsonLine<Array<{ name: string; protected: boolean }>>(
        (await cli(["orphans", "--json", "--repo", repo.root, "--url", url])).out
      );
      expect(orphans.map((o) => o.name)).toContain(devB);
      expect(orphans.map((o) => o.name)).not.toContain(decoy);

      expect((await cli(["sweep", "--yes", "--repo", repo.root, "--url", url])).code).toBe(0);
      expect(await server.dbExists(devB)).toBe(false);
      expect(await server.dbExists(decoy)).toBe(true); // never in the namespace, never swept

      // claude-create: WorktreeCreate hook body — makes the worktree AND ensures its DB,
      // echoing the new path as the only stdout line (resolves connection from repo/.env).
      const payload = JSON.stringify({ worktree_request: { base_path: repo.root, isolation_name: "feat-c" } });
      const created = await cli(["claude-create"], { readStdin: () => Promise.resolve(payload) });
      expect(created.code).toBe(0);
      const newDir = created.out.findLast((l) => l.trim().length > 0);
      if (newDir === undefined) {
        throw new Error("claude-create printed no worktree path");
      }
      expect(existsSync(newDir)).toBe(true);
      expect(repo.git(["branch", "--list", "feat-c"])).toContain("feat-c");
      expect(await server.dbExists(devDbFor("feat-c"))).toBe(true);
    }, 120_000);

    it("scenario 5b: with autoDrop, removed keeps a database that has the only copy of rows, and drops another one", async () => {
      const repo = await setupBase(fx, [m1, m2]);
      const url = server.uriFor(BASE_DB);
      const entry: CliProjectEntry = {
        repoDir: repo.root,
        naming: defaultNamingForBase(BASE_DB),
        injection: { mode: "file", key: "DATABASE_URL", targetFile: ".env.local", format: "dotenv", autoDetect: false },
        migration: fx.migrationSettings(),
        provisioning: { autoDrop: true, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
      };
      const configFile = join(tmp, "cli-projects.json");
      writeFileSync(configFile, JSON.stringify({ version: 1, projects: [entry] }, null, 2));
      vi.stubEnv("BRANCHKIT_CONFIG", configFile);

      const [merged, plain] = ["feat-a", "feat-b"].map((branch) => ({ db: devDbFor(branch), path: repo.addWorktree(branch) }));
      for (const { path } of [merged, plain]) {
        expect((await cli(["ensure", "--worktree", path, "--url", url])).code).toBe(0);
      }
      // As a merge of the CLI records it.
      const [{ comment }] = await server.run(
        "postgres",
        `SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = '${merged.db}'`
      );
      const meta = JSON.stringify({ ...JSON.parse(String(comment)), leftBehind: "2" });
      await server.run("postgres", `COMMENT ON DATABASE "${merged.db}" IS '${meta}'`);

      for (const { path } of [merged, plain]) {
        repo.removeWorktree(path);
        expect((await cli(["removed", "--worktree", path, "--repo", repo.root, "--url", url])).code).toBe(0);
      }
      expect([await server.dbExists(merged.db), await server.dbExists(plain.db)]).toEqual([true, false]);
    }, 120_000);

    it("scenario 6: shadow DB provisioning via an explicit cli-projects.json entry", async () => {
      const repo = await setupBase(fx, [m1, m2]);
      const wt = repo.addWorktree("feat-a");
      const devDb = devDbFor("feat-a");
      const shadowDb = `${devDb}_shadow`;
      const url = server.uriFor(BASE_DB);

      // A real app export with shadowDb enabled, matched to this repo by path.
      const entry: CliProjectEntry = {
        repoDir: repo.root,
        naming: defaultNamingForBase(BASE_DB),
        injection: { mode: "file", key: "DATABASE_URL", targetFile: ".env.local", format: "dotenv", autoDetect: false },
        migration: fx.migrationSettings(),
        provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: true },
      };
      const configFile = join(tmp, "cli-projects.json");
      writeFileSync(configFile, JSON.stringify({ version: 1, projects: [entry] }, null, 2));
      vi.stubEnv("BRANCHKIT_CONFIG", configFile);

      expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);
      expect(await server.dbExists(shadowDb)).toBe(true);

      const dbUrl = readEnvLine(join(wt, ".env.local"), "DATABASE_URL");
      const shadowUrl = readEnvLine(join(wt, ".env.local"), "SHADOW_DATABASE_URL");
      expect(dbUrl).toContain(devDb);
      if (shadowUrl === null) {
        throw new Error(".env.local has no SHADOW_DATABASE_URL line");
      }
      expect(shadowUrl).toContain(shadowDb);

      // The shadow is created EMPTY (Prisma resets it on migrate dev) — no cloned data.
      const reg = await server.run(shadowDb, "SELECT to_regclass('public.widget') AS w");
      expect(reg[0].w).toBeNull();
    }, 120_000);
  });

  describe("prisma: unfinished ledger row (scenario 3d)", () => {
    it("an in-progress migration (finished_at NULL) reads as pending and blocks promote", async () => {
      const fx = prismaFixture;
      const [m1, m2, m3] = fx.migrations;
      const repo = await setupBase(fx, [m1, m2]);
      const wt = repo.addWorktree("feat-a");
      const devDb = devDbFor("feat-a");
      const url = server.uriFor(BASE_DB);
      expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);

      // m3 written but only half-applied (finished_at NULL) — the exact blind spot of the
      // adapter's `WHERE finished_at IS NOT NULL`.
      await fx.writeMigrations(wt, [m1, m2, m3]);
      await fx.seedUnfinished?.(server.run, devDb, m3);

      const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);
      expect(status.migrations.state).toBe("pending");
      expect(status.migrations.pending).toEqual([m3]);

      const promote = await cli(["promote", "--yes", "--worktree", wt, "--url", url]);
      expect(promote.code).toBe(2);
      expect(promote.err.join("")).toContain(m3);
    }, 120_000);
  });

  describe("drizzle: cross-journal hash→tag resolution (scenario 3e)", () => {
    it("an applied row named only by the worktree's journal resolves to its tag (not a raw hash) and blocks promote", async () => {
      const fx = drizzleFixture;
      const [m1, m2, m3] = fx.migrations;
      const repo = await setupBase(fx, [m1, m2]);
      const wt = repo.addWorktree("feat-a");
      const devDb = devDbFor("feat-a");
      const url = server.uriFor(BASE_DB);
      expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);

      // m3's journal entry (when/hash) exists ONLY in the worktree, never on main — so the
      // adapter must resolve it via journalDirs=[worktree, main] to name the tag "0002_m3".
      await fx.writeMigrations(wt, [m1, m2, m3]);
      await fx.seedLedger(server.run, devDb, [m1, m2, m3]);

      const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);
      expect(status.migrations.state).toBe("ahead");
      expect(status.migrations.ahead).toEqual([m3]); // the tag, not a 64-char hex hash

      const promote = await cli(["promote", "--yes", "--worktree", wt, "--url", url]);
      expect(promote.code).toBe(2);
      expect(promote.err.join("")).toContain(m3);
    }, 120_000);
  });

  describe("subprocess smoke (scenario 7, prisma)", () => {
    it("a real `node <cli-bundle>` process resolves config + connection and prints the same status JSON", async () => {
      const fx = prismaFixture;
      const [m1, m2] = fx.migrations;
      const repo = await setupBase(fx, [m1, m2]);
      const wt = repo.addWorktree("feat-a");
      const url = server.uriFor(BASE_DB);
      expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);

      // Build and drive the ACTUAL shipped CLI bundle as a separate process — the real
      // argv/exit-code/stdout contract, not the in-process runCli path.
      const desktopRoot = resolve(import.meta.dirname, "..", "..", "..");
      execFileSync(process.execPath, [join(desktopRoot, "scripts", "build-cli.mjs")], { cwd: desktopRoot, stdio: "ignore" });
      const bundle = join(desktopRoot, "resources", "cli", "branchkit.cjs");

      // execFileAsync rejects on a non-zero exit, so resolving here IS the exit-0 proof.
      const { stdout } = await execFileAsync(process.execPath, [bundle, "status", "--json", "--worktree", wt, "--url", url], {
        env: {
          ...process.env,
          DATABASE_URL: "",
          BRANCHKIT_CONFIG: join(tmp, "no-config.json"),
          BRANCHKIT_PG_DIR: activeTools.rootDir,
        },
      });
      const status = JSON.parse(stdout.trim()) as StatusJson;
      expect(status.exists).toBe(true);
      expect(status.guarded).toBe(true);
      expect(status.migrations.state).toBe("in_sync");
    }, 180_000);
  });
});
