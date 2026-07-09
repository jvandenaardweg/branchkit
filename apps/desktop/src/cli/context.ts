/**
 * Assemble a {@link WorktreeOpsContext} for a CLI invocation: git-resolved repo
 * root, node-postgres connector, lazily-built bundled pg tool runner (probing the
 * server major on first dump/restore, mirroring action-service's lazy runner), and
 * the project entry from the app's cli-projects.json export (or derived defaults).
 * Progress events go to stderr — stdout is reserved for command output (Claude
 * Code's WorktreeCreate hook reads the worktree path from stdout).
 */
import type { OnEvent, PgConnector, PgToolRunner } from "@pg-worktrees/core/pg-ports";
import type { WorktreeOpsContext } from "@pg-worktrees/core/worktree-ops";

import { getMainWorktreeRoot } from "../main/git";
import { buildMigrationAdapter } from "../main/migration-factory";
import { connectionStringForDb, createConnector, databaseSizeBytes, serverMajorVersion } from "../main/pg-client";
import { createPgToolRunnerAt } from "../main/pg-tool-runner";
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
 * itself via --repo); the primary checkout is resolved from it via git.
 */
export async function buildCliContext(startDir: string, urlFlag?: string, onEvent: OnEvent = stderrEvents()): Promise<CliContext> {
  const mainWorktreeRoot = await getMainWorktreeRoot(startDir);
  const connectionString = resolveConnectionString(mainWorktreeRoot, urlFlag);
  const exported = resolveProjectEntry(readCliProjects(), mainWorktreeRoot);
  if (!exported) {
    // Silent divergence is the failure the config export exists to prevent — a
    // custom devDbPrefix or autoDrop/shadowDb opt-in would be ignored here.
    process.stderr.write(
      `note: no app-exported settings for ${mainWorktreeRoot} (checked ${cliProjectsPath()}) — using defaults derived from the connection string\n`
    );
  }
  const entry = exported ?? fallbackEntry(mainWorktreeRoot, connectionString);
  const connector = createConnector(connectionString);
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
