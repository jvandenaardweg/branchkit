/**
 * Worktree-targeted CLI command implementations over the same core operations
 * the app runs. Shared deps/resolution live in ./commands-base; server-wide
 * lifecycle commands (refresh, backups, orphans) in ./commands-server; agent
 * hook wrappers in ./commands-hooks.
 */
import { resolve } from "node:path";

import { branchById, branchNow } from "@branchkit/core/branch-id";
import { computeDataDiff, type DataDiff } from "@branchkit/core/data-diff";
import { RefusalError } from "@branchkit/core/errors";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { aheadIsFullyMergedUpstream, dataDiffSummaryLine, dataDiffTableName, fetchAgeLabel } from "@branchkit/core/promote-presentation";
import { readSnapshotDataFreshness } from "@branchkit/core/snapshot-freshness";
import { dbNameOfBranch, type DbWithMeta, type WorktreeLink } from "@branchkit/core/worktree-link";
import { mainCheckoutDrift, readMigrationStatus } from "@branchkit/core/worktree-migrations";
import {
  dropWorktreeDb,
  listWorktreeDbsWithMeta,
  markWorktreeRemoved,
  promoteWorktreeDb,
  readDbMeta,
  readDbMetas,
  refreshSnapshot,
} from "@branchkit/core/worktree-ops";
import { type ProvisionOutcome, provisionWorktreeDb } from "@branchkit/core/worktree-provision";
import { listBranchDbs, type WorktreeLinkState } from "@branchkit/node/checkout";
import { fetchOutcomeLabel } from "@branchkit/node/git";
import { promoteRequest } from "@branchkit/node/origin-migrations";
import { resolveWorktreeBranch } from "@branchkit/node/worktree-db-name";

import {
  assertPgToolsAvailable,
  type CommandArgs,
  type CommandDeps,
  confirmOrAbort,
  contextFor,
  DEFAULT_DEPS,
  note,
  type Print,
  resolveWorktreeLayout,
  type WorktreeCommandArgs,
  type WorktreeRecord,
  worktreeRecords,
  worktreeTarget,
} from "./commands-base";
import { safeRealpath } from "./config";
import type { CliContext } from "./context";
import { errorMessage } from "./output";

export interface EnsureArgs extends CommandArgs {
  /** Known branch (claude-create just created it); skips the git lookup. */
  branch?: string;
  /** Refresh the snapshot from base before a clone, so it carries base's latest data. */
  fresh?: boolean;
  worktree: string;
}

