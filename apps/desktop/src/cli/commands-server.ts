/**
 * Server-wide lifecycle commands: snapshot refresh, base backups, and orphan
 * cleanup. They target the project (resolved from --repo or the cwd), not one
 * worktree. All database work goes through @branchkit/core — nothing here
 * derives a name or bypasses a guard the app wouldn't.
 */
import { resolve } from "node:path";

import { findOrphanDbNames, parseBackupTimestamp } from "@branchkit/core/worktree-naming";
import {
  backupBase,
  dropBackupDb,
  listManagedDbs,
  listWorktreeDbsWithMeta,
  readDbMetas,
  refreshSnapshot,
  restoreBackupDb,
  sweepOrphanDbs,
} from "@branchkit/core/worktree-ops";

import {
  assertPgToolsAvailable,
  type CommandArgs,
  type CommandDeps,
  confirmOrAbort,
  contextFor,
  DEFAULT_DEPS,
  type Print,
  worktreeRecords,
} from "./commands-base";
import type { CliContext } from "./context";

/** Args shared by every project-targeted command. */
export interface ServerCommandArgs extends CommandArgs {
  repo?: string;
}

async function projectContext(args: ServerCommandArgs, deps: CommandDeps): Promise<{ cli: CliContext; startDir: string }> {
  const startDir = resolve(args.repo ?? process.cwd());
  return { cli: await deps.buildCliContext(startDir, args.url, args.onEvent), startDir };
}

/** Rebuild the snapshot from base (pg_dump | pg_restore — needs the bundled tools). */
export async function runRefresh(args: ServerCommandArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  assertPgToolsAvailable(deps, "refresh");
  const { cli } = await projectContext(args, deps);
  await refreshSnapshot(cli.ctx);
  print(args.json ? JSON.stringify({ snapshot: cli.entry.naming.snapshotDbName }) : `snapshot ready: ${cli.entry.naming.snapshotDbName}`);
}

/** Back up base to a timestamped database (pg_dump | pg_restore — needs the bundled tools). */
export async function runBackup(args: ServerCommandArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  assertPgToolsAvailable(deps, "backup");
  const { cli } = await projectContext(args, deps);
  const name = await backupBase(cli.ctx);
  print(args.json ? JSON.stringify({ backup: name }) : name);
}

/** List backup databases with their timestamps, newest first. */
export async function runBackupList(args: ServerCommandArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  const { cli } = await projectContext(args, deps);
  const managed = await listManagedDbs(cli.ctx.connector, cli.entry.naming);
  // A parseable timestamp IS the backup-name predicate (isBackupDbName), so
  // parsing first and filtering on the result covers both in one pass.
  const backups = managed
    .map(({ name }) => ({ createdAt: parseBackupTimestamp(name, cli.entry.naming), name }))
    .filter((backup): backup is { createdAt: string; name: string } => backup.createdAt !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (args.json) {
    print(JSON.stringify(backups));
    return;
  }
  if (backups.length === 0) {
    print("no backup databases found.");
    return;
  }
  for (const backup of backups) {
    print(`${backup.name}  (${backup.createdAt})`);
  }
}

/** Drop one backup database. Core refuses anything that isn't backup-named. */
export async function runBackupDrop(
  args: ServerCommandArgs & { name: string; yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { cli } = await projectContext(args, deps);
  if (!(await confirmOrAbort(deps, `This permanently DROPS the backup database "${args.name}".`, args.yes))) {
    return;
  }
  await dropBackupDb(cli.ctx, args.name);
  print(args.json ? JSON.stringify({ dropped: args.name }) : `dropped backup ${args.name}`);
}

/** Restore a backup over base + snapshot (TEMPLATE clones — no pg tools needed). */
export async function runBackupRestore(
  args: ServerCommandArgs & { name: string; yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { cli } = await projectContext(args, deps);
  const { baseDbName, snapshotDbName } = cli.entry.naming;
  const prompt = `This OVERWRITES ${baseDbName} and ${snapshotDbName} with "${args.name}" (the current base is preserved as a new backup first).`;
  if (!(await confirmOrAbort(deps, prompt, args.yes))) {
    return;
  }
  await restoreBackupDb(cli.ctx, args.name, cli.mainWorktreeRoot);
  print(args.json ? JSON.stringify({ restored: args.name }) : `restored ${args.name} over ${baseDbName}`);
}

/** Worktree databases no live branch claims, with pin tags — never drops anything. */
async function computeOrphans(args: ServerCommandArgs, deps: CommandDeps): Promise<{ cli: CliContext; orphans: string[] }> {
  // The porcelain listing is needed for the live branches anyway — its first
  // record is the primary root, so the context doesn't run a second listing.
  const startDir = resolve(args.repo ?? process.cwd());
  const records = await worktreeRecords(deps, startDir);
  const cli = await contextFor(deps, startDir, records[0]?.path, args);
  const [dbs, { context }] = await Promise.all([listWorktreeDbsWithMeta(cli.ctx.connector, cli.entry.naming), deps.linkState(startDir)]);
  const branches = records.map((record) => record.branch).filter((branch): branch is string => branch !== null);
  const links = {
    liveTokens: new Set(context.liveWorktrees.keys()),
    localBranches: context.localBranches,
    metas: dbs.map((db) => [db.name, db.meta] as const),
  };
  return {
    cli,
    orphans: findOrphanDbNames(
      dbs.map((db) => db.name),
      branches,
      cli.entry.naming,
      links
    ),
  };
}

export async function runOrphans(args: ServerCommandArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  const { cli, orphans } = await computeOrphans(args, deps);
  // One batched pin read instead of one connection per orphan.
  const metas = await readDbMetas(cli.ctx.connector, orphans);
  const rows = orphans.map((name) => ({ name, protected: Boolean(metas.get(name)?.protectedAt) }));
  if (args.json) {
    print(JSON.stringify(rows));
    return;
  }
  if (rows.length === 0) {
    print("no orphaned databases found.");
    return;
  }
  for (const row of rows) {
    print(row.protected ? `${row.name}  (protected)` : row.name);
  }
}

/** Drop every orphaned worktree database (protected ones are skipped, not failed). */
export async function runSweep(
  args: ServerCommandArgs & { yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { cli, orphans } = await computeOrphans(args, deps);
  if (orphans.length === 0) {
    print(args.json ? JSON.stringify({ dropped: [], skipped: [] }) : "no orphaned databases found.");
    return;
  }
  if (!args.json) {
    for (const name of orphans) {
      print(name);
    }
  }
  if (!(await confirmOrAbort(deps, `This DROPS ${orphans.length} orphaned database(s) (protected ones are skipped).`, args.yes))) {
    return;
  }
  const result = await sweepOrphanDbs(cli.ctx, orphans);
  print(
    args.json ? JSON.stringify(result) : `swept ${result.dropped.length} orphaned database(s), skipped ${result.skipped.length} protected`
  );
}
