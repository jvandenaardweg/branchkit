/**
 * CLI command implementations over the same core operations the app runs. The
 * worktree-facing commands live here; server-wide lifecycle commands (refresh,
 * backups, orphans) live in ./commands-server.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { computeDataDiff, type DataDiff } from "@branchkit/core/data-diff";
import type { OnEvent, PgConnector } from "@branchkit/core/pg-ports";
import { dataDiffSummaryLine } from "@branchkit/core/promote-presentation";
import { assessMigrationStatus } from "@branchkit/core/worktree-migrations";
import { devDbNameForBranch } from "@branchkit/core/worktree-naming";
import {
  dropWorktreeDb,
  listWorktreeDbsWithMeta,
  markWorktreeRemoved,
  promoteWorktreeDb,
  readDbMeta,
  readDbMetas,
} from "@branchkit/core/worktree-ops";
import { type ProvisionOutcome, provisionWorktreeDb } from "@branchkit/core/worktree-provision";
import { getBranchForPath } from "@branchkit/node/git";
import { mergeClaude, mergeCodex, mergeCursor } from "@branchkit/node/integration-config";
import { PORTABLE_SHIM } from "@branchkit/node/integration-templates";
import { availablePgMajorsAt } from "@branchkit/node/pg-tool-runner";

import { safeRealpath } from "./config";
import { buildCliContext, type CliContext } from "./context";
import { confirmDestructive, RefusedError } from "./output";
import { pgRootDirForCli } from "./pg-root";

const execFileAsync = promisify(execFile);

export type Print = (line: string) => void;

/**
 * Only the true process boundaries are injectable (tests hand in a FakePg-backed
 * context and a scripted git) — the core DB operations run for real, so tests
 * prove behavior (pins respected, provenance honored) rather than argument mapping.
 */
export interface CommandDeps {
  buildCliContext(startDir: string, urlFlag?: string, onEvent?: OnEvent, precomputed?: { mainWorktreeRoot?: string }): Promise<CliContext>;
  /** Destructive-op gate: true = proceed, false = user declined (command aborts quietly). */
  confirm(prompt: string, yes: boolean): Promise<boolean>;
  getBranchForPath(worktreePath: string): Promise<string>;
  /** Raw `git <args>` returning stdout (worktree add / porcelain list). */
  git(args: string[]): Promise<string>;
  pathExists(path: string): boolean;
  /** Whether the app-bundled pg_dump/pg_restore are present for this install. */
  pgToolsAvailable(): boolean;
  /** Entire stdin as a string (the Claude Code / Codex hook payloads arrive there). */
  readStdin(): Promise<string>;
}

/** Concatenate a stream to a string (stdin for the hook commands; injectable in tests). */
export async function readStream(stream: AsyncIterable<string | Buffer>): Promise<string> {
  let data = "";
  for await (const chunk of stream) {
    data += chunk;
  }
  return data;
}

export const DEFAULT_DEPS: CommandDeps = {
  buildCliContext,
  confirm: confirmDestructive,
  getBranchForPath,
  git: async (args) => (await execFileAsync("git", args)).stdout,
  pathExists: existsSync,
  pgToolsAvailable: () => availablePgMajorsAt(pgRootDirForCli()).length > 0,
  readStdin: () => readStream(process.stdin),
};

/**
 * Fail a dump/restore-based command (refresh, backup, promote) up front — before
 * anything is dropped or cloned — when the bundled pg tools are absent. Template
 * clone commands (ensure/create/drop/sweep/backup restore) never need them.
 */
export function assertPgToolsAvailable(deps: CommandDeps, command: string): void {
  if (!deps.pgToolsAvailable()) {
    throw new RefusedError(
      `${command} needs the app's bundled Postgres tools, which weren't found\n` +
        `  try: install the branchkit app and re-run "Install command-line tool" in Settings\n` +
        "       (or set BRANCHKIT_PG_DIR to a directory containing pg_dump/pg_restore)"
    );
  }
}

function note(message: string): void {
  process.stderr.write(`${message}\n`);
}

function detachedHeadError(worktreePath: string): Error {
  return new Error(`worktree at ${worktreePath} is in detached HEAD state — cannot derive a database name. Pass a branch name explicitly.`);
}

