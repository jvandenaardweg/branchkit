/**
 * Tier 1c — the destructive re-provision (create), the removal hook (claude-remove),
 * the Codex session hook (codex-setup), and the none-adapter posture, all against a
 * real container. Drizzle fixture (server-lifecycle carries Prisma); the command
 * logic here is adapter-independent, so one adapter per suite keeps both represented
 * without doubling runtime.
 *
 * Own file → own container, so it runs in parallel with the other e2e suites.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { type CliProjectEntry, readEnvLine } from "../config";
import { drizzleFixture } from "./adapter-fixtures";
import { createRepo, type GitRepo, makeTmpParent, rmTmp } from "./git-fixture";
import { assertNotHostRepo, cli, type E2eServer, hasDocker, parseJsonLine, resetE2e, startServer, stubE2eEnv } from "./harness";
import { containerMajorFor, resolvePgTools } from "./pg-tools-fixture";
import { BASE_DB, devDbFor, setupBareBase, setupBase } from "./scenario-fixture";

const tools = hasDocker() ? resolvePgTools() : null;
const suite = tools ? describe : describe.skip;
if (hasDocker() && !tools) {
  console.warn("[e2e worktree-lifecycle] Docker present but pg tools unavailable — suite skipped");
}

const fx = drizzleFixture;
const [m1, m2] = fx.migrations;

/** stdin payload for the hook commands, delivered through the real deps.readStdin seam. */
function stdinPayload(payload: unknown): { readStdin: () => Promise<string> } {
  return { readStdin: () => Promise.resolve(typeof payload === "string" ? payload : JSON.stringify(payload)) };
}

/**
 * cli() + the notes the hook commands emit. note() writes to process.stderr
 * directly (never the CLI io — stdout is reserved for hook output), so the
 * harness's `err` capture can't see it; spy on the stream itself.
 */
async function cliCapturingNotes(
  argv: string[],
  depsOverrides: Parameters<typeof cli>[1] = {}
): Promise<{ code: number; notes: string; out: string[] }> {
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    const { code, out } = await cli(argv, depsOverrides);
    return { code, notes: spy.mock.calls.map((call) => String(call[0])).join(""), out };
  } finally {
    spy.mockRestore();
  }
}

