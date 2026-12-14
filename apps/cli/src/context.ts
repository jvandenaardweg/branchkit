/**
 * Everything one invocation needs, resolved with ZERO configuration: the repo from
 * git, the connection from `--url` → `$DATABASE_URL` → the primary checkout's `.env`,
 * database names derived from the base database in that URL, and the migration
 * adapter auto-detected from the repo. Nothing is read from the desktop app.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { memoizeListDirEntries, readDirEntries } from "@branchkit/core/adapters/adapter";
import { findDrizzleMigrationsPath } from "@branchkit/core/adapters/drizzle";
import { findPrismaMigrationsPath } from "@branchkit/core/adapters/prisma";
import { RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import type { MigrationSettings } from "@branchkit/core/project-schema";
import { dbNameFromConnectionString, defaultNamingForBase, type NamingConfig } from "@branchkit/core/worktree-naming";
import { readDbMeta, type WorktreeOpsContext } from "@branchkit/core/worktree-ops";
import { getMainWorktreeRoot } from "@branchkit/node/git";
import { connectionStringForDb } from "@branchkit/node/pg-client";
import { createWorktreeOpsContext } from "@branchkit/node/worktree-ops-factory";
import { parse } from "pg-connection-string";

import { pgToolsRoot } from "./pg-tools";

export interface CliContext {
  connectionStringForDb(dbName: string): string;
  ctx: WorktreeOpsContext;
  /** Close the pooled maintenance connection. */
  dispose(): Promise<void>;
  /** True in the repo's primary checkout — the one that works on the base database. */
  isPrimaryCheckout: boolean;
  mainWorktreeRoot: string;
  naming: NamingConfig;
  worktreePath: string;
}

/** First `KEY=value` line of an .env-style file (quotes tolerated), or null. */
function readEnvLine(filePath: string, key: string): string | null {
  if (!existsSync(filePath)) {
    return null;
  }
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    const match = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)\\s*$`));
    if (match) {
      return match[1].replace(/^["']|["']$/g, "");
    }
  }
  return null;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/**
 * True when a connection string reaches only this machine (TCP loopback or a unix
 * socket). Parsed with the driver's own parser, so the host checked is the host
 * dialled: a `?host=` parameter overrides the URL's hostname, a missing host falls
 * back to $PGHOST, and a `hostaddr` or a multi-host list must be local too.
 */
export function isLocalConnectionString(connectionString: string, env: Record<string, string | undefined> = process.env): boolean {
  let config: Record<string, unknown>;
  try {
    config = parse(connectionString) as unknown as Record<string, unknown>;
  } catch {
    return false;
  }
  const hosts = [config.host || env.PGHOST || "localhost", ...(config.hostaddr ? [config.hostaddr] : [])];
  return hosts.every((host) => typeof host === "string" && (host.startsWith("/") || LOCAL_HOSTS.has(host.toLowerCase())));
}

/** A linked worktree has its own git dir; the primary checkout's IS the shared one. */
async function isPrimaryCheckout(worktreePath: string): Promise<boolean> {
  const { stdout } = await promisify(execFile)("git", [
    "-C",
    worktreePath,
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
    "--git-common-dir",
  ]);
  const [gitDir, commonDir] = stdout.trim().split("\n");
  return gitDir === commonDir;
}

async function detectMigration(repoDir: string): Promise<MigrationSettings> {
  const memo = memoizeListDirEntries(readDirEntries);
  const [prisma, drizzle] = await Promise.all([findPrismaMigrationsPath(repoDir, memo), findDrizzleMigrationsPath(repoDir, memo)]);
  if (prisma) {
    return { migrationsPath: prisma, type: "prisma" };
  }
  return drizzle ? { migrationsPath: drizzle, type: "drizzle" } : { type: "none" };
}

export async function buildContext(
  opts: { allowRemote?: boolean; url?: string; worktree?: string },
  onEvent: OnEvent
): Promise<CliContext> {
  const worktreePath = resolve(opts.worktree ?? process.cwd());
  const mainWorktreeRoot = await getMainWorktreeRoot(worktreePath);
  const connectionString = opts.url || process.env.DATABASE_URL || readEnvLine(join(mainWorktreeRoot, ".env"), "DATABASE_URL");
  if (!connectionString) {
    throw new RefusalError(
      `no connection string found — pass --url, set DATABASE_URL, or add a DATABASE_URL line to ${join(mainWorktreeRoot, ".env")}`
    );
  }
  const baseDbName = dbNameFromConnectionString(connectionString);
  if (!baseDbName) {
    throw new RefusalError("connection string must be a postgres:// URL that includes a database name (used as the base database)");
  }
  // Zero-config means "whatever DATABASE_URL says" — and every verb here creates databases
  // and disconnects clients, which is only ever expected on a developer's own machine.
  if (!(opts.allowRemote || isLocalConnectionString(connectionString))) {
    throw new RefusalError(
      "the connection string points at a remote host — branchkit branches a local dev Postgres. Pass --allow-remote if this host really is your own dev server (e.g. a container's service name)"
    );
  }
  const naming = defaultNamingForBase(baseDbName);
  const { connector, ctx } = createWorktreeOpsContext({
    connectionString,
    migration: await detectMigration(mainWorktreeRoot),
    naming,
    onEvent,
    // allowExitOnIdle: a parked maintenance connection must not hold the process open.
    pool: { allowExitOnIdle: true, idleTimeoutMillis: 10_000 },
    // A getter: tools are only resolved (and PATH probed) by commands that dump/restore.
    tools: {
      get pgRootDir() {
        return pgToolsRoot();
      },
    },
  });
  // `new` writes a BRANCH database's URL into .env.local, and whatever loads that file
  // into the shell (direnv, an agent harness) hands it back here as $DATABASE_URL.
  // Taking it as base would grow a nested family (a snapshot of the branch, then
  // `<branch>_dev_<branch>`), so a database carrying clone provenance is never a base.
  const baseMeta = await readDbMeta(connector, baseDbName);
  if (baseMeta.clonedFrom || baseMeta.checkpointOf || baseMeta.shadowOf) {
    await connector.end();
    throw new RefusalError(
      `"${baseDbName}" is a Branchkit branch database, not your base — the connection string must point at the base dev database (pass --url, or fix DATABASE_URL)`
    );
  }
  return {
    connectionStringForDb: (dbName) => connectionStringForDb(connectionString, dbName),
    ctx,
    dispose: () => connector.end(),
    isPrimaryCheckout: await isPrimaryCheckout(worktreePath),
    mainWorktreeRoot,
    naming,
    worktreePath,
  };
}