async function branchOrThrow(deps: CommandDeps, worktreePath: string): Promise<string> {
  const branch = await deps.getBranchForPath(worktreePath);
  if (branch === "HEAD") {
    throw detachedHeadError(worktreePath);
  }
  return branch;
}

/**
 * One `git worktree list --porcelain` parse per run: the primary checkout is the
 * first record, and every worktree's branch rides along — so worktree commands
 * don't spawn a second git process (`rev-parse`) for data the listing already
 * carries. A git failure falls back to an empty layout: buildCliContext then
 * resolves the root itself and surfaces its usual error.
 */
async function resolveWorktreeLayout(
  deps: CommandDeps,
  startDir: string
): Promise<{ mainRoot: string | null; records: Array<{ branch: string | null; path: string }> }> {
  const records = await worktreeRecords(deps, startDir).catch(() => []);
  return { mainRoot: records[0]?.path ?? null, records };
}

/**
 * The target worktree's branch, from the porcelain layout when it lists the
 * path (a record without a branch IS a detached HEAD), falling back to git
 * when it doesn't — the target can be a SUBDIRECTORY of a worktree, which the
 * root-only porcelain listing never matches.
 */
async function resolveBranch(
  deps: CommandDeps,
  layout: { records: Array<{ branch: string | null; path: string }> },
  worktree: string
): Promise<string> {
  const record = layout.records.find((r) => safeRealpath(r.path) === safeRealpath(worktree));
  if (!record) {
    return branchOrThrow(deps, worktree);
  }
  if (record.branch === null) {
    throw detachedHeadError(worktree);
  }
  return record.branch;
}

/** Args shared by every worktree-targeted command. */
export interface WorktreeCommandArgs {
  /** Branch override (detached HEAD / slug collisions); defaults to the worktree's branch. */
  branch?: string;
  json: boolean;
  onEvent?: OnEvent;
  url?: string;
  /** Defaults to the current directory, so `cd <worktree> && branchkit <cmd>` works. */
  worktree?: string;
}

/** Resolve the target worktree, its cli context, and its database name. */
async function worktreeTarget(
  args: WorktreeCommandArgs,
  deps: CommandDeps
): Promise<{ branch: string; cli: CliContext; dbName: string; worktree: string }> {
  const worktree = resolve(args.worktree ?? process.cwd());
  const layout = await resolveWorktreeLayout(deps, worktree);
  const cli = await deps.buildCliContext(
    worktree,
    args.url,
    args.onEvent,
    layout.mainRoot ? { mainWorktreeRoot: layout.mainRoot } : undefined
  );
  const branch = args.branch ?? (await resolveBranch(deps, layout, worktree));
  return { branch, cli, dbName: devDbNameForBranch(branch, cli.entry.naming), worktree };
}

export interface EnsureArgs {
  /** Known branch (claude-create just created it); skips the git lookup. */
  branch?: string;
  json: boolean;
  onEvent?: OnEvent;
  url?: string;
  worktree: string;
}