suite("worktree lifecycle commands (create, removal hooks, codex-setup, real Postgres)", () => {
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
    stubE2eEnv({ toolsRoot: activeTools.rootDir, configPath: join(tmp, "no-config.json") });
  });
  afterEach(() => {
    resetE2e();
    rmTmp(tmp);
  });

  /** setupBase + a `feat-a` worktree ensured to the in-sync state. */
  async function ensureInSync(): Promise<{ repo: GitRepo; wt: string; devDb: string; url: string }> {
    const repo = await setupBase(server, tmp, fx, [m1, m2]);
    const wt = repo.addWorktree("feat-a");
    const devDb = devDbFor("feat-a");
    const url = server.uriFor(BASE_DB);
    expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);
    return { repo, wt, devDb, url };
  }

  /** Pin a database through the same provenance-comment idiom the app uses. */
  async function pinDb(dbName: string): Promise<void> {
    await server.run(
      "postgres",
      `COMMENT ON DATABASE "${dbName}" IS '{"clonedFrom":"e2e_snapshot","protectedAt":"2026-01-01T00:00:00.000Z"}'`
    );
  }

  /** The shared-object comment (provenance JSON) of a database. */
  async function dbComment(dbName: string): Promise<string> {
    const rows = await server.run("postgres", "SELECT shobj_description(d.oid, 'pg_database') AS c FROM pg_database d WHERE datname = $1", [
      dbName,
    ]);
    return String(rows[0]?.c ?? "");
  }

  describe("create", () => {
    it("destructively re-clones from the snapshot (the opposite of ensure's idempotency) and re-injects the env", async () => {
      const { wt, devDb, url } = await ensureInSync();
      // Branch-local state create must destroy, and a deleted env it must re-write.
      await server.run(devDb, "INSERT INTO widget VALUES (999)");
      rmSync(join(wt, ".env.local"));

      const res = await cli(["create", "--yes", "--json", "--worktree", wt, "--url", url]);
      expect(res.code).toBe(0);
      expect(parseJsonLine<{ dbName: string }>(res.out).dbName).toBe(devDb);

      const widgets = await server.run(devDb, "SELECT count(*)::int AS c FROM widget");
      expect(Number(widgets[0].c)).toBe(3);
      expect(await fx.countApplied(server.run, devDb)).toBe(2);
      expect(readEnvLine(join(wt, ".env.local"), "DATABASE_URL")).toContain(devDb);
    }, 120_000);

    it("refuses without --yes off a TTY (exit 2) and leaves the dev DB untouched", async () => {
      const { wt, devDb, url } = await ensureInSync();
      await server.run(devDb, "INSERT INTO widget VALUES (999)");

      const res = await cli(["create", "--worktree", wt, "--url", url]);
      expect(res.code).toBe(2);
      expect(res.err.join("")).toContain("refusing to proceed without confirmation");
      const widgets = await server.run(devDb, "SELECT count(*)::int AS c FROM widget");
      expect(Number(widgets[0].c)).toBe(4);
    }, 120_000);

    it("refuses a pinned database (exit 2) even with --yes", async () => {
      const { wt, devDb, url } = await ensureInSync();
      await server.run(devDb, "INSERT INTO widget VALUES (999)");
      await pinDb(devDb);

      const res = await cli(["create", "--yes", "--worktree", wt, "--url", url]);
      expect(res.code).toBe(2);
      expect(res.err.join("")).toContain("it is protected");
      // The guard fired before the drop — the branch-local row survived.
      const widgets = await server.run(devDb, "SELECT count(*)::int AS c FROM widget");
      expect(Number(widgets[0].c)).toBe(4);
    }, 120_000);
  });

  describe("claude-remove (WorktreeRemove hook)", () => {
    /** The hook takes no flags — the connection resolves from the repo's .env. */
    function writeRepoEnv(repo: GitRepo, url: string): void {
      writeFileSync(join(repo.root, ".env"), `DATABASE_URL=${url}\n`);
    }

    /** A cli-projects.json entry for the fixture repo with the given removal policy. */
    function stubProjectConfig(repo: GitRepo, autoDrop: boolean): void {
      const entry: CliProjectEntry = {
        repoDir: repo.root,
        naming: defaultNamingForBase(BASE_DB),
        injection: { mode: "file", key: "DATABASE_URL", targetFile: ".env.local", format: "dotenv", autoDetect: false },
        migration: fx.migrationSettings(),
        provisioning: { autoDrop, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
      };
      const configFile = join(tmp, "cli-projects.json");
      writeFileSync(configFile, JSON.stringify({ version: 1, projects: [entry] }, null, 2));
      vi.stubEnv("BRANCHKIT_CONFIG", configFile);
    }

    it("default policy (autoDrop=false) keeps the DB, marks it removed, and prints nothing on stdout", async () => {
      const { repo, wt, devDb, url } = await ensureInSync();
      writeRepoEnv(repo, url);

      const res = await cli(["claude-remove"], stdinPayload({ worktree_path: wt }));
      expect(res.code).toBe(0);
      expect(res.out.filter((l) => l.trim().length > 0)).toEqual([]);
      expect(await server.dbExists(devDb)).toBe(true);
      expect(await dbComment(devDb)).toContain("worktreeRemovedAt");
    }, 120_000);

    it("autoDrop=true drops a branchkit-cloned, unpinned DB", async () => {
      const { repo, wt, devDb, url } = await ensureInSync();
      writeRepoEnv(repo, url);
      stubProjectConfig(repo, true);

      const res = await cli(["claude-remove"], stdinPayload({ worktree_path: wt }));
      expect(res.code).toBe(0);
      expect(await server.dbExists(devDb)).toBe(false);
    }, 120_000);

    it("autoDrop keeps the DB of a branch that another worktree has checked out by now", async () => {
      const { repo, wt, devDb, url } = await ensureInSync();
      writeRepoEnv(repo, url);
      stubProjectConfig(repo, true);
      const recorded = await dbComment(devDb);
      expect(JSON.parse(recorded)).toMatchObject({ worktreeBranch: "feat-a", worktreeToken: expect.any(String) });
      // The worktree went on to a branch without a database; the other one has not claimed feat-a's yet.
      repo.git(["-C", wt, "switch", "-q", "-c", "other"]);
      repo.git(["worktree", "add", "-q", join(repo.parent, "feat-a-again"), "feat-a"]);

      const res = await cliCapturingNotes(["claude-remove"], stdinPayload({ worktree_path: wt }));
      expect(res.code).toBe(0);
      expect(await server.dbExists(devDb)).toBe(true);
      expect(res.notes).toContain("is checked out in");
      expect(await dbComment(devDb)).toBe(recorded);
    }, 120_000);

    it("autoDrop keeps the DB of a detached worktree while the primary checkout is on its branch, and drops it after that", async () => {
      const { repo, wt, devDb, url } = await ensureInSync();
      writeRepoEnv(repo, url);
      stubProjectConfig(repo, true);
      repo.git(["-C", wt, "switch", "-q", "--detach"]);
      repo.git(["switch", "-q", "feat-a"]);

      expect((await cli(["claude-remove"], stdinPayload({ worktree_path: wt }))).code).toBe(0);
      expect(await server.dbExists(devDb)).toBe(true);
      expect(await dbComment(devDb)).not.toContain("worktreeRemovedAt");

      repo.git(["switch", "-q", "main"]);
      expect((await cli(["claude-remove"], stdinPayload({ worktree_path: wt }))).code).toBe(0);
      expect(await server.dbExists(devDb)).toBe(false);
    }, 120_000);

    it("autoDrop guards: pinned and foreign DBs are kept and marked, with a stderr note", async () => {
      const { repo, wt, devDb, url } = await ensureInSync();
      writeRepoEnv(repo, url);
      stubProjectConfig(repo, true);

      // Pinned: the drop opt-in never overrides a pin.
      await pinDb(devDb);
      const pinned = await cliCapturingNotes(["claude-remove"], stdinPayload({ worktree_path: wt }));
      expect(pinned.code).toBe(0);
      expect(pinned.notes).toContain("is protected");
      expect(await server.dbExists(devDb)).toBe(true);
      expect(await dbComment(devDb)).toContain("worktreeRemovedAt");

      // Foreign: a DB branchkit never cloned (no provenance comment) is kept.
      const wtB = repo.addWorktree("feat-b");
      const devDbB = devDbFor("feat-b");
      await server.run("postgres", `CREATE DATABASE "${devDbB}"`);
      const foreign = await cliCapturingNotes(["claude-remove"], stdinPayload({ worktree_path: wtB }));
      expect(foreign.code).toBe(0);
      expect(foreign.notes).toContain("was not cloned by branchkit");
      expect(await server.dbExists(devDbB)).toBe(true);
      expect(await dbComment(devDbB)).toContain("worktreeRemovedAt");
    }, 120_000);

    it("never fails the hook: malformed stdin and a missing worktree_path are notes, exit 0", async () => {
      const garbage = await cliCapturingNotes(["claude-remove"], stdinPayload("not json"));
      expect(garbage.code).toBe(0);
      expect(garbage.notes).toContain("warning:");
      expect(garbage.out.filter((l) => l.trim().length > 0)).toEqual([]);

      const empty = await cliCapturingNotes(["claude-remove"], stdinPayload({}));
      expect(empty.code).toBe(0);
      expect(empty.notes).toContain("nothing to do");
      expect(empty.out.filter((l) => l.trim().length > 0)).toEqual([]);
    }, 120_000);
  });

  describe("codex-setup (SessionStart hook)", () => {
    it("provisions the worktree from a session cwd deep inside it, writing the env at the root, stdout empty", async () => {
      const repo = await setupBase(server, tmp, fx, [m1, m2]);
      writeFileSync(join(repo.root, ".env"), `DATABASE_URL=${server.uriFor(BASE_DB)}\n`);
      const wt = repo.addWorktree("feat-a");
      const devDb = devDbFor("feat-a");
      mkdirSync(join(wt, "src", "deep"), { recursive: true });

      const res = await cli(["codex-setup"], stdinPayload({ cwd: join(wt, "src", "deep") }));
      expect(res.code).toBe(0);
      // stdout becomes Codex model context — it must stay empty.
      expect(res.out.filter((l) => l.trim().length > 0)).toEqual([]);
      expect(await server.dbExists(devDb)).toBe(true);
      expect(await fx.countApplied(server.run, devDb)).toBe(2);
      // The env lands at the worktree ROOT, not the session's subdirectory.
      expect(readEnvLine(join(wt, ".env.local"), "DATABASE_URL")).toContain(devDb);
    }, 120_000);

    it("skips every non-provisionable target with a note and exit 0", async () => {
      // Always pass an explicit cwd: an empty payload falls back to process.cwd(),
      // which under vitest is the branchkit checkout itself.
      const repo = createRepo(tmp);
      assertNotHostRepo(repo.root);

      // The primary checkout: its database is base, never a dev clone.
      const primary = await cliCapturingNotes(["codex-setup"], stdinPayload({ cwd: repo.root }));
      expect(primary.code).toBe(0);
      expect(primary.notes).toContain("primary checkout");
      expect(await server.dbExists(devDbFor("main"))).toBe(false);

      // A detached-HEAD worktree: no branch to derive a database name from.
      const detached = await cliCapturingNotes(["codex-setup"], stdinPayload({ cwd: repo.addDetachedWorktree("detached") }));
      expect(detached.code).toBe(0);
      expect(detached.notes).toContain("detached HEAD state");

      // Not a git worktree at all.
      const plainDir = join(tmp, "plain");
      mkdirSync(plainDir);
      const plain = await cliCapturingNotes(["codex-setup"], stdinPayload({ cwd: plainDir }));
      expect(plain.code).toBe(0);
      expect(plain.notes).toContain("not inside a git worktree");

      // A repo with no resolvable connection (no .env, $DATABASE_URL stubbed empty).
      const other = createRepo(tmp, "other");
      assertNotHostRepo(other.root);
      const unmanaged = await cliCapturingNotes(["codex-setup"], stdinPayload({ cwd: other.addWorktree("feat-x") }));
      expect(unmanaged.code).toBe(0);
      expect(unmanaged.notes).toContain("not a branchkit-managed project");

      for (const res of [primary, detached, plain, unmanaged]) {
        expect(res.out.filter((l) => l.trim().length > 0)).toEqual([]);
      }
    }, 120_000);

    it("a genuine provisioning failure is a warning note, never a failed session", async () => {
      // Context builds (markers + .env present) but the server is unreachable —
      // port 1 refuses instantly, so there is no timeout risk.
      const repo = createRepo(tmp);
      assertNotHostRepo(repo.root);
      await fx.writeMigrations(repo.root, [m1, m2]);
      repo.commitAll("feat: migrations");
      writeFileSync(join(repo.root, ".env"), "DATABASE_URL=postgres://user:pass@127.0.0.1:1/e2e_base\n");
      const wt = repo.addWorktree("feat-a");

      const res = await cliCapturingNotes(["codex-setup"], stdinPayload({ cwd: wt }));
      expect(res.code).toBe(0);
      expect(res.out.filter((l) => l.trim().length > 0)).toEqual([]);
      expect(res.notes).toContain("database provisioning failed");
    }, 120_000);
  });

  describe("none adapter (no migration framework detected)", () => {
    it("ensure works, status reports unguarded/unknown, and promote is allowed with a warning", async () => {
      const repo = await setupBareBase(server, tmp);
      const wt = repo.addWorktree("feat-a");
      const devDb = devDbFor("feat-a");
      const url = server.uriFor(BASE_DB);

      expect((await cli(["ensure", "--worktree", wt, "--url", url])).code).toBe(0);
      const widgets = await server.run(devDb, "SELECT count(*)::int AS c FROM widget");
      expect(Number(widgets[0].c)).toBe(3);

      const status = parseJsonLine((await cli(["status", "--json", "--worktree", wt, "--url", url])).out);
      expect(status.guarded).toBe(false);
      expect(status.migrations.state).toBe("unknown");
      expect(status.migrations.promotable).toBe(false);
      expect(status.migrations.ahead).toEqual([]);
      expect(status.migrations.behind).toEqual([]);
      expect(status.migrations.pending).toEqual([]);

      const human = await cli(["status", "--worktree", wt, "--url", url]);
      expect(human.out.join("\n")).toContain("migrations: unverified (no migration adapter configured)");

      // The inverse of the guarded matrix: promote succeeds (exit 0) despite
      // promotable:false above — safety is unverifiable, not violated.
      await server.run(devDb, "INSERT INTO widget VALUES (777)");
      const promote = await cli(["promote", "--yes", "--worktree", wt, "--url", url]);
      expect(promote.code).toBe(0);
      expect(promote.err.join("")).toContain("promoting without a guard");
      const marker = await server.run(BASE_DB, "SELECT count(*)::int AS c FROM widget WHERE id = 777");
      expect(Number(marker[0].c)).toBe(1);
    }, 120_000);
  });
});
