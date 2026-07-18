/**
 * Assemble a {@link WorktreeOpsContext} for a CLI invocation: git-resolved repo
 * root, node-postgres connector, lazily-built bundled pg tool runner (probing the
 * server major on first dump/restore, mirroring action-service's lazy runner), and
 * the project entry from the app's cli-projects.json export (or derived defaults).
 * Progress events go to stderr — stdout is reserved for command output (Claude
 * Code's WorktreeCreate hook reads the worktree path from stdout).
 */
import type { OnEvent, PgConnector, PgToolRunner } from "@branchkit/core/pg-ports";
import type { WorktreeOpsContext } from "@branchkit/core/worktree-ops";
import { getMainWorktreeRoot } from "@branchkit/node/git";
import { buildMigrationAdapter } from "@branchkit/node/migration-factory";
import { connectionStringForDb, createPollingConnector, databaseSizeBytes, serverMajorVersion } from "@branchkit/node/pg-client";
import { createPgToolRunnerAt } from "@branchkit/node/pg-tool-runner";

import {
  type CliProjectEntry,
  cliProjectsPath,
  fallbackEntry,
  readCliProjects,
  resolveConnectionString,
  resolveProjectEntry,
} from "./config";
import { pgRootDirForCli } from "./pg-root";

export interface CliContext {
  connectionString: string;
  connectionStringForDb(dbName: string): string;
  ctx: WorktreeOpsContext;
  entry: CliProjectEntry;
  mainWorktreeRoot: string;
}

export function stderrEvents(): OnEvent {
  return (e) => {
    process.stderr.write(`${e.type === "log" ? "" : `[${e.type}] `}${e.data}\n`);
  };
}

function createLazyToolRunner(connectionString: string, connector: PgConnector): PgToolRunner {
  let serverMajorPromise: Promise<number | null> | null = null;
  let runner: PgToolRunner | null = null;
  return {
    async dumpRestore(fromDb, toDb, onEvent) {
      if (!runner) {
        serverMajorPromise ??= serverMajorVersion(connector);
        runner = createPgToolRunnerAt(pgRootDirForCli(), connectionString, undefined, await serverMajorPromise, {
          sourceSizeBytes: (db) => databaseSizeBytes(connector, db),
        });
      }
      return runner.dumpRestore(fromDb, toDb, onEvent);
    },
  };
}

/**
 * `startDir` is any directory inside the managed repo (a worktree, or the repo
 * itself via --repo); the primary checkout is resolved from it via git — unless
 * the caller already parsed a `git worktree list --porcelain` for this run and
 * hands the root in via `precomputed`, saving the duplicate spawn.
 */
export async function buildCliContext(
  startDir: string,
  urlFlag?: string,
  onEvent: OnEvent = stderrEvents(),
  precomputed?: { mainWorktreeRoot?: string }
): Promise<CliContext> {
  const mainWorktreeRoot = precomputed?.mainWorktreeRoot ?? (await getMainWorktreeRoot(startDir));
  const connectionString = resolveConnectionString(mainWorktreeRoot, urlFlag);
  const exportPath = cliProjectsPath();
  const exported = resolveProjectEntry(readCliProjects(exportPath), mainWorktreeRoot);
  if (exportPath !== null && !exported) {
    // The export exists but doesn't know this repo — probably never added in the
    // app, and silent divergence is the failure the export exists to prevent (a
    // custom devDbPrefix or autoDrop/shadowDb opt-in would be ignored here). No
    // file at all means an app-free install, where derived defaults are the only
    // truth and the note would be permanent noise.
    process.stderr.write(
      `note: ${mainWorktreeRoot} is not in the app's exported settings (${exportPath}) — using defaults derived from the connection string\n`
    );
  }
  const entry = exported ?? (await fallbackEntry(mainWorktreeRoot, connectionString));
  // Maintenance-pooled: a cold ensure's ~9 postgres-DB micro-steps (existence
  // probes, pin reads, drop/clone/comment) reuse one connection instead of
  // paying a connect/auth cycle each. Worktree/base DBs still connect fresh per
  // call, and allowExitOnIdle keeps a parked connection from holding the CLI
  // process open (no query timeout — ops must stay unbounded).
  const connector = createPollingConnector(connectionString, { allowExitOnIdle: true, idleTimeoutMillis: 10_000 });
  return {
    connectionString,
    connectionStringForDb: (dbName) => connectionStringForDb(connectionString, dbName),
    entry,
    mainWorktreeRoot,
    ctx: {
      connector,
      tools: createLazyToolRunner(connectionString, connector),
      naming: entry.naming,
      migrations: buildMigrationAdapter(entry.migration),
      onEvent,
    },
  };
}