/** Idempotent provisioning of the worktree's database (+ env, + optional shadow). */
export async function runEnsure(args: EnsureArgs, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<ProvisionOutcome> {
  return provision({ ...args, worktree: args.worktree }, deps, print, false);
}

/**
 * Destructive re-provision: drop + re-clone from the snapshot (the app's explicit
 * Create / Re-clone action). Pin + reserved-name guards live in core.
 */
export async function runCreate(
  args: WorktreeCommandArgs & { yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { cli, dbName, worktree } = await worktreeTarget(args, deps);
  if (
    !(await deps.confirm(`This DROPS "${dbName}" and re-clones it from ${cli.entry.naming.snapshotDbName}, destroying its data.`, args.yes))
  ) {
    print("aborted.");
    return;
  }
  await provision({ ...args, worktree }, deps, print, true, { cli, dbName });
}

/** Shared ensure/create body: provision through core's single orchestrator, then report. */
async function provision(
  args: EnsureArgs,
  deps: CommandDeps,
  print: Print,
  destructive: boolean,
  target?: { cli: CliContext; dbName: string }
): Promise<ProvisionOutcome> {
  const worktree = resolve(args.worktree);
  let { cli, dbName } = target ?? {};
  if (!(cli && dbName)) {
    const layout = await resolveWorktreeLayout(deps, worktree);
    cli ??= await deps.buildCliContext(
      worktree,
      args.url,
      args.onEvent,
      layout.mainRoot ? { mainWorktreeRoot: layout.mainRoot } : undefined
    );
    dbName ??= devDbNameForBranch(args.branch ?? (await resolveBranch(deps, layout, worktree)), cli.entry.naming);
  }
  const outcome = await provisionWorktreeDb(cli.ctx, dbName, {
    connectionStringForDb: cli.connectionStringForDb,
    destructive,
    injection: cli.entry.injection,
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

/** Drop a worktree's database (and its provenance-confirmed shadow). Pin-guarded in core. */
export async function runDrop(
  args: WorktreeCommandArgs & { yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { cli, dbName } = await worktreeTarget(args, deps);
  if (!(await deps.confirm(`This DROPS database "${dbName}" (and its shadow, if one was provisioned).`, args.yes))) {
    print("aborted.");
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
async function promoteDataDiffLine(cli: CliContext, dbName: string): Promise<string> {
  if (!process.stdin.isTTY) {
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
 * Promote this branch's database into base (+ snapshot). Dump/restore based, so
 * it needs the bundled pg tools; migration safety is guarded in core against the
 * PRIMARY worktree's on-disk migrations.
 */
export async function runPromote(
  args: WorktreeCommandArgs & { yes: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  assertPgToolsAvailable(deps, "promote");
  const { cli, dbName, worktree } = await worktreeTarget(args, deps);
  const { baseDbName, snapshotDbName } = cli.entry.naming;
  // Only when someone is actually reading the prompt — `--yes` callers shouldn't
  // pay for a scan of both databases.
  const dataLine = args.yes ? "" : await promoteDataDiffLine(cli, dbName);
  if (
    !(await deps.confirm(
      `This OVERWRITES ${baseDbName} and ${snapshotDbName} with "${dbName}" (a backup of base is taken first).${dataLine}`,
      args.yes
    ))
  ) {
    print("aborted.");
    return;
  }
  await promoteWorktreeDb(cli.ctx, { mainWorktreePath: cli.mainWorktreeRoot, source: dbName, worktreePath: worktree });
  print(args.json ? JSON.stringify({ promoted: dbName }) : `promoted ${dbName} into ${baseDbName}`);
}

/** Human rendering of `status --data`: the shared summary line + per-table counts. */
function printDataDiff(print: Print, diff: DataDiff): void {
  print(`data:      ${dataDiffSummaryLine(diff).text.replace(/^Data: /, "")}`);
  for (const table of diff.tables) {
    if (table.status === "identical") {
      continue;
    }
    const name = table.ref.schema === "public" ? table.ref.table : `${table.ref.schema}.${table.ref.table}`;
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
  args: WorktreeCommandArgs & { data?: boolean },
  deps: CommandDeps = DEFAULT_DEPS,
  print: Print = console.log
): Promise<void> {
  const { branch, cli, dbName, worktree } = await worktreeTarget(args, deps);
  // One catalog probe answers both "exists" and the meta, then the applied
  // read joins the on-disk reads in a single parallel batch.
  const metas = await readDbMetas(cli.ctx.connector, [dbName]);
  const dbExists = metas.has(dbName);
  const meta = metas.get(dbName) ?? {};
  const guarded = cli.ctx.migrations.guardsPromote;
  const [applied, mainOnDisk, worktreeOnDisk] = await Promise.all([
    dbExists ? cli.ctx.migrations.listAppliedMigrations(cli.ctx.connector, dbName, [worktree, cli.mainWorktreeRoot]) : null,
    cli.ctx.migrations.listOnDiskMigrations(cli.mainWorktreeRoot),
    cli.ctx.migrations.listOnDiskMigrations(worktree),
  ]);
  const assessment = assessMigrationStatus({ applied, dbExists, mainOnDisk, worktreeOnDisk });
  // The data comparison must never take the rest of the status down with it: a
  // single unreadable/huge table (permissions, statement timeout, dropped
  // connection) degrades to an error note while everything else still prints.
  let dataDiff: DataDiff | null = null;
  let dataDiffError: string | null = null;
  if (args.data && dbExists) {
    try {
      dataDiff = (await computeDataDiff(cli.ctx.connector, cli.entry.naming.baseDbName, dbName)).summary;
    } catch (error) {
      dataDiffError = error instanceof Error ? error.message : String(error);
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
        ...(dataDiff ? { dataDiff } : {}),
        ...(dataDiffError ? { dataDiffError } : {}),
      })
    );
    return;
  }
  print(`branch:    ${branch}`);
  print(`database:  ${dbName}${dbExists ? "" : "  (does not exist — run `branchkit ensure`)"}`);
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
    for (const [label, names] of [
      ["ahead (applied here, missing on main)", assessment.ahead],
      ["behind (on main, missing here)", assessment.behind],
      ["pending (on disk, not applied)", assessment.pending],
    ] as const) {
      if (names.length > 0) {
        print(`  ${label}:`);
        for (const name of names) {
          print(`    ${name}`);
        }
      }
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

export interface RemovedArgs {
  onEvent?: OnEvent;
  repo?: string;
  url?: string;
  worktree: string;
}

/** Parsed `git worktree list --porcelain` entries (incl. prunable ones — a gone dir still has a record). */
export async function worktreeRecords(deps: CommandDeps, repo: string): Promise<Array<{ branch: string | null; path: string }>> {
  const stdout = await deps.git(["-C", repo, "worktree", "list", "--porcelain"]);
  const records: Array<{ branch: string | null; path: string }> = [];
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("worktree ")) {
      records.push({ branch: null, path: resolve(line.slice("worktree ".length)) });
    } else if (line.startsWith("branch ") && records.length > 0) {
      records[records.length - 1].branch = line.slice("branch ".length).replace("refs/heads/", "");
    }
  }
  return records;
}

/**
 * Handle a removed worktree per the project's policy: `autoDrop` drops the DB,
 * otherwise the DB is kept and marked `worktreeRemovedAt` for a confident drop
 * from the app. Guards mirror the app's drop surfaces: a database a SURVIVING
 * branch still claims (slug collision) is left untouched entirely, the drop is
 * provenance-gated to databases this tool cloned (the settings checkbox's exact
 * promise), and pinned databases are kept. Unresolvable situations are notes,
 * not errors — the app's orphan sweep is the backstop.
 */
export async function runRemoved(args: RemovedArgs, deps: CommandDeps = DEFAULT_DEPS): Promise<void> {
  const worktree = resolve(args.worktree);
  const worktreeExists = deps.pathExists(worktree);
  const startDir = worktreeExists ? worktree : args.repo ? resolve(args.repo) : null;
  if (!startDir) {
    note(`worktree ${worktree} no longer exists and no --repo was given — leaving cleanup to the app's orphan sweep`);
    return;
  }

  const records = await worktreeRecords(deps, startDir);
  const cli = await deps.buildCliContext(startDir, args.url, args.onEvent, records[0] ? { mainWorktreeRoot: records[0].path } : undefined);
  const branch = worktreeExists ? await branchOrThrow(deps, worktree) : (records.find((r) => r.path === worktree)?.branch ?? null);
  if (!branch) {
    note(`could not resolve the branch for ${worktree} — leaving cleanup to the app's orphan sweep`);
    return;
  }

  const dbName = devDbNameForBranch(branch, cli.entry.naming);
  const claimedBySurvivor = records.some(
    (r) => r.path !== worktree && r.branch !== null && devDbNameForBranch(r.branch, cli.entry.naming) === dbName
  );
  if (claimedBySurvivor) {
    note(`${dbName} is still claimed by a live worktree branch (slug collision) — leaving it untouched`);
    return;
  }

  if (cli.entry.provisioning.autoDrop) {
    const meta = await readDbMeta(cli.ctx.connector, dbName);
    if (meta.protectedAt) {
      note(`${dbName} is protected — keeping it and marking the worktree as removed`);
      await markWorktreeRemoved(cli.ctx, dbName);
      return;
    }
    if (!meta.clonedAt) {
      note(`${dbName} was not cloned by branchkit — keeping it and marking the worktree as removed`);
      await markWorktreeRemoved(cli.ctx, dbName);
      return;
    }
    await dropWorktreeDb(cli.ctx, dbName);
  } else {
    await markWorktreeRemoved(cli.ctx, dbName);
  }
}

export interface ListArgs {
  json: boolean;
  onEvent?: OnEvent;
  repo?: string;
  url?: string;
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

// ---------------------------------------------------------------------------
// Claude Code hook wrappers (JSON on stdin; see code.claude.com/docs/en/hooks)
// ---------------------------------------------------------------------------

interface WorktreeCreatePayload {
  worktree_request?: { base_path?: string; isolation_name?: string };
}

interface WorktreeRemovePayload {
  worktree_path?: string;
}

function parsePayload<T>(stdin: string): T {
  try {
    return JSON.parse(stdin) as T;
  } catch {
    throw new Error("expected a JSON payload on stdin (this command is meant to run as a Claude Code hook)");
  }
}

/**
 * Where claude-create puts worktrees: a sibling of the repo, one dir per
 * isolation name. The name arrives on hook stdin (untrusted), so the resolved
 * directory must land INSIDE the worktrees parent — `..`, `.`, or an absolute
 * name would otherwise escape it (git would reject the branch name later, but
 * traversal safety must not be an incidental property of a downstream command).
 */
export function worktreeDirFor(basePath: string, isolationName: string): string {
  const parent = join(dirname(resolve(basePath)), `${basename(resolve(basePath))}-worktrees`);
  const dir = resolve(parent, isolationName.replace(/\//g, "-"));
  if (dirname(dir) !== parent || dir === parent) {
    throw new Error(`invalid isolation name "${isolationName}" — resolves outside the worktrees directory`);
  }
  return dir;
}

/**
 * Claude Code `WorktreeCreate` hook body: this REPLACES git's default worktree
 * creation, so it must run `git worktree add` itself and echo the new path as the
 * ONLY stdout line. A DB provisioning failure is non-fatal by design — a broken
 * database must never strand a created worktree or block the agent from coding.
 * Only a git failure (nothing was created) may make the hook exit non-zero.
 */
export async function runClaudeCreate(stdin: string, deps: CommandDeps = DEFAULT_DEPS, print: Print = console.log): Promise<void> {
  const payload = parsePayload<WorktreeCreatePayload>(stdin);
  const basePath = payload.worktree_request?.base_path;
  const name = payload.worktree_request?.isolation_name;
  if (!basePath || !name) {
    throw new Error("WorktreeCreate payload is missing worktree_request.base_path / isolation_name");
  }

  const dir = worktreeDirFor(basePath, name);
  const branchExists = await deps
    .git(["-C", basePath, "rev-parse", "--verify", "--quiet", `refs/heads/${name}`])
    .then(() => true)
    .catch(() => false);
  const addArgs = branchExists ? ["worktree", "add", "--", dir, name] : ["worktree", "add", "-b", name, "--", dir];
  const gitOutput = await deps.git(["-C", basePath, ...addArgs]);
  if (gitOutput.trim()) {
    note(gitOutput.trim());
  }

  try {
    // The branch is the isolation name we just created — no git lookup needed.
    await runEnsure({ branch: name, json: false, worktree: dir }, deps, note);
  } catch (error) {
    note(`warning: worktree created but database provisioning failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  print(dir);
}

/** Claude Code `WorktreeRemove` hook body. Never fails — exit codes are ignored anyway. */
export async function runClaudeRemove(stdin: string, deps: CommandDeps = DEFAULT_DEPS): Promise<void> {
  try {
    const payload = parsePayload<WorktreeRemovePayload>(stdin);
    if (!payload.worktree_path) {
      note("WorktreeRemove payload has no worktree_path — nothing to do");
      return;
    }
    await runRemoved({ worktree: payload.worktree_path }, deps);
  } catch (error) {
    note(`warning: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---------------------------------------------------------------------------
// Codex hook wrapper (JSON on stdin; see developers.openai.com/codex/hooks)
// ---------------------------------------------------------------------------

interface CodexSessionStartPayload {
  cwd?: unknown;
}

/** Tolerant parse — a malformed payload degrades to the cwd fallback instead of breaking the session. */
function parseCodexPayload(stdin: string): CodexSessionStartPayload {
  try {
    const parsed: unknown = JSON.parse(stdin);
    return typeof parsed === "object" && parsed !== null ? (parsed as CodexSessionStartPayload) : {};
  } catch {
    return {};
  }
}

/**
 * Codex `SessionStart` hook body. Codex fires it for EVERY session — the primary
 * checkout, its own detached-HEAD managed worktrees, repos branchkit doesn't
 * manage — its stdout becomes model context, and a non-zero exit surfaces inside
 * the session. So: stdout stays empty and NOTHING here may fail the session —
 * every non-provisionable target and even a genuine provisioning failure is a
 * stderr note + exit 0 (matching claude-create's "a broken database must never
 * block the agent" stance). Codex runs hooks with the session cwd as working
 * directory, so `process.cwd()` is the correct payload fallback — but that cwd
 * can be any SUBDIRECTORY of a checkout, so it is normalized to the worktree
 * root before the primary-checkout comparison and provisioning (the env file
 * must land at the root, and a subdir of the primary must still count as the
 * primary). The context (connection, adapters) is only built once the target is
 * known to be a provisionable non-primary worktree.
 */
export async function runCodexSetup(stdin: string, deps: CommandDeps = DEFAULT_DEPS): Promise<void> {
  const payload = parseCodexPayload(stdin);
  const cwd = resolve(typeof payload.cwd === "string" && payload.cwd !== "" ? payload.cwd : process.cwd());

  let worktree: string;
  try {
    worktree = resolve((await deps.git(["-C", cwd, "rev-parse", "--show-toplevel"])).trim());
  } catch {
    note(`${cwd} is not inside a git worktree — skipping database provisioning`);
    return;
  }

  // One porcelain listing answers both questions: the primary checkout (its
  // first block — never give the primary a worktree DB, it runs on base) and
  // this worktree's branch (worktree is a root, so its record is present).
  let records: Array<{ branch: string | null; path: string }>;
  try {
    records = await worktreeRecords(deps, worktree);
    if (records.length === 0) {
      throw new Error("empty worktree list");
    }
  } catch {
    note(`could not resolve the primary checkout for ${worktree} — skipping database provisioning`);
    return;
  }
  const mainRoot = records[0].path;
  if (safeRealpath(worktree) === safeRealpath(mainRoot)) {
    note("this is the primary checkout — leaving the base database alone");
    return;
  }
  // Attached worktrees carry their branch in the listing; only a detached (or
  // unlisted) one falls back to asking git directly.
  const branch =
    records.find((r) => safeRealpath(r.path) === safeRealpath(worktree))?.branch ??
    (await deps.getBranchForPath(worktree).catch(() => "HEAD"));
  if (branch === "HEAD") {
    note(
      `${worktree} is in detached HEAD state — no branch to derive a database name from; skipping (run "branchkit ensure --worktree" after checking out a branch to provision manually)`
    );
    return;
  }

  let cli: CliContext;
  try {
    cli = await deps.buildCliContext(worktree, undefined, undefined, { mainWorktreeRoot: mainRoot });
  } catch (error) {
    note(`not a branchkit-managed project (${error instanceof Error ? error.message : String(error)}) — skipping database provisioning`);
    return;
  }

  try {
    await provision({ worktree, json: false }, deps, note, false, { cli, dbName: devDbNameForBranch(branch, cli.entry.naming) });
  } catch (error) {
    note(`warning: database provisioning failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ---------------------------------------------------------------------------
// Hook config snippets
// ---------------------------------------------------------------------------

/**
 * The claude/codex/cursor snippets are the app's own merge output on an empty
 * file, so a followed snippet is byte-identical to what the Integrations UI
 * writes — and therefore always detects as "configured" (integration-config
 * matches exactly).
 */
export function hookSnippet(tool: string): string {
  switch (tool) {
    case "claude":
      return `Merge into .claude/settings.json:\n${mergeClaude(null).trimEnd()}`;
    case "codex":
      return `Merge into .codex/hooks.json (trust it once via /hooks in Codex):\n${mergeCodex(null).trimEnd()}`;
    case "cursor":
      return `Merge into .cursor/worktrees.json (runs inside the new worktree):\n${mergeCursor(null).trimEnd()}`;
    case "conductor":
      return [
        "Merge into .conductor/settings.toml:",
        "[scripts]",
        `setup = '${PORTABLE_SHIM} ensure --worktree "$CONDUCTOR_WORKSPACE_PATH"'`,
        `archive = '${PORTABLE_SHIM} removed --worktree "$CONDUCTOR_WORKSPACE_PATH"'`,
      ].join("\n");
    default:
      throw new Error(`unknown tool "${tool}" — expected claude, codex, cursor, or conductor`);
  }
}
