/**
 * Shared CLI test fakes. Only the true process boundaries are faked (context,
 * git, fs, confirm, tty) — the core DB operations run for real against a FakePg,
 * so tests prove behavior (pins respected, provenance honored, guards enforced)
 * rather than argument mapping. Used by every src/cli test suite.
 */
import type { MigrationAdapter } from "@branchkit/core/adapters/adapter";
import { NoneAdapter } from "@branchkit/core/adapters/none";
import type { Doubt } from "@branchkit/core/orphans";
import { FakePg } from "@branchkit/core/testing/fake-pg";

import type { CommandDeps, Print } from "./commands-base";
import type { CliProjectEntry } from "./config";
import type { CliContext } from "./context";
import type { CliIo } from "./output";

export type Call = [string, ...unknown[]];

export function entry(overrides: Partial<CliProjectEntry> = {}): CliProjectEntry {
  return {
    repoDir: "/repo",
    naming: { baseDbName: "app_dev", snapshotDbName: "app_snap", devDbPrefix: "app_wt_", backupInfix: "_bak_" },
    injection: { mode: "file", targetFile: ".env.local", key: "DATABASE_URL" },
    migration: { type: "none" },
    provisioning: { autoDrop: false, autoEnsure: false, notifyOnSuccess: true, shadowDb: false },
    ...overrides,
  };
}

export interface FakeOptions {
  /** Migration adapter for the context (default: NoneAdapter). */
  adapter?: MigrationAdapter;
  /** Branch getBranchForPath reports; null = detached HEAD. */
  branch?: string | null;
  /** What the confirmation prompt returns when --yes was not passed (default: accept). */
  confirmAnswer?: boolean;
  entry?: CliProjectEntry;
  gitResults?: Record<string, string | Error>;
  /** What the judgment of the databases says; those that are not in it are in use. */
  leftOver?: Record<string, Doubt | null>;
  /** Whether a human can answer prompts (stdin is a TTY; default: false). */
  interactive?: boolean;
  /** The target worktree's link token (default: null — no link) and the live worktrees' tokens. */
  link?: { liveTokens?: string[]; token: string | null };
  paths?: string[];
  /** Origin default-branch migration names (default: null — origin unresolvable). */
  originMigrations?: string[] | null;
  /** Whether the bundled pg tools are present (default: true). */
  pgTools?: boolean;
  /** What the `--fetch` git fetch does (default: succeed). */
  fetchError?: Error;
  /** What readStdin yields (Claude Code hook payloads). */
  stdin?: string;
}

export function fakeDeps(options: FakeOptions = {}): { deps: CommandDeps; pg: FakePg; calls: Call[] } {
  const calls: Call[] = [];
  const pg = new FakePg();
  const cliEntry = options.entry ?? entry();

  const context: CliContext = {
    connectionString: "postgres://u@h/app_dev",
    connectionStringForDb: (db) => `postgres://u@h/${db}`,
    entry: cliEntry,
    mainWorktreeRoot: cliEntry.repoDir,
    ctx: { connector: pg, tools: pg, naming: cliEntry.naming, migrations: options.adapter ?? new NoneAdapter(), onEvent: () => {} },
  };

  const deps: CommandDeps = {
    buildCliContext: (startDir, url) => {
      calls.push(["context", startDir, url]);

      return Promise.resolve(context);
    },
    confirm: (prompt, yes) => {
      calls.push(["confirm", prompt, yes]);

      return Promise.resolve(yes || (options.confirmAnswer ?? true));
    },
    fetchOrigin: (repoDir) => {
      calls.push(["fetchOrigin", repoDir]);

      return options.fetchError ? Promise.reject(options.fetchError) : Promise.resolve({ refUpdates: [] });
    },
    getBranchForPath: () => Promise.resolve(options.branch === undefined ? "feature/foo" : options.branch),
    git: (args) => {
      const key = args.join(" ");

      calls.push(["git", key]);
      const result = Object.entries(options.gitResults ?? {}).find(([prefix]) => key.includes(prefix))?.[1];

      if (result instanceof Error) {
        return Promise.reject(result);
      }

      return Promise.resolve(result ?? "");
    },
    getRebasingBranch: () => Promise.resolve(null),
    isInteractive: () => options.interactive ?? false,
    leftOver: (_repoDir, _naming, dbs) =>
      Promise.resolve(new Map(Object.entries(options.leftOver ?? {}).filter(([name]) => dbs.some((db) => db.name === name)))),
    linkState: (worktreePath) =>
      Promise.resolve({
        // Live worktrees report no branch here, so every link is followed.
        context: { liveWorktrees: new Map((options.link?.liveTokens ?? []).map((token) => [token, null])) },
        identity: {
          branch: options.branch === undefined ? "feature/foo" : options.branch,
          path: worktreePath,
          token: options.link?.token ?? null,
        },
      }),
    pathExists: (path) => (options.paths ?? []).includes(path),
    pgToolsAvailable: () => options.pgTools ?? true,
    readStdin: () => Promise.resolve(options.stdin ?? ""),
    resolveOriginMigrations: (_adapter, mainWorktreePath) => {
      calls.push(["resolveOriginMigrations", mainWorktreePath]);

      return Promise.resolve(
        options.originMigrations == null
          ? { defaultBranch: null, lastFetchedAt: null, migrations: null }
          : { defaultBranch: "origin/main", lastFetchedAt: null, migrations: options.originMigrations }
      );
    },
  };

  return { deps, pg, calls };
}

/** Seed base + snapshot so ensure can TEMPLATE-clone without a dump/restore. */
export function seedServer(pg: FakePg): void {
  pg.dbs.add("app_dev");
  pg.addSnapshot("app_snap");
}

/** A worktree DB with cloned-by-us provenance. */
export function seedWorktreeDb(pg: FakePg, name = "app_wt_feature_foo"): void {
  pg.dbs.add(name);
  pg.comments.set(name, { clonedFrom: "app_snap", clonedAt: "2026-01-01T00:00:00.000Z" });
}

export function collectPrint(): { print: Print; lines: string[] } {
  const lines: string[] = [];

  return { print: (line) => lines.push(line), lines };
}

/** A CliIo capturing stdout lines and raw stderr writes; TTY/color forced per test. */
export function fakeIo(opts: { colorEnabled?: boolean; columns?: number; isTTY?: boolean } = {}): {
  io: CliIo;
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];

  return {
    err,
    io: {
      colorEnabled: opts.colorEnabled ?? false,
      columns: () => opts.columns,
      isTTY: opts.isTTY ?? false,
      writeErr: (text) => err.push(text),
      writeOut: (line) => out.push(line),
    },
    out,
  };
}
