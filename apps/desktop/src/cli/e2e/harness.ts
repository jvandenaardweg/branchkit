/**
 * End-to-end CLI harness: a real testcontainer Postgres driven by real `runCli()`
 * invocations, with ZERO mocking of any CLI boundary. Every input the CLI reads is
 * supplied through its real resolution path:
 *
 *  - connection: `--url` (wins over $DATABASE_URL / the repo's .env)
 *  - project config: `$BRANCHKIT_CONFIG` (a tmp file, or a nonexistent path to
 *    exercise the prisma-then-drizzle auto-detect fallback)
 *  - pg tools: `$BRANCHKIT_PG_DIR`
 *  - start dir: `--worktree` / `--repo`
 *
 * `runCli(argv, deps, io)` returns the exit code in-process, so a full invocation is
 * observable without spawning a process. Docker is required; the whole suite skips
 * when it (or the pg tools) is unavailable, exactly like core's integration suite.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { sep } from "node:path";

import { clearDrizzleAdapterCaches } from "@branchkit/core/adapters/drizzle";
import { startPostgres } from "@branchkit/core/testing/postgres-container";
import { clearGitCaches } from "@branchkit/node/git";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Client } from "pg";
import { vi } from "vitest";

import { type CommandDeps, DEFAULT_DEPS } from "../commands-base";
import { runCli } from "../program";
import { fakeIo } from "../testing";

/** Copy of core's Docker gate: `docker info` succeeds iff a daemon is reachable. */
export function hasDocker(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 8000 });

    return true;
  } catch {
    return false;
  }
}

export type RunSql = (db: string, sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>;

export interface E2eServer {
  /** Connection string for `db` on the container. */
  uriFor(db: string): string;
  /** One-shot query against `db` (test setup + assertions only — the CLI uses its own connector). */
  run: RunSql;
  dbExists(name: string): Promise<boolean>;
  /** DROP every `e2e_%` database with (FORCE) — the per-test reset. */
  dropAllE2e(): Promise<void>;
  stop(): Promise<void>;
}

/** Start a `postgres:<imageMajor>` testcontainer and expose test-side query helpers. */
export async function startServer(imageMajor: number): Promise<E2eServer> {
  const container: StartedPostgreSqlContainer = await startPostgres(imageMajor);
  const baseUri = container.getConnectionUri();

  const uriFor = (db: string): string => {
    const url = new URL(baseUri);

    url.pathname = `/${db}`;

    return url.toString();
  };

  const run: RunSql = async (db, sql, values) => {
    const client = new Client({ connectionString: uriFor(db) });

    await client.connect();

    try {
      return (await client.query(sql, values)).rows as Record<string, unknown>[];
    } finally {
      await client.end();
    }
  };

  return {
    uriFor,
    run,
    dbExists: async (name) => (await run("postgres", "SELECT 1 FROM pg_database WHERE datname = $1", [name])).length > 0,
    async dropAllE2e() {
      const rows = await run("postgres", "SELECT datname FROM pg_database WHERE datname LIKE 'e2e\\_%' ESCAPE '\\'");

      for (const row of rows) {
        await run("postgres", `DROP DATABASE IF EXISTS "${String(row.datname)}" WITH (FORCE)`);
      }
    },
    async stop() {
      await container.stop();
    },
  };
}

/** One in-process CLI invocation. `out` is stdout lines (JSON / command output); `err` is raw stderr writes. */
export async function cli(
  argv: string[],
  depsOverrides: Partial<CommandDeps> = {}
): Promise<{ code: number; out: string[]; err: string[] }> {
  const { io, out, err } = fakeIo();
  const deps: CommandDeps = { ...DEFAULT_DEPS, ...depsOverrides };
  const code = await runCli(argv, deps, io);

  return { code, out, err };
}

/**
 * Stub the env the CLI reads so a forgotten `--url` fails loudly (never touches a real
 * DB), the developer's real `cli-projects.json` is never read, and pg tools resolve to
 * the test bundle. `configPath` may point at a nonexistent file to exercise the
 * app-free auto-detect fallback. Paired with {@link resetE2e} in an afterEach.
 */
export function stubE2eEnv(opts: { toolsRoot: string; configPath: string }): void {
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("BRANCHKIT_CONFIG", opts.configPath);
  vi.stubEnv("BRANCHKIT_PG_DIR", opts.toolsRoot);
}

/** afterEach hygiene: drop env stubs and the module-level git/drizzle caches. */
export function resetE2e(): void {
  vi.unstubAllEnvs();
  clearDrizzleAdapterCaches();
  clearGitCaches();
}

// The branchkit checkout that owns this test file — a fixture repo must never
// resolve inside it (a bug would otherwise run destructive ops against the dev repo).
const HOST_REPO_ROOT = realpathSync(
  execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: import.meta.dirname, encoding: "utf8" }).trim()
);

/** Throw if `mainWorktreeRoot` resolves inside the branchkit checkout. */
export function assertNotHostRepo(mainWorktreeRoot: string): void {
  const resolved = realpathSync(mainWorktreeRoot);

  if (resolved === HOST_REPO_ROOT || resolved.startsWith(HOST_REPO_ROOT + sep)) {
    throw new Error(`refusing to run e2e against the branchkit checkout itself: ${resolved}`);
  }
}

/** The `status --json` payload shape (mirrors runStatus's JSON). */
export interface StatusJson {
  branch: string;
  dbName: string;
  exists: boolean;
  guarded: boolean;
  meta: Record<string, unknown>;
  migrations: { ahead: string[]; behind: string[]; pending: string[]; promotable: boolean; state: string };
}

/** Parse the last non-empty stdout line as JSON (commands print exactly one JSON line with --json). */
export function parseJsonLine<T = StatusJson>(out: string[]): T {
  const line = out.findLast((l) => l.trim().length > 0);

  if (line === undefined) {
    throw new Error("expected a JSON line on stdout");
  }

  return JSON.parse(line) as T;
}