/** Idempotent provisioning of the worktree's database (+ env, + optional shadow). */
export async function runEnsure(args: EnsureArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<ProvisionOutcome> {
  return provision(args, deps, print);
}

/**
 * Destructive re-provision: drop + re-clone from the snapshot (the app's explicit
 * Create / Re-clone action). Pin + reserved-name guards live in core.
 */
export async function runCreate(
  args: WorktreeCommandArgs & { fresh?: boolean; yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { cli, dbName, link, worktree } = await worktreeTarget(args, deps);
  const prompt = `This DROPS "${dbName}" and re-clones it from ${cli.entry.naming.snapshotDbName}, destroying its data.`;

  if (!(await confirmOrAbort(deps, prompt, args.yes))) {
    return;
  }

  await provision({ ...args, worktree }, deps, print, { destructive: true, target: { cli, dbName, link, worktree } });
}

/**
 * Shared ensure/create body: provision through core's single orchestrator, then
 * report. Exported for the hook wrappers (codex-setup provisions with a
 * pre-resolved context).
 */
export async function provision(
  args: EnsureArgs,
  deps: CommandDeps,
  print: Print,
  {
    destructive = false,
    target,
  }: { destructive?: boolean; target?: { cli: CliContext; dbName: string; link: WorktreeLink | null; worktree: string } } = {}
): Promise<ProvisionOutcome> {
  const { cli, dbName, link, worktree } = target ?? (await worktreeTarget(args, deps));

  // Only a clone reads the snapshot: an existing database is kept as it is.
  if (destructive || !(await readDbMetas(cli.ctx.connector, [dbName])).has(dbName)) {
    if (args.fresh) {
      assertPgToolsAvailable(deps, "--fresh");
      await refreshSnapshot(cli.ctx);
    } else {
      await noteStaleSnapshot(cli, dbName);
    }
  }

  const outcome = await provisionWorktreeDb(cli.ctx, dbName, {
    connectionStringForDb: cli.connectionStringForDb,
    destructive,
    injection: cli.entry.injection,
    link: link ?? undefined,
    shadowDb: cli.entry.provisioning.shadowDb,
    worktreePath: worktree,
  });

  if (args.json) {
    print(JSON.stringify(outcome));
  } else {
    print(`database: ${outcome.dbName}`);

    if (outcome.wroteFile) {
      print(`env: ${outcome.wroteFile}`);
    }

    if (outcome.ranCommand) {
      print(`command: ${outcome.ranCommand}`);
    }
  }

  return outcome;
}

/**
 * Advisory: say when base has rows written since the snapshot, which the clone about to
 * be made will lack. Best-effort — it must never fail provisioning (agent hooks run it).
 */
async function noteStaleSnapshot(cli: CliContext, dbName: string): Promise<void> {
  try {
    const freshness = await readSnapshotDataFreshness(cli.ctx.connector, cli.entry.naming);

    if (freshness?.state === "stale") {
      note(
        `warning: base has ~${freshness.changedRows} rows written since the snapshot — ${dbName} will not have them (re-run with --fresh, or refresh the snapshot)`
      );
    }
  } catch {
    // No statistics, no snapshot comment: nothing worth saying.
  }
}

/** Drop a worktree's database (and its provenance-confirmed shadow). Pin-guarded in core. */
export async function runDrop(
  args: WorktreeCommandArgs & { yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { cli, dbName } = await worktreeTarget(args, deps);
  const prompt = `This DROPS database "${dbName}" (and its shadow, if one was provisioned).`;

  if (!(await confirmOrAbort(deps, prompt, args.yes))) {
    return;
  }

  await dropWorktreeDb(cli.ctx, dbName);
  print(args.json ? JSON.stringify({ dropped: dbName }) : `dropped ${dbName} (if it existed)`);
}

/** Hard time budget for the advisory data diff inside promote's confirmation. */
const PROMOTE_DIFF_BUDGET_MS = 10_000;

/**
 * The advisory data-vs-base line appended to promote's confirmation — what a
 * promote would change/discard. Best-effort: on any failure or after the time
 * budget the confirmation simply omits it (the diff never gates a promote).
 * Computed only when a human will actually read the prompt: off a TTY,
 * confirmDestructive refuses instantly, so a guaranteed refusal must not first
 * pay a two-database scan.
 */
async function promoteDataDiffLine(deps: CommandDeps, cli: CliContext, dbName: string): Promise<string> {
  if (!deps.isInteractive()) {
    return "";
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROMOTE_DIFF_BUDGET_MS);

  // The abort signal is only observed between queries, so one long statement must
  // cancel itself server-side — pin statement_timeout on every session the diff opens.
  const budgeted: PgConnector = {
    withClient: (database, fn) =>
      cli.ctx.connector.withClient(database, async (client) => {
        await client.query(`SET statement_timeout = ${PROMOTE_DIFF_BUDGET_MS}`);

        return fn(client);
      }),
  };

  try {
    const result = await computeDataDiff(budgeted, cli.entry.naming.baseDbName, dbName, { signal: controller.signal });

    return `\n  ${dataDiffSummaryLine(result.summary).text}`;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The checkout that has `branch` checked out. Promote's guard compares the source DB
 * against that branch's on-disk migrations, so a `[branch]` override must not be
 * judged against whatever worktree the command happens to run in — unless the target
 * worktree is detached, the override's documented use.
 */
async function checkoutOfBranch(deps: CommandDeps, startDir: string, branch: string): Promise<string> {
  const { records } = await resolveWorktreeLayout(deps, startDir);
  const record = records.find((r) => r.branch === branch);

  if (record) {
    return record.path;
  }

  // The override's documented use: naming the branch of a DETACHED worktree. Its own
  // files are then the right ones to judge.
  if (records.find((r) => safeRealpath(r.path) === safeRealpath(startDir))?.branch === null) {
    return startDir;
  }

  throw new RefusalError(
    `refusing to promote "${branch}": no worktree has it checked out, so its migrations cannot be checked — check it out first`,
    { code: "WRONG_CHECKOUT" }
  );
}

/**
 * Promote this branch's database into base (+ snapshot). Dump/restore based, so
 * it needs the bundled pg tools; migration safety is guarded in core against the
 * PRIMARY worktree's on-disk migrations plus origin's default branch (as last
 * fetched) — the same origin state the app resolves, so the guards cannot diverge.
 */
export async function runPromote(
  args: WorktreeCommandArgs & { fetch?: boolean; yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  assertPgToolsAvailable(deps, "promote");
  const target = await worktreeTarget(args, deps);
  const { cli, dbName } = target;
  const worktree = args.branch ? await checkoutOfBranch(deps, target.worktree, args.branch) : target.worktree;

  // Before the confirm prompt, so both the prompt and the guard see fresh origin
  // state. A fetch failure propagates — hard exit 1, never a promote on stale refs.
  if (args.fetch) {
    note("fetching origin…");
    note(fetchOutcomeLabel(await deps.fetchOrigin(cli.mainWorktreeRoot)));
  }

  const { baseDbName, snapshotDbName } = cli.entry.naming;
  // Only when someone is actually reading the prompt — `--yes` callers shouldn't
  // pay for a scan of both databases.
  const dataLine = args.yes ? "" : await promoteDataDiffLine(deps, cli, dbName);
  const prompt = `This OVERWRITES ${baseDbName} and ${snapshotDbName} with "${dbName}" (a backup of base is taken first).${dataLine}`;

  if (!(await confirmOrAbort(deps, prompt, args.yes))) {
    return;
  }

  const what = { source: dbName, worktreePath: worktree };

  await promoteWorktreeDb(cli.ctx, await promoteRequest(cli.ctx.migrations, cli.mainWorktreeRoot, what, deps.resolveOriginMigrations));
  print(args.json ? JSON.stringify({ promoted: dbName }) : `promoted ${dbName} into ${baseDbName}`);
}

/** Human rendering of `status --data`: the shared summary line + per-table counts. */
function printDataDiff(print: Print, diff: DataDiff): void {
  print(`data:      ${dataDiffSummaryLine(diff).text.replace(/^Data: /, "")}`);

  for (const table of diff.tables) {
    if (table.status === "identical") {
      continue;
    }

    const name = dataDiffTableName(table.ref);

    const detail =
      table.status === "new"
        ? `new table, ${table.rowCount.worktree ?? 0} row${(table.rowCount.worktree ?? 0) === 1 ? "" : "s"}`
        : table.status === "dropped"
          ? `only in base, ${table.rowCount.base ?? 0} row${(table.rowCount.base ?? 0) === 1 ? "" : "s"} (lost on promote)`
          : table.counts
            ? `+${table.counts.added} ~${table.counts.changed} -${table.counts.removed}`
            : `counts only: ${table.rowCount.base ?? "?"} -> ${table.rowCount.worktree ?? "?"} rows`;

    print(`  ${name}: ${detail}`);
  }
}

/**
 * One worktree's database + migration story: existence, provenance, and the same
 * promote-safety verdict the app renders (assessMigrationStatus against the
 * primary worktree — never re-derived). `--data` additionally compares every
 * table's content against the current base (scans both databases).
 */
export async function runStatus(
  args: WorktreeCommandArgs & { data?: boolean; fetch?: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { branch, cli, dbName, worktree } = await worktreeTarget(args, deps);

  // Before any origin resolution; the note stays on stderr so `--json` stdout is
  // data-only. A fetch failure propagates — hard exit 1, not a stale-but-green status.
  if (args.fetch) {
    note("fetching origin…");
    note(fetchOutcomeLabel(await deps.fetchOrigin(cli.mainWorktreeRoot)));
  }

  // One catalog probe answers both "exists" and the meta.
  const metas = await readDbMetas(cli.ctx.connector, [dbName]);
  const dbExists = metas.has(dbName);
  const meta = metas.get(dbName) ?? {};
  const guarded = cli.ctx.migrations.guardsPromote;

  const [mainOnDisk, origin] = await Promise.all([
    cli.ctx.migrations.listOnDiskMigrations(cli.mainWorktreeRoot),
    deps.resolveOriginMigrations(cli.ctx.migrations, cli.mainWorktreeRoot),
  ]);

  const assessment = await readMigrationStatus(cli.ctx, dbExists ? dbName : null, worktree, {
    mainBranch: origin.mainBranch,
    mainOnDisk,
    mainWorktreePath: cli.mainWorktreeRoot,
    originMigrations: origin.migrations,
  });

  // The data comparison must never take the rest of the status down with it: a
  // single unreadable/huge table (permissions, statement timeout, dropped
  // connection) degrades to an error note while everything else still prints.
  let dataDiff: DataDiff | null = null;
  let dataDiffError: string | null = null;

  if (args.data && dbExists) {
    try {
      dataDiff = (await computeDataDiff(cli.ctx.connector, cli.entry.naming.baseDbName, dbName)).summary;
    } catch (error) {
      dataDiffError = errorMessage(error);
    }
  }

  if (args.json) {
    print(
      JSON.stringify({
        branch,
        dbName,
        exists: dbExists,
        guarded,
        meta,
        migrations: assessment,
        origin: {
          defaultBranch: origin.defaultBranch,
          lastFetchedAt: origin.lastFetchedAt,
          mainCheckoutDrift: origin.migrations === null ? null : mainCheckoutDrift(mainOnDisk, origin.migrations),
        },
        ...(dataDiff ? { dataDiff } : {}),
        ...(dataDiffError ? { dataDiffError } : {}),
      })
    );

    return;
  }

  print(`branch:    ${branch}`);
  print(`database:  ${dbName}${dbExists ? "" : "  (does not exist — run `branchkit-desktop ensure`)"}`);

  if (meta.clonedAt) {
    print(`cloned:    ${meta.clonedAt} (from ${meta.clonedFrom})`);
  }

  if (meta.protectedAt) {
    print("protected: yes (pinned — destructive commands refuse it)");
  }

  if (meta.lastPromotedAt) {
    print(`promoted:  ${meta.lastPromotedAt}`);
  }

  if (guarded) {
    print(`migrations: ${assessment.state}${assessment.promotable ? " — safe to promote" : ""}`);

    const aheadLabel = aheadIsFullyMergedUpstream({ ...assessment, guarded })
      ? "ahead (already on origin — pull main)"
      : "ahead (applied here, missing on main)";

    for (const [label, names] of [
      [aheadLabel, assessment.ahead],
      ["behind (on main, missing here)", assessment.behind],
      ["behind origin (on origin, not pulled to main)", assessment.behindOrigin],
      ["pending (on disk, not applied)", assessment.pending],
    ] as const) {
      if (names.length > 0) {
        print(`  ${label}:`);

        for (const name of names) {
          print(`    ${name}`);
        }
      }
    }

    const drift = origin.migrations === null ? null : mainCheckoutDrift(mainOnDisk, origin.migrations);

    if (drift && drift.originOnly.length > 0) {
      const age = fetchAgeLabel(origin.lastFetchedAt, Date.now());

      print(`main checkout: ${drift.originOnly.length} migration(s) behind ${origin.defaultBranch}${age ? ` (${age})` : ""} — pull main`);
    }
  } else {
    print("migrations: unverified (no migration adapter configured)");
  }

  if (dataDiff) {
    printDataDiff(print, dataDiff);
  } else if (dataDiffError) {
    print(`data:      comparison failed — ${dataDiffError}`);
  }
}

export interface RemovedArgs extends Omit<CommandArgs, "json"> {
  /** Optional: the claude-remove hook wrapper never asks for JSON. */
  json?: boolean;
  repo?: string;
  worktree: string;
}

/**
 * Handle a removed worktree per the project's policy: `autoDrop` drops the DB,
 * otherwise the DB is kept and marked `worktreeRemovedAt` for a confident drop
 * from the app. Guards mirror the app's drop surfaces: a database a SURVIVING
 * branch still claims (its own, or a slug collision), or that another clone of the repo may use,
 * is left untouched entirely, the drop is
 * provenance-gated to databases this tool cloned (the settings checkbox's exact
 * promise), and pinned databases are kept. Unresolvable situations are notes,
 * not errors — the app's orphan sweep is the backstop.
 */
async function handleRemoved(args: RemovedArgs, deps: CommandDeps): Promise<RemovedResult> {
  const worktree = resolve(args.worktree);
  const worktreeExists = deps.pathExists(worktree);
  const startDir = worktreeExists ? worktree : args.repo ? resolve(args.repo) : null;

  if (!startDir) {
    note(`worktree ${worktree} no longer exists and no --repo was given — leaving cleanup to the app's orphan sweep`);

    return { action: "skipped", reason: "worktree gone and no --repo given" };
  }

  const records = await worktreeRecords(deps, startDir);
  const cli = await contextFor(deps, startDir, records[0]?.path, args);
  // Canonical form, so a symlinked --worktree still matches git's own record of it.
  const canonical = safeRealpath(worktree);
  const isTarget = (r: WorktreeRecord): boolean => safeRealpath(r.path) === canonical;
  // A database linked to this worktree is its database whatever the branch is now called.
  const [dbs, state] = await Promise.all([listBranchDbs(cli.ctx.connector, cli.entry.naming, startDir), deps.linkState(startDir)]);
  const [linked, ...more] = linkedRemovedDbs(dbs, state, worktree, worktreeExists);

  if (more.length > 0) {
    note(`${worktree} has several databases, and none is of the branch it is on — leaving cleanup to the app's orphan sweep`);

    return { action: "skipped", reason: "several databases" };
  }

  const usedElsewhere = (name: string): boolean => {
    const repo = dbs.find((db) => db.name === name)?.meta.worktreeRepo;

    return repo !== undefined && repo !== state.identity.repo;
  };

  const keptForClone = (dbName: string): RemovedResult => {
    note(`${dbName} was made or also used in another clone of the repo — leaving it untouched`);

    return { action: "kept", dbName, reason: "another clone may use it" };
  };

  if (linked) {
    // It can have gone on to another branch since: the database is still that of the branch it was made for.
    const own = branchNow(dbs.find((db) => db.name === linked)?.meta ?? {}, state.context.localBranches);
    const root = worktreeExists ? safeRealpath(state.identity.path) : canonical;
    const holder = (await withRebased(records, deps)).find((r) => r.branch !== null && r.branch === own && safeRealpath(r.path) !== root);

    if (holder) {
      note(`${linked} is the database of the branch ${own}, which is checked out in ${holder.path} — leaving it untouched`);

      return { action: "kept", dbName: linked, reason: "claimed by a live worktree" };
    }

    return usedElsewhere(linked) ? keptForClone(linked) : dropOrMarkRemoved(cli, linked);
  }

  const branch = worktreeExists ? await resolveWorktreeBranch(worktree, deps.getBranchForPath) : (records.find(isTarget)?.branch ?? null);

  if (!branch) {
    note(`could not resolve the branch for ${worktree} — leaving cleanup to the app's orphan sweep`);

    return { action: "skipped", reason: "branch unresolved" };
  }

  const dbName = dbNameOfBranch(branch, dbs, cli.entry.naming);

  const claimedBySurvivor = records.some(
    (r) => !isTarget(r) && r.branch !== null && dbNameOfBranch(r.branch, dbs, cli.entry.naming) === dbName
  );

  if (claimedBySurvivor) {
    note(`${dbName} is still claimed by a live worktree branch (slug collision) — leaving it untouched`);

    return { action: "kept", dbName, reason: "claimed by a live worktree" };
  }

  const { meta = {} } = dbs.find((db) => db.name === dbName) ?? {};
  const isOwn = worktreeExists && meta.worktreeToken === state.identity.token;

  if (!isOwn && meta.worktreeToken !== undefined && state.context.liveWorktrees.has(meta.worktreeToken)) {
    note(`${dbName} is the database of another worktree — leaving it untouched`);

    return { action: "kept", dbName, reason: "claimed by a live worktree" };
  }

  const owner = branchById(meta, state.context.localBranches);

  if (owner !== undefined && owner !== branch) {
    note(`${dbName} is the database of the branch ${owner} — leaving it untouched`);

    return { action: "kept", dbName, reason: "belongs to another branch" };
  }

  if (usedElsewhere(dbName)) {
    return keptForClone(dbName);
  }

  return dropOrMarkRemoved(cli, dbName);
}

/** `records` with the branch of a worktree that is in the middle of a rebase, which git lists as detached. */
const withRebased = (records: WorktreeRecord[], deps: CommandDeps): Promise<WorktreeRecord[]> =>
  Promise.all(
    records.map(async (record) =>
      record.branch === null && deps.pathExists(record.path) ? { ...record, branch: await deps.getRebasingBranch(record.path) } : record
    )
  );

/**
 * The databases linked to the removed worktree. While its directory exists the
 * worktree's own token says: the database of its current branch, or else all it has. Once it is
 * gone, a recorded path is only trusted when exactly one database carries it and that
 * database's token belongs to no live worktree — paths go stale after `git worktree move`
 * and agent tools reuse them.
 */
function linkedRemovedDbs(dbs: DbWithMeta[], state: WorktreeLinkState, worktree: string, worktreeExists: boolean): string[] {
  if (worktreeExists) {
    const { branch, token } = state.identity;
    const mine = token === null ? [] : dbs.filter((db) => db.meta.worktreeToken === token);
    const current = mine.find((db) => branchNow(db.meta, state.context.localBranches) === branch);

    return (current ? [current] : mine).map(({ name }) => name);
  }

  const canonical = safeRealpath(worktree);

  const atPath = dbs.filter(
    ({ meta }) =>
      meta.worktreePath !== undefined &&
      (meta.worktreePath === worktree || safeRealpath(meta.worktreePath) === canonical) &&
      (meta.worktreeToken === undefined || !state.context.liveWorktrees.has(meta.worktreeToken))
  );

  return atPath.length === 1 ? [atPath[0].name] : [];
}

/** The removal policy for a removed worktree's database: drop it (autoDrop, unpinned, cloned by branchkit, no rows that are only there) or mark it. */
async function dropOrMarkRemoved(cli: CliContext, dbName: string): Promise<RemovedResult> {
  if (cli.entry.provisioning.autoDrop) {
    const meta = await readDbMeta(cli.ctx.connector, dbName);

    if (meta.protectedAt) {
      note(`${dbName} is protected — keeping it and marking the worktree as removed`);
      await markWorktreeRemoved(cli.ctx, dbName);

      return { action: "marked", dbName, reason: "protected" };
    }

    if (!meta.clonedAt) {
      note(`${dbName} was not cloned by branchkit — keeping it and marking the worktree as removed`);
      await markWorktreeRemoved(cli.ctx, dbName);

      return { action: "marked", dbName, reason: "not cloned by branchkit" };
    }

    if (meta.leftBehind !== undefined) {
      note(`${dbName} has rows that its last merge left only there — keeping it and marking the worktree as removed`);
      await markWorktreeRemoved(cli.ctx, dbName);

      return { action: "marked", dbName, reason: "has the only copy of rows" };
    }

    await dropWorktreeDb(cli.ctx, dbName, { keepLeftBehind: true });

    return { action: "dropped", dbName };
  }

  await markWorktreeRemoved(cli.ctx, dbName);

  return { action: "marked", dbName };
}

/** What `removed` did — the `--json` payload. */
export type RemovedResult =
  | { action: "dropped" | "marked"; dbName: string; reason?: string }
  | { action: "kept"; dbName: string; reason: string }
  | { action: "skipped"; reason: string };

export async function runRemoved(args: RemovedArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  const result = await handleRemoved(args, deps);

  if (args.json) {
    print(JSON.stringify(result));
  }
}

export interface ListArgs extends CommandArgs {
  repo?: string;
  worktree?: string;
}

export async function runList(args: ListArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  const startDir = resolve(args.repo ?? args.worktree ?? process.cwd());
  const cli = await deps.buildCliContext(startDir, args.url, args.onEvent);
  // One catalog query — names + provenance — instead of one connection per DB.
  const rows = await listWorktreeDbsWithMeta(cli.ctx.connector, cli.entry.naming);

  if (args.json) {
    print(JSON.stringify(rows));

    return;
  }

  for (const { name, meta } of rows) {
    const tags = [
      meta.shadowOf ? `shadow of ${meta.shadowOf}` : null,
      meta.protectedAt ? "protected" : null,
      meta.worktreeRemovedAt ? "worktree removed" : null,
    ].filter(Boolean);

    print(tags.length ? `${name}  (${tags.join(", ")})` : name);
  }
}
