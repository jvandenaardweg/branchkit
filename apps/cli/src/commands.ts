/**
 * The standalone CLI's verbs. Each targets the database of ONE worktree (cwd, or
 * `--worktree`), named by @branchkit/core from that worktree's branch — this
 * module only orchestrates core operations and prints the result.
 *
 * stdout carries the result (one JSON object with --json); progress goes to stderr.
 */
import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { branchById, branchNow, branchOfPrimary } from "@branchkit/core/branch-id";
import { tableKey } from "@branchkit/core/data-diff";
import { injectConnection } from "@branchkit/core/env-injection";
import { messageOf, RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { readSnapshotDataFreshness, type SnapshotDataFreshness } from "@branchkit/core/snapshot-freshness";
import { listDifferingRows, readRow } from "@branchkit/core/table-rows";
import {
  assignWorktreeDbs,
  dbOfBranch,
  type LinkContext,
  linkContextOf,
  matchWorktreeDb,
  type WorktreeDbMatch,
} from "@branchkit/core/worktree-link";
import { assessMigrationStatus, missingFrom } from "@branchkit/core/worktree-migrations";
import { devDbNameForBranch, slugifyCheckpointName } from "@branchkit/core/worktree-naming";
import {
  assertBaseCanBeBackup,
  assertPromoteSafe,
  dropCheckpoint,
  dropCheckpointsOf,
  dropWorktreeDb,
  forkWorktreeDb,
  linkWorktreeDb,
  listCheckpoints,
  listStartCopies,
  listWorktreeDbsWithMeta,
  parseDbMeta,
  type PromoteRequest,
  promoteWorktreeDb,
  readDbMetas,
  refreshSnapshot,
  restoreCheckpoint,
  saveCheckpoint,
  type WorktreeOpsContext,
} from "@branchkit/core/worktree-ops";
import { provisionWorktreeDb } from "@branchkit/core/worktree-provision";
import { findMainBranch } from "@branchkit/node/git";
import { leftOverDbs } from "@branchkit/node/left-over";
import { resolveOriginMigrations } from "@branchkit/node/origin-migrations";
import { databaseSizeBytes, listDatabases, serverMajorVersion } from "@branchkit/node/pg-client";
import { pgConnectionParams } from "@branchkit/node/pg-connection-url";
import {
  forgetBranchDb,
  listLocalBranches,
  listWorktreesWithTokens,
  liveWorktreeAdminDirs,
  readWorktreeIdentity,
  recordBranchDb,
  recordedBranchDbs,
  releaseBranchDb,
  resolveWorktreeDb,
  worktreeLinkAt,
} from "@branchkit/node/worktree-link";

import { checkoutOf, judge, listBackends, listClientSockets, runTag, type Verdict } from "./connections";
import {
  type CliContext,
  connectionTargets,
  type EnvContext,
  isDerivedDb,
  isLocalTargets,
  locateRepo,
  placeOf,
  type RepoPlace,
  savedEnvContext,
  withContext,
} from "./context";
import { type BranchDiff, compareData, compareSchemas, compareWithBase, findTable } from "./diff";
import { diffCommand, escaped, lostDataLine, overviewLines, quoted, rowLines, tableItems, tableLines, tableName } from "./diff-lines";
import { onBaseLines, otherBranchLines, otherSettings } from "./env-owner";
import {
  envFor,
  envSpot,
  envSpotProblem,
  type Family,
  familyOf,
  findEnvRefs,
  findVariables,
  isProjectDb,
  readEnvValue,
  type RedirectResult,
  redirectEnvFiles,
} from "./env-refs";
import { HOOK_HINT, hasHook, installHook } from "./git-hook";
import { applyEvent, howFar, startActivity } from "./interactive-model";
import { whileLoading } from "./loading";
import { runCommand, runInPrimary } from "./run-command";
import { readSettings, settingsPath, shownSettingsPath, writeSettings } from "./settings";
import { painter, table } from "./text-width";
import { buildTree, formatAge, plural, renderTree, type StartCopyRow, tilde, type TreeDb, type WorktreeUse, worktreeUses } from "./tree";

export interface Io {
  /** Whether `out` is a terminal that wants colour. */
  color: boolean;
  /** The terminal's width; undefined when `out` is not a terminal. */
  columns?: number;
  /** Ask to pick one of `choices`, the cursor starting on `initial`; null when the user backed out. Only on a terminal. */
  choose?<T>(
    title: string,
    notes: string[],
    choices: Array<{ label: string; note?: string; value: T }>,
    initial?: number
  ): Promise<T | null>;
  /** Ask a yes/no question ("Continue?" unless given); refuses (throws) when there is no terminal to ask on. */
  confirm(prompt: string, question?: string): Promise<boolean>;
  err(line: string): void;
  /** Whether both ends are a terminal a full-screen view can take over; bare `branchkit` prints the plain tree otherwise. */
  interactive?: boolean;
  out(line: string): void;
  /** Keep a moving line under what was printed last, with what this returns, until null takes it away. Only when all output goes to a terminal. */
  loading?(what: (() => string) | null): void;
}

export interface Globals {
  allowRemote?: boolean;
  json: boolean;
  /** Where `worktree` is, for a command that looked that up already. */
  place?: RepoPlace;
  url?: string;
  worktree?: string;
  yes: boolean;
}

interface Target extends CliContext {
  /** This worktree's database. */
  dbName: string;
}

/** `check` found something other than a correct connection; its result, already printed, says what. */
export class CheckFailedError extends Error {
  override readonly name = "CheckFailedError";
}

/**
 * Progress on stderr: one line per step, on a terminal with a moving one under it, plus warnings — core's
 * detail log lines stay quiet.
 */
export function progress(io: Io): OnEvent {
  const activity = startActivity("", 0);
  return (event) => {
    applyEvent(activity, event);
    if (event.type === "step:start") {
      io.err(`→ ${event.data}`);
      io.loading?.(() => howFar(activity));
    } else if (event.type === "step:done") {
      io.loading?.(null);
    } else if (event.type === "error" || event.data.startsWith("warning:")) {
      io.err(event.data);
    }
  };
}

/**
 * This invocation's worktree database. What makes it this worktree's is recorded on it at once. After a branch
 * rename: when the old name is used for another branch, it could no longer be told from a switch. When the worktree
 * goes on with what a removed one on its branch left: `prune` would still take that for a leftover. When it does not
 * have its branch's id yet: a rename could not be told from a deleted branch once the worktree is gone.
 */
export async function resolveOwnDb(context: CliContext): Promise<WorktreeDbMatch> {
  const { lacksBranchId, link, match } = await resolveWorktreeDb({
    connector: context.ctx.connector,
    naming: context.naming,
    worktreePath: context.worktreePath,
  });
  if (link !== null && (match.kind === "adopted" || (match.kind === "linked" && match.renamedFrom !== null))) {
    await linkWorktreeDb(context.ctx, match.dbName, link);
  } else if (link !== null && lacksBranchId) {
    // Only the owner of a database can record something on it, and no command depends on this.
    await linkWorktreeDb(context.ctx, match.dbName, link).catch(() => undefined);
  }
  return match;
}

/** The branch whose work the base has, as far as git can tell. */
export async function mainBranch({ mainWorktreeRoot }: CliContext): Promise<string | null> {
  return (await findMainBranch(mainWorktreeRoot))?.name ?? null;
}

/** This invocation's worktree database as what a command acts on. */
async function ownTarget(context: CliContext, io: Io): Promise<Target> {
  const match = await resolveOwnDb(context);
  if (match.kind !== "new" && match.renamedFrom) {
    io.err(`${match.dbName} is this worktree's database (its branch was renamed from ${match.renamedFrom})`);
  }
  return { ...context, dbName: match.dbName };
}

/** Run `fn` against this invocation's worktree database. */
function withTarget<T>(globals: Globals, io: Io, fn: (target: Target) => Promise<T>): Promise<T> {
  return withContext(globals, progress(io), async (context) => fn(await ownTarget(context, io)));
}

/** Gate a destructive command: `--yes`, or an explicit yes on a terminal. */
export async function confirmed(globals: Globals, io: Io, prompt: string): Promise<boolean> {
  if (globals.yes || (await io.confirm(prompt))) {
    return true;
  }
  io.err("aborted");
  return false;
}

export function print(globals: Globals, io: Io, result: Record<string, unknown>, human: string): void {
  io.out(globals.json ? JSON.stringify(result) : human);
}

/** Two lines: that this branch works on the base, then what to do instead. */
const worksOnBaseError = ({ naming, worktreePath }: CliContext, branch: string | null, instead: string): RefusalError =>
  new RefusalError(
    `${worktreePath} is the primary checkout, where ${branch ?? "a detached HEAD"} works on the base database ${naming.baseDbName}\n${instead}`
  );

const OTHER_BRANCH =
  "Any other branch can have its own: `git switch -c <branch>` here, or `git worktree add <path> -b <branch>`, then `branchkit new` on it";

/** What acts on a branch's database refuses in the primary checkout, until `new` gave its branch one. */
async function assertBranchWorktree(target: Target): Promise<void> {
  if (target.worksOnBase) {
    const { branch } = await readWorktreeIdentity(target.worktreePath);
    const isMain = branch === null || branch === (await mainBranch(target));
    throw worksOnBaseError(target, branch, isMain ? OTHER_BRANCH : `\`branchkit new\` gives ${branch} a database of its own`);
  }
}

/**
 * Where a worktree remembers that it uses the shared base database on purpose. It sits in
 * the worktree's own git admin directory, like its link, so it goes when the worktree does.
 */
async function sharedChoiceFile(worktreePath: string): Promise<string> {
  return join(dirname((await readWorktreeIdentity(worktreePath)).tokenFile), SHARED_CHOICE_FILE);
}

const SHARED_CHOICE_FILE = "branchkit-use-base";

/** The paths of the repo's linked worktrees that chose the shared base, read without a git call per worktree. */
async function worktreesOnBase(mainWorktreeRoot: string): Promise<Set<string>> {
  const adminDirs = await liveWorktreeAdminDirs(mainWorktreeRoot);
  return new Set([...adminDirs].filter(([, dir]) => existsSync(join(dir, SHARED_CHOICE_FILE))).map(([root]) => root));
}

/** Whether this worktree's own database exists. */
export async function hasOwnDb(target: Pick<Target, "ctx" | "dbName">): Promise<boolean> {
  return (await readDbMetas(target.ctx.connector, [target.dbName])).has(target.dbName);
}

/** What a command that needs this worktree's own database says when there is none. */
export const noOwnDb = (what: string): RefusalError =>
  new RefusalError(`this worktree has no database of its own to ${what} — \`branchkit new\` creates one`);

/**
 * In the primary checkout there is nothing a checkpoint verb can act on: it works on the base, which has
 * no checkpoints. Null when the desktop app gave its branch a database, or left checkpoints of one behind.
 */
async function baseHasNoCheckpoints(target: Target): Promise<string | null> {
  const none =
    target.worksOnBase &&
    !(await hasOwnDb(target)) &&
    (await listCheckpoints(target.ctx.connector, target.naming, target.dbName)).length === 0;
  return none
    ? `the primary checkout works on the base database ${target.naming.baseDbName}, which has no checkpoints — they belong to a branch's own database`
    : null;
}

async function assertNotOnBase(target: Target): Promise<void> {
  const onBase = await baseHasNoCheckpoints(target);
  if (onBase !== null) {
    throw new RefusalError(onBase);
  }
}

/**
 * Which database this worktree uses: its own when there is one, the base when that was
 * chosen, else null. Null is a question for the user, never a reason to create one.
 */
async function chosenDb(target: Target): Promise<string | null> {
  if (await hasOwnDb(target)) {
    return target.dbName;
  }
  return existsSync(await sharedChoiceFile(target.worktreePath)) ? target.naming.baseDbName : null;
}

/** Remember that the worktree at `worktreePath` uses the base, and point its settings there. */
export async function shareBaseAt(context: CliContext, worktreePath: string): Promise<RedirectResult> {
  if (worktreePath === context.mainWorktreeRoot) {
    const { branch } = await readWorktreeIdentity(worktreePath);
    await forgetBranchDb(worktreePath, branch ?? "");
    return pointPrimaryAt(context, context.naming.baseDbName);
  }
  writeFileSync(await sharedChoiceFile(worktreePath), "");
  return redirectWorktree(context, context.naming.baseDbName, worktreePath);
}

/** Remember that this worktree uses the base, and point its settings there. */
async function chooseBase(target: Target, io: Io): Promise<RedirectResult> {
  const result = await shareBaseAt(target, target.worktreePath);
  reportRedirect(result, target.naming.baseDbName, io);
  return result;
}

/** Says that this worktree's env files lead to another branch's database, not to `expected`: a line for each such database. */
async function envWarnings(context: CliContext, expected: string): Promise<string[]> {
  const { here, settings } = await otherSettings(context, expected);
  return otherBranchLines(here, settings);
}

/** The command that points this worktree's env files to `expected`, the database it uses. */
export const pointBack = (expected: string, baseDbName: string): string =>
  `\`branchkit ${expected === baseDbName ? "use-base" : "new"}\` points this worktree to ${expected}`;

/** Off a terminal the reader is an agent, which has to put the question to its user. */
async function undecided(target: Target, io: Io): Promise<RefusalError> {
  const question = `this worktree has no database of its own${io.interactive ? " yet:" : ". Ask the user which one to use:"} \`branchkit new\` creates a branched database, \`branchkit use-base\` keeps the shared ${target.naming.baseDbName}`;
  return new RefusalError([...(await envWarnings(target, target.dbName)), question].join("\n"));
}

/** What was provisioned, and which settings now lead to it. */
export interface Provisioned extends RedirectResult {
  envFile: string | null;
  name: string;
  url: string;
}

/** What leads to another of the project's databases than the base: variables of this shell, then the env files at `root`. */
const strays = (root: string, family: Family): Array<{ database: string; file?: string; key: string }> =>
  [...findVariables(process.env, family), ...findEnvRefs(root, family)].filter(({ database }) => database !== family.naming.baseDbName);

/**
 * The project's databases, for the settings of the checkout at `worktreePath`. Those of the primary checkout are the
 * user's own, and no copy as in a worktree: a database that only has the name of a branch database is left out there. With
 * the server at hand that is one that was not cloned by Branchkit, else one that no branch has.
 */
async function familyAt(context: EnvContext, worktreePath = context.worktreePath): Promise<Family> {
  const { ctx, mainWorktreeRoot, naming } = context;
  const family = familyOf(context.connectionStringForDb(naming.baseDbName), naming);
  const named = worktreePath === mainWorktreeRoot ? strays(mainWorktreeRoot, family).map(({ database }) => database) : [];
  if (named.length === 0) {
    return family;
  }
  const [metas, recorded] = await Promise.all([ctx && readDbMetas(ctx.connector, named), recordedBranchDbs(mainWorktreeRoot)]);
  const known = new Set(recorded.values());
  const isOther = (name: string): boolean => {
    const meta = metas?.get(name);
    return !known.has(name) && (metas === undefined || (meta !== undefined && !isDerivedDb(meta)));
  };
  return { ...family, others: new Set(named.filter(isOther)) };
}

/** Point the other settings of a worktree's env files that lead to this project's databases at `dbName` too. `family`: when known. */
async function redirectWorktree(context: EnvContext, dbName: string, worktreePath: string, family?: Family): Promise<RedirectResult> {
  return redirectEnvFiles({
    database: dbName,
    family: family ?? (await familyAt(context, worktreePath)),
    injection: context.injection,
    mainWorktreeRoot: context.mainWorktreeRoot,
    worktreePath,
  });
}

/** Refuse a worktree whose env file can't take the URL. Before anything is cloned: another branch can track the file the setup names, or lack its folder. */
export function assertEnvWritable(context: EnvContext, worktreePath: string): void {
  const problem = envSpotProblem(worktreePath, envSpot(worktreePath, context.injection).file);
  if (problem !== null) {
    throw new RefusalError(`refusing to write the connection string: ${problem} — \`branchkit init\` picks another env file`);
  }
}

/** Point the env files of the worktree at `worktreePath` to `dbName`, which exists. `envFile`: the one written, if any. */
export async function pointWorktreeAt(
  context: CliContext,
  dbName: string,
  worktreePath: string
): Promise<RedirectResult & { envFile: string | null }> {
  assertEnvWritable(context, worktreePath);
  if (worktreePath === context.mainWorktreeRoot) {
    return pointPrimaryAt(context, dbName);
  }
  const { wroteFile } = await injectConnection(context.injection, worktreePath, context.connectionStringForDb(dbName));
  return { envFile: wroteFile ?? null, ...(await redirectWorktree(context, dbName, worktreePath)) };
}

/**
 * Point the env files of the primary checkout to `dbName`. Only the database's name changes in what is there, so that
 * going back to the base gives the user's own settings back. `envFile`: the one with the URL; null for the base, which
 * gets no line of its own.
 */
export async function pointPrimaryAt(context: EnvContext, dbName: string): Promise<RedirectResult & { envFile: string | null }> {
  const { injection, mainWorktreeRoot, naming } = context;
  const family = await familyAt(context, mainWorktreeRoot);
  const redirect = await redirectWorktree(context, dbName, mainWorktreeRoot, family);
  if (dbName === naming.baseDbName) {
    return { envFile: null, ...redirect };
  }
  const { file, key } = envSpot(mainWorktreeRoot, injection);
  const beside = findEnvRefs(mainWorktreeRoot, family).filter(
    (ref) => ref.key === key && ref.database === dbName && dirname(ref.file) === dirname(file)
  );
  const there = beside.find((ref) => ref.file === file) ?? beside.at(0);
  if (readEnvValue(join(mainWorktreeRoot, file), key) && there?.file !== file) {
    redirect.left.push({ file, key, overriddenIn: null, reason: "it is not one of this project" });
  } else if (there === undefined) {
    await injectConnection(injection, mainWorktreeRoot, context.connectionStringForDb(dbName));
    redirect.changed.push({ file, keys: [key] });
  }
  return { envFile: join(mainWorktreeRoot, there?.file ?? file), ...redirect };
}

/** Clone (or with `destructive`, re-clone) `dbName` and point the env files of the worktree at `worktreePath` to it. */
export async function provisionAt(context: CliContext, dbName: string, worktreePath: string, destructive: boolean): Promise<Provisioned> {
  assertEnvWritable(context, worktreePath);
  const dbs = await listWorktreeDbsWithMeta(context.ctx.connector, context.naming);
  const { branch, branchDb, isPrimary } = await readWorktreeIdentity(worktreePath);
  if (isPrimary) {
    if (branch === null || branchDb === null) {
      // Only `new` settles that it gets one. In the interactive view the branch can have changed meanwhile.
      throw worksOnBaseError(context, branch, OTHER_BRANCH);
    }
    if (branchDb !== dbName) {
      // First: it is what ties the database to the branch.
      await recordBranchDb(worktreePath, branch, dbs, dbName);
    }
  }
  const link = (await worktreeLinkAt(worktreePath, dbs, dbName)) ?? undefined;
  const outcome = await provisionWorktreeDb(context.ctx, dbName, {
    connectionStringForDb: context.connectionStringForDb,
    destructive,
    injection: isPrimary ? { mode: "display" } : context.injection,
    link,
    shadowDb: false,
    worktreePath,
  });
  if (isPrimary) {
    return { name: dbName, url: outcome.connectionString, ...(await pointPrimaryAt(context, dbName)) };
  }
  const redirect = await redirectWorktree(context, dbName, worktreePath);
  rmSync(await sharedChoiceFile(worktreePath), { force: true });
  return { envFile: outcome.wroteFile ?? null, name: dbName, url: outcome.connectionString, ...redirect };
}

/** Say which settings were changed and which could not be. */
export function reportRedirect(result: RedirectResult, dbName: string, io: Io): void {
  for (const { file, keys } of result.changed) {
    io.err(`${file}: ${keys.join(", ")} → ${dbName}`);
  }
  for (const { file, key, overriddenIn, reason } of result.left) {
    io.err(
      overriddenIn === null
        ? `warning: ${key} in ${file} still leads to another database (${reason}) — start the app with \`branchkit run -- <command>\``
        : `note: ${key} in ${file} was left alone (${reason}); ${overriddenIn} overrides it. If your app reads only ${file}, start it with \`branchkit run -- <command>\``
    );
  }
}

/** Provision this invocation's worktree, saying which other settings were changed and which could not be. */
async function provision(target: Target, io: Io, destructive: boolean): Promise<Provisioned> {
  const result = await provisionAt(target, target.dbName, target.worktreePath, destructive);
  reportRedirect(result, target.dbName, io);
  return result;
}

/**
 * The state of the snapshot that a clone started at `startedAt` was made of. Up to date when the
 * clone brought it up to date, whatever Postgres' write statistics say: they lag some seconds.
 */
async function clonedSnapshot(target: Target, startedAt: number): Promise<SnapshotDataFreshness | null> {
  const freshness = await readSnapshotDataFreshness(target.ctx.connector, target.naming);
  const updated = freshness?.snapshotAt && Date.parse(freshness.snapshotAt) >= startedAt;
  return updated ? { ...freshness, changedRows: null, state: "fresh" } : freshness;
}

export interface BranchDb {
  /** The other branches that have one, and a worktree or the primary checkout. A worktree without a branch is there by its database's name. */
  branches: string[];
  dbName: string;
  exists: boolean;
  /** The primary checkout has the branch checked out: it works on the base. */
  isPrimary: boolean;
  /** Its worktree; null when that is gone. */
  path: string | null;
}

/**
 * The database of `branch`: that of the live worktree that has it checked out — found by its link, so
 * it survives that worktree's earlier renames — else the one with that name, the one that is `branch`'s by its id,
 * or the one `branch` derives.
 * `own`: this worktree's.
 */
export async function findBranchDb(context: CliContext, branch: string, own?: string): Promise<BranchDb> {
  const [dbs, worktrees, localBranches] = await Promise.all([
    listWorktreeDbsWithMeta(context.ctx.connector, context.naming),
    listWorktreesWithTokens(context.mainWorktreeRoot),
    listLocalBranches(context.mainWorktreeRoot),
  ]);
  const assigned = assignWorktreeDbs(worktrees, dbs, context.naming, localBranches);
  const has = (name: string): boolean => dbs.some((db) => db.name === name);
  const dbName =
    [...assigned].find(([, worktree]) => worktree.branch === branch)?.[0] ??
    (has(branch) ? branch : (dbOfBranch(branch, dbs, localBranches)?.name ?? devDbNameForBranch(branch, context.naming)));
  // The names of two branches can make the same one, and a new branch can have the old name of a renamed one.
  const owner = branchById(dbs.find((db) => db.name === dbName)?.meta ?? {}, localBranches);
  const isOthers =
    dbName !== branch &&
    (![null, undefined, branch].includes(assigned.get(dbName)?.branch) ||
      (owner !== undefined && owner !== branch && localBranches?.has(branch) === true));
  return {
    branches: dbs.flatMap(({ meta, name }) => {
      const worktree = assigned.get(name);
      const holder = worktree ? (worktree.branch ?? name) : branchOfPrimary(name, meta, localBranches);
      return name === own || holder === undefined ? [] : [holder];
    }),
    dbName,
    exists: has(dbName) && !isOthers,
    isPrimary: worktrees.some((worktree) => worktree.branch === branch && worktree.isMain && worktree.token === null),
    path: assigned.get(dbName)?.path ?? null,
  };
}

/** What the primary checkout is on while that works on the base; null when its branch has a database of its own. */
export async function primaryOnBase({ mainWorktreeRoot }: CliContext): Promise<{ branch: string | null } | null> {
  const { branch, token } = await readWorktreeIdentity(mainWorktreeRoot);
  return token === null ? { branch } : null;
}

/** How to run `command` where the base is used, from a checkout that has its own database. */
export async function onTheBase(context: CliContext, command: string): Promise<string> {
  const { mainWorktreeRoot } = context;
  return (await primaryOnBase(context)) === null
    ? `\`git switch ${await mainBranch(context)}\` in ${mainWorktreeRoot}, and then \`${command}\` there`
    : `\`${command} --worktree ${quoted(mainWorktreeRoot)}\``;
}

/** Whether `name` means the base: its own name, or the main branch's. */
export async function isBaseName(context: CliContext, name: string): Promise<boolean> {
  return [context.naming.baseDbName, (await primaryOnBase(context))?.branch, await mainBranch(context)].includes(name);
}

/**
 * The database of the branch `name`, for a command that takes one in the primary checkout while that works on the base.
 * `words` for its refusals: what to do when no branch is named (`none`) or the base is (`base`), and what it does (`verb`).
 */
export async function namedBranchDb(
  context: CliContext,
  name: string | undefined,
  words: { base: string; none: string; verb: string }
): Promise<Pick<BranchDb, "dbName" | "path">> {
  const { branches, dbName, exists, path } = await findBranchDb(context, name ?? context.naming.baseDbName);
  const others = branches.length > 0 ? `Branches that have a database: ${branches.join(", ")}` : "No branch has a database yet";
  if (name === undefined) {
    throw new RefusalError(`${words.none}\n${others}`);
  }
  if (exists) {
    return { dbName, path };
  }
  throw new RefusalError(
    (await isBaseName(context, name))
      ? `this checkout works on ${context.naming.baseDbName} itself. ${words.base}`
      : `branch "${name}" has no database to ${words.verb} (${dbName} does not exist)\n${others}`
  );
}

/** The database `--from <branch>` forks. Refuses a branch without a database, saying which branches have one. */
async function branchDbName(context: CliContext, branch: string, own: string): Promise<string> {
  const { branches, dbName, exists, isPrimary } = await findBranchDb(context, branch, own);
  if (exists) {
    return dbName;
  }
  const { baseDbName } = context.naming;
  if (isPrimary) {
    throw new RefusalError(
      `${branch} is the primary checkout's branch, which works on the base database ${baseDbName} — plain \`branchkit new\` clones the base`
    );
  }
  // Not the worktree's own: a database is not forked into itself.
  throw new RefusalError(
    `branch "${branch}" has no database to fork (${dbName} does not exist)\n${
      branches.length > 0 ? `Branches that have one: ${branches.join(", ")}` : "No branch has one yet"
    }. Plain \`branchkit new\` clones the base, ${baseDbName}`
  );
}

/**
 * The database this invocation's worktree has (or would get), judged as every command
 * judges it, without writing a token: the base while the primary checkout works on that; null on a refusal.
 */
async function currentWorktreeDb(
  context: CliContext,
  dbs: Parameters<typeof matchWorktreeDb>[1],
  links: LinkContext
): Promise<string | null> {
  try {
    // Not from the context: in the interactive view the checkout can be on another branch by now.
    const identity = await readWorktreeIdentity(context.worktreePath);
    return identity.isPrimary && identity.token === null
      ? context.naming.baseDbName
      : matchWorktreeDb(identity, dbs, links, context.naming).dbName;
  } catch {
    return null;
  }
}

/**
 * What `new` settles first in the primary checkout: that its branch gets a database there, and is not the one whose work
 * the base has. Returns that branch.
 */
async function claimBranch(context: CliContext, globals: Globals, io: Io): Promise<string> {
  const { mainWorktreeRoot, naming } = context;
  const { branch } = await readWorktreeIdentity(mainWorktreeRoot);
  const main = await mainBranch(context);
  if (branch === null || branch === main) {
    throw worksOnBaseError(context, branch, OTHER_BRANCH);
  }
  if (main === null) {
    throw new RefusalError(
      `git doesn't say which branch is the main one, and that one keeps the base database ${naming.baseDbName}\nTell it once: \`git config init.defaultBranch <branch>\``
    );
  }
  assertEnvWritable(context, mainWorktreeRoot);
  const settings = await settingsPath(mainWorktreeRoot);
  if (readSettings(settings) === null) {
    // The env file that changes now can be the only one that names the base.
    const url = context.connectionStringForDb(naming.baseDbName);
    writeSettings(settings, { allowRemote: globals.allowRemote || undefined, injection: context.injection, url });
    io.err(`saved the setup in ${shownSettingsPath(settings, mainWorktreeRoot, true)}: the env file here goes with the branch from now on`);
  }
  const dbs = await listWorktreeDbsWithMeta(context.ctx.connector, naming);
  await recordBranchDb(mainWorktreeRoot, branch, dbs, devDbNameForBranch(branch, naming));
  return branch;
}

/** After the first `new` of a branch in the primary checkout: have git change the env file as well on the next switch. */
async function offerHook({ mainWorktreeRoot }: CliContext, globals: Globals, io: Io): Promise<void> {
  if (await hasHook(mainWorktreeRoot)) {
    return;
  }
  const isWanted =
    io.interactive &&
    !globals.json &&
    (await io.confirm(
      "The env file does not follow yet when you switch branches.",
      "Add a git hook that points it to the right database?"
    ));
  // The database is there, whatever comes of this.
  io.err(isWanted ? await installHook(mainWorktreeRoot).catch(messageOf) : HOOK_HINT);
}

/**
 * `new` — give this worktree its database (idempotent) and write its URL into the
 * env file. `--from <branch>` forks another branch's database instead of the snapshot;
 * `--fresh` rebuilds the snapshot in full first, where a clone copies only base's changed rows into it.
 */
export function runNew(globals: Globals, io: Io, opts: { fresh?: boolean; from?: string }): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const make = async (): Promise<void> => makeOwnDb(await ownTarget(context, io), globals, io, opts);
    if (!context.worksOnBase) {
      await make();
      return;
    }
    const branch = await claimBranch(context, globals, io);
    try {
      await make();
    } catch (error) {
      await forgetBranchDb(context.mainWorktreeRoot, branch);
      throw error;
    }
    await offerHook(context, globals, io);
  });
}

async function makeOwnDb(target: Target, globals: Globals, io: Io, opts: { fresh?: boolean; from?: string }): Promise<void> {
  assertEnvWritable(target, target.worktreePath);
  const from = opts.from === undefined ? undefined : await branchDbName(target, opts.from, target.dbName);
  if (from !== undefined && opts.fresh) {
    throw new RefusalError("--fresh refreshes the snapshot, which --from does not clone — pass one or the other");
  }
  // When it was there already, since when: `new` is run again to make sure, and has to say it made nothing.
  const existing = from === undefined ? (await readDbMetas(target.ctx.connector, [target.dbName])).get(target.dbName) : undefined;
  if (from !== undefined) {
    await forkWorktreeDb(target.ctx, from, target.dbName);
  } else if (existing) {
    if (opts.fresh) {
      throw new RefusalError(`${target.dbName} already exists — \`reset --fresh\` replaces it with a clone of a fresh snapshot`);
    }
  } else if (opts.fresh) {
    await refreshSnapshot(target.ctx);
  }
  const startedAt = Date.now();
  const result = await provision(target, io, false);
  const snapshot = from === undefined && !existing ? await clonedSnapshot(target, startedAt) : null;
  const key = target.injection.key ?? "DATABASE_URL";
  const taken = snapshot?.snapshotAt ? ` as of ${formatAge(snapshot.snapshotAt, Date.now())}` : "";
  const file = result.envFile && tilde(result.envFile, homedir());
  const human = existing
    ? [
        `${result.name} is already there${existing.clonedAt ? ` (created ${formatAge(existing.clonedAt, Date.now())})` : ""}`,
        ...(file ? [`  ${key} in ${file} points to it`] : []),
      ]
    : [
        `created ${result.name}`,
        `  a copy of ${from ?? `${target.naming.baseDbName}${taken}`}`,
        ...(file ? [`  ${key} written to ${file}`] : []),
        "  Restart your app, or start it with: branchkit run -- <command>",
      ];
  print(globals, io, { ...result, created: !existing, from, snapshot }, human.join("\n"));
}

/** `use-base` — keep this worktree on the shared base database, and remember that so nothing asks again. */
export function runUseBase(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    if (!target.worksOnBase && (await chosenDb(target)) === target.dbName) {
      throw new RefusalError(`this worktree has its own database, ${target.dbName} — \`branchkit rm\` drops it first`);
    }
    const result = await chooseBase(target, io);
    const { baseDbName } = target.naming;
    print(
      globals,
      io,
      { name: baseDbName, ...result },
      target.worksOnBase
        ? `this checkout uses the base database ${baseDbName}`
        : `this worktree uses the shared ${baseDbName} — \`branchkit new\` gives it its own database`
    );
  });
}

/** The variables that lead a command started here to `dbName`. `family`: when known. */
async function branchEnv(target: EnvContext, dbName: string, io: Io, family?: Family): Promise<Record<string, string>> {
  const { worktreePath } = target;
  const cwd = process.cwd();
  const { env, kept, overridden } = envFor({
    cwd: checkoutOf(cwd, [worktreePath]) === null ? worktreePath : realpathSync(cwd),
    database: dbName,
    environment: process.env,
    family: family ?? (await familyAt(target)),
    key: target.injection.key ?? "DATABASE_URL",
    mainWorktreeRoot: target.mainWorktreeRoot,
    url: target.connectionStringForDb(dbName),
    worktreePath,
  });
  for (const { file, key } of overridden) {
    io.err(`warning: ${key} in ${file} names another database, but this command gets ${dbName}`);
  }
  if (kept !== null) {
    io.err(`warning: ${kept.key} is left as ${kept.file} sets it: that names another database, not ${dbName}`);
  }
  return env;
}

/**
 * What still leads to a branch's database while the primary checkout works on the base: its env files after a
 * `git switch` without the git hook, or a variable of the shell. Null when nothing does, and what is started there can be
 * left as it is.
 */
async function leftBehind(
  globals: Globals & { place: RepoPlace },
  io: Io
): Promise<{ base: string; env: Record<string, string>; warning: string } | null> {
  const saved = savedEnvContext(globals.place);
  if (saved === null) {
    return null;
  }
  const { baseDbName } = saved.naming;
  if (strays(saved.worktreePath, familyOf(saved.connectionStringForDb(baseDbName), saved.naming)).length === 0) {
    return null;
  }
  // What starts Postgres has to start without it.
  const family = await withContext(globals, progress(io), familyAt).catch(() => familyAt(saved));
  const left = strays(saved.worktreePath, family).at(0);
  if (left === undefined) {
    return null;
  }
  const leads = `leads to ${left.database}, not to ${baseDbName}`;
  return {
    base: baseDbName,
    env: await branchEnv(saved, baseDbName, io, family),
    warning:
      left.file === undefined
        ? `${left.key} in this shell ${leads}`
        : `${left.key} in ${left.file} ${leads}. Apps started without \`branchkit run\` use that one: ${pointBack(baseDbName, baseDbName)}`,
  };
}

/** What a command gets that is led to `dbName` by `env`. */
function commandEnv(env: Record<string, string>, dbName: string): NodeJS.ProcessEnv {
  // Unless the user named it: lets `check` recognize its connections on a server in a container.
  const named = process.env.PGAPPNAME && !process.env.PGAPPNAME.startsWith("branchkit:");
  return { ...process.env, ...env, ...(named ? {} : { PGAPPNAME: runTag(dbName) }) };
}

/** The environment for a command in the primary checkout while it works on the base: as it is, unless something leads elsewhere. */
async function baseEnv(globals: Globals & { place: RepoPlace }, io: Io, command: string[]): Promise<NodeJS.ProcessEnv> {
  const left = await leftBehind(globals, io);
  if (left === null) {
    return process.env;
  }
  io.err(`warning: ${left.warning}`);
  io.err(`${command[0]} runs with ${Object.keys(left.env).join(", ")} set to the base`);
  return commandEnv(left.env, left.base);
}

/**
 * `run -- <command>` — start a command with every variable that leads to this project's
 * database leading to the one this worktree uses. While that is undecided it asks (own,
 * shared, or not now: the base this once), and refuses when there is no terminal to ask on. In the primary checkout it starts the
 * command as it is while that works on the base, so a shared script can always use it, and starts it again after a
 * switch to a branch with another database.
 * Resolves to the command's own exit code.
 */
export async function runRun(globals: Globals, io: Io, command: string[]): Promise<number> {
  const dir = globals.worktree ?? process.cwd();
  const place = await locateRepo(dir);
  if (!place.inPrimary) {
    return runCommand(command, await ownEnv({ ...globals, place }, io, command));
  }
  return runInPrimary(
    dir,
    command,
    (line) => io.err(line),
    async (identity) => {
      const now = await placeOf(identity);
      return (now.worksOnBase ? baseEnv : ownEnv)({ ...globals, place: now }, io, command);
    }
  );
}

/** The environment for a command on the database this worktree uses. */
function ownEnv(globals: Globals, io: Io, command: string[]): Promise<NodeJS.ProcessEnv> {
  // The connection is closed before the command starts: it may run for hours.
  return withTarget(globals, io, async (target) => {
    let dbName = await chosenDb(target);
    if (dbName === null) {
      if (!(io.interactive && io.choose)) {
        throw await undecided(target, io);
      }
      const { baseDbName } = target.naming;
      // Enter on the first frame must settle nothing: the cursor starts on the answer that is asked again.
      const answer = await io.choose<"base" | "later" | "own">(
        "Which database should this worktree use?",
        ["It has none of its own yet.", ...(await envWarnings(target, target.dbName))],
        [
          { label: "Its own database", note: "a copy for this worktree only", value: "own" },
          { label: `The shared ${baseDbName}`, note: "from now on", value: "base" },
          { label: "Not now", note: "shared this once, ask again next time", value: "later" },
        ],
        2
      );
      if (answer === null) {
        throw new RefusalError("no database chosen — nothing was run");
      }
      dbName = baseDbName;
      if (answer === "own") {
        await provision(target, io, false);
        dbName = target.dbName;
      } else if (answer === "base") {
        await chooseBase(target, io);
        io.err("remembered for this worktree — `branchkit new` gives it its own database later");
      }
    } else {
      const { here, onBase, settings } = await otherSettings(target, dbName);
      for (const line of [...otherBranchLines(here, settings), ...onBaseLines(onBase)]) {
        io.err(`warning: ${line}. Apps started without \`branchkit run\` use that one: ${pointBack(dbName, target.naming.baseDbName)}`);
      }
    }
    const own = await branchEnv(target, dbName, io);
    const keys = Object.keys(own);
    io.err(keys.length === 0 ? `${command[0]} runs with its own settings` : `${command[0]} runs on ${dbName} (${keys.join(", ")})`);
    return commandEnv(own, dbName);
  });
}

/** `env` — print the variables `run` would set, for a shell to evaluate. Never creates anything: direnv runs it on every `cd`. */
export async function runEnv(globals: Globals, io: Io): Promise<void> {
  // A dotted name (Spring's) is none a shell can set, and one such line would stop the whole eval.
  const show = (database: string | null, env: Record<string, string>): void => {
    const settable = Object.entries(env).filter(([key]) => !key.includes("."));
    const lines = settable.map(([key, value]) => `export ${key}='${value.replaceAll("'", String.raw`'\''`)}'`);
    print(globals, io, { database, env }, lines.join("\n"));
  };
  const place = await locateRepo(globals.worktree ?? process.cwd());
  if (place.worksOnBase) {
    show(null, (await leftBehind({ ...globals, place }, io))?.env ?? {});
    return;
  }
  await withTarget({ ...globals, place }, io, async (target) => {
    const dbName = await chosenDb(target);
    if (dbName === null) {
      throw await undecided(target, io);
    }
    show(dbName, await branchEnv(target, dbName, io));
  });
}

/** What the apps of this worktree have open, judged against `expected`. `checkouts`: those of the repo, to tell whose a process is. */
export async function lookAtApps(context: CliContext, expected: string, checkouts: string[]): Promise<Verdict> {
  const { ctx, naming, worktreePath } = context;
  const baseUrl = context.connectionStringForDb(naming.baseDbName);
  const targets = connectionTargets(baseUrl);
  const [sockets, backends] = await Promise.all([
    listClientSockets(pgConnectionParams(baseUrl).port, targets !== null && isLocalTargets(targets)),
    listBackends(ctx.connector),
  ]);
  return judge({
    backends,
    checkouts: [worktreePath, ...checkouts],
    expected,
    isProject: (database) => isProjectDb(naming, database),
    sockets,
    worktree: worktreePath,
  });
}

const CHECK_INTERVAL_MS = 250;

/**
 * `check` — ask the server which database the processes of this worktree really have
 * open. Fails unless they are on the one this worktree uses; `wait` (seconds) gives
 * the app time to start.
 */
export function runCheck(globals: Globals, io: Io, opts: { wait?: number } = {}): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { naming } = context;
    const { worktreePath: worktree } = context;
    const checkouts = (await listWorktreesWithTokens(context.mainWorktreeRoot)).map((entry) => entry.path);
    let expected = naming.baseDbName;
    if (!context.worksOnBase) {
      const match = await resolveOwnDb(context);
      const target = { ...context, dbName: match.dbName };
      const chosen = await chosenDb(target);
      if (chosen === null) {
        throw await undecided(target, io);
      }
      expected = chosen;
    }
    const deadline = Date.now() + (opts.wait ?? 0) * 1000;
    const look = (): Promise<Verdict> => lookAtApps(context, expected, checkouts);
    const waitForApp = async (): Promise<Verdict> => {
      let seen = await look();
      while (seen.state === "none" && Date.now() < deadline) {
        await sleep(CHECK_INTERVAL_MS);
        seen = await look();
      }
      return seen;
    };
    const verdict = opts.wait
      ? await whileLoading(io, `waiting up to ${opts.wait}s for an app in ${worktree} to connect — start it now`, waitForApp)
      : await look();
    // What the env files say, for the next app that starts: an earlier one may have been told otherwise.
    const { here, settings } = await otherSettings(context, expected);
    const answer = {
      none: `nothing in ${worktree} is connected to this server — start your app, or run \`branchkit check --wait 30\` and start it then`,
      ok: `${expected} is what this worktree really uses`,
      unknown: `this worktree is connected, but the server hides which connection is whose (Postgres in a container does) and ${expected} is not the only database in use — stop the other apps, or start this one with \`branchkit run -- <command>\``,
      wrong: `this worktree uses ${verdict.wrong.join(", ")}, not ${expected} — run \`branchkit ${expected === naming.baseDbName ? "use-base" : "new"}\` and restart the app, or start it with \`branchkit run -- <command>\``,
    }[verdict.state];
    const lines = [
      `${verdict.state === "ok" ? "✓" : "✗"} ${answer}`,
      ...verdict.clients.map(
        (client) =>
          `  ${escaped(client.command)} (pid ${client.pid})  ${plural(client.connections, "connection")}${client.databases === null ? "" : `  ${client.databases.join(", ")}`}`
      ),
      ...otherBranchLines(here, settings).map((line) => `  ${line} — ${pointBack(expected, naming.baseDbName)}`),
      ...settings.filter((ref) => ref.branch === null).map((ref) => `  ${ref.key} in ${ref.file} leads to ${ref.database}`),
    ];
    print(globals, io, { clients: verdict.clients, expected, settings, state: verdict.state, wrong: verdict.wrong }, lines.join("\n"));
    if (verdict.state !== "ok") {
      throw new CheckFailedError();
    }
  });
}

/** `reset` — destructive: replace this worktree's database with a fresh clone of the snapshot (`--fresh`: rebuilt in full first). */
export function runReset(globals: Globals, io: Io, opts: { fresh?: boolean } = {}): Promise<void> {
  return withTarget(globals, io, async (target) => {
    await assertBranchWorktree(target);
    // Without one there is nothing to replace, and creating it is `new`'s job: the user is asked first.
    if (!(await hasOwnDb(target))) {
      throw noOwnDb("reset");
    }
    if (!(await confirmed(globals, io, `This REPLACES database "${target.dbName}" with a fresh clone — its current data is lost.`))) {
      return;
    }
    if (opts.fresh) {
      await refreshSnapshot(target.ctx);
    }
    const startedAt = Date.now();
    const result = await provision(target, io, true);
    const snapshot = await clonedSnapshot(target, startedAt);
    print(globals, io, { ...result, snapshot }, `${result.name} reset`);
  });
}

/** Off a terminal there is no width to stay in, but a long value must still not make a line of pages. */
const DIFF_COLUMNS = 160;

/** How many of the rows that differ in a table `diff` lists, of each kind: to read, and for a program. */
const DIFF_ROWS = 10;
const DIFF_ROWS_JSON = 1000;

/** The database `diff` compares with the base: in the primary checkout that of the branch it is given, as with `merge`, elsewhere the worktree's own. */
async function comparedDb(context: CliContext, io: Io, name: string | undefined): Promise<Pick<BranchDb, "dbName" | "path">> {
  if (context.worksOnBase) {
    const { baseDbName } = context.naming;
    return namedBranchDb(context, name, {
      base: "Name the branch to compare with it: `branchkit diff <branch>`",
      none: `say which branch to compare with ${baseDbName}: \`branchkit diff <branch>\``,
      verb: "compare",
    });
  }
  const target = await ownTarget(context, io);
  if (!(await hasOwnDb(target))) {
    throw noOwnDb("compare");
  }
  return { dbName: target.dbName, path: context.worktreePath };
}

/**
 * `diff` — what a branch's database has that the base has not, and the other way round, in three steps:
 * the tables that differ, one table, and one row of it by its primary key. Only reads.
 * Row values are printed only for that one row: agents may run the bare command unasked.
 * `typed`: the branch, the table and the key. The branch is only needed while the primary checkout works on the base.
 */
export function runDiff(globals: Globals, io: Io, typed: string[]): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { ctx, naming } = context;
    const [first] = typed;
    const { dbName, path } = await comparedDb(context, io, first);
    const columns = io.columns ?? DIFF_COLUMNS;
    const show = (json: object, lines: string[]): void => print(globals, io, { ...json }, lines.join("\n"));
    const { comparison, tables } = await compareSchemas(context, dbName, path);
    const branchArg = context.worksOnBase ? [first] : [];
    // In a worktree `diff main` is what `diff` does anyway, and so is its own branch or database. A table with that name comes first.
    const hasBranch =
      context.worksOnBase ||
      (first !== undefined &&
        findTable(tables, first) === undefined &&
        ([comparison.branch, dbName].includes(first) || (await isBaseName(context, first))));
    const [wanted, ...pk] = hasBranch ? typed.slice(1) : typed;
    if (wanted === undefined) {
      const { data } = await compareData(context, dbName);
      const diff = { ...comparison, data };
      const [item] = tableItems(diff);
      const more = item === undefined ? [] : ["", painter(io.color)("dim", `One table: ${diffCommand([...branchArg, item.name])}`)];
      show(diff, [...overviewLines(diff, io.color, io.columns), ...more]);
      return;
    }
    const ref = findTable(tables, wanted);
    if (ref === undefined) {
      const other = !context.worksOnBase && (await findBranchDb(context, wanted)).exists;
      throw new RefusalError(
        other
          ? `here \`branchkit diff\` compares ${dbName} with ${naming.baseDbName}. For ${wanted}: ${await onTheBase(context, diffCommand([wanted]))}`
          : `neither ${naming.baseDbName} nor ${dbName} has a table ${wanted}`
      );
    }
    const name = tableName(ref);
    if (pk.length > 0) {
      const { base, branch, name: database } = comparison;
      const { pkColumns, row } = await readRow(ctx.connector, naming.baseDbName, dbName, ref, pk);
      if (pkColumns.length === 0) {
        throw new RefusalError(`${name} has no primary key that both databases have, so none of its rows can be looked up`);
      }
      if (pkColumns.length !== pk.length) {
        throw new RefusalError(
          `a row of ${name} is found by its ${pkColumns.join(" and ")}: ${diffCommand([...branchArg, name])} ${pkColumns.map((column) => `<${column}>`).join(" ")}`
        );
      }
      if (row === null) {
        throw new RefusalError(`neither ${naming.baseDbName} nor ${dbName} has a row ${pk.join(" ")} in ${name}`);
      }
      show({ base, branch, name: database, row, table: ref }, rowLines(name, row, io.color, columns, branchArg));
      return;
    }
    const limit = globals.json ? DIFF_ROWS_JSON : DIFF_ROWS;
    const { data, detail } = await compareData(context, dbName, { limit, only: ref });
    const [entry] = data.tables;
    const rows = entry === undefined ? [] : await listDifferingRows(ctx.connector, naming.baseDbName, dbName, entry, { detail, limit });
    const schema = { enums: [], tables: comparison.schema.tables.filter((other) => tableKey(other.ref) === tableKey(ref)) };
    const [item = { name, ref }] = tableItems({ data, schema });
    show({ ...comparison, data, rows, schema }, tableLines(item, rows, io.color, columns, branchArg));
  });
}

/** The promote of `source`, the database of the worktree at `worktreePath`, with what its guard needs to judge it. */
export async function promoteRequest(context: CliContext, source: string, worktreePath: string): Promise<PromoteRequest> {
  const { mainWorktreeRoot } = context;
  const origin = await resolveOriginMigrations(context.ctx.migrations, mainWorktreeRoot);
  return {
    defaultBranch: origin.defaultBranch,
    mainBranch: origin.mainBranch,
    mainWorktreePath: mainWorktreeRoot,
    originMigrations: origin.migrations,
    source,
    worktreePath,
  };
}

/** A promote the guard allows, and what to show before asking for it. */
export interface PromotePlan {
  /** Null when the comparison failed; `notes` then says so. */
  diff: BranchDiff | null;
  /** What the user has to know beyond the comparison. */
  notes: string[];
  question: string;
  request: PromoteRequest;
}

/**
 * Judge a promote of `source`, the database of the worktree at `worktreePath`, as the desktop app does, and
 * compare it with the base. Throws core's refusal when it is not allowed: before the comparison, which reads
 * every table of both.
 */
export async function planPromote(
  context: CliContext,
  source: string,
  worktreePath: string,
  opts: { signal?: AbortSignal } = {}
): Promise<PromotePlan> {
  const { ctx, naming } = context;
  const request = await promoteRequest(context, source, worktreePath);
  await assertPromoteSafe(ctx, request);
  await assertBaseCanBeBackup(ctx, "promote");
  const notes: string[] = [];
  // Advisory: the backup keeps every row, so a comparison that fails is no reason not to go on.
  const compared = await compareWithBase(context, source, worktreePath, { signal: opts.signal }).catch((error: unknown) => {
    const why = error instanceof Error ? error.message : String(error);
    notes.push(`warning: could not compare ${source} with ${naming.baseDbName}, so what is lost is not known: ${why}`);
    return null;
  });
  if (!ctx.migrations.guardsPromote) {
    notes.push("warning: no Prisma or Drizzle migrations found, so nothing checks that its schema fits the main checkout");
  }
  const question = `This REPLACES ${naming.baseDbName} with a copy of ${source} and disconnects its clients. ${naming.baseDbName} is backed up first.`;
  return { diff: compared?.diff ?? null, notes, question, request };
}

/** Core's promote, which ctrl+c or a kill no longer ends once it replaces the base: the snapshot would keep the old data, unnoticed. A second one does. */
async function promoteToTheEnd(ctx: WorktreeOpsContext, request: PromoteRequest, io: Io): Promise<string | null> {
  const hold = (): void =>
    io.err("finishing the promote first — press ctrl+c again to quit anyway, with the base and its snapshot out of step");
  const onEvent: OnEvent = (event) => {
    if (event.type === "step:start" && event.step === "replace-base") {
      process.once("SIGINT", hold).once("SIGTERM", hold);
    }
    ctx.onEvent(event);
  };
  try {
    return await promoteWorktreeDb({ ...ctx, onEvent }, request);
  } finally {
    process.off("SIGINT", hold).off("SIGTERM", hold);
  }
}

/**
 * `promote` — destructive: replace the base (and the snapshot) with a copy of this worktree's database.
 * Core refuses it while the migrations are not in line with the main checkout, and backs the base up first.
 * What it would lose is shown before it asks, and also when there is nobody to ask: an agent then has it to pass on.
 */
export function runPromote(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    await assertBranchWorktree(target);
    if (!(await hasOwnDb(target))) {
      throw noOwnDb("promote");
    }
    const issue = target.toolsIssue();
    if (issue !== null) {
      throw new RefusalError(issue.message);
    }
    const { ctx, dbName, naming, worktreePath } = target;
    const { diff, notes, question, request } = await planPromote(target, dbName, worktreePath);
    const shown = diff === null ? [] : [...overviewLines(diff, io.color, io.columns), "", lostDataLine(diff, io.color)];
    for (const line of [...shown, ...notes]) {
      io.err(line);
    }
    if (!(await confirmed(globals, io, question))) {
      return;
    }
    const backup = await promoteToTheEnd(ctx, request, io);
    const human = [
      `promoted ${dbName} into ${naming.baseDbName}`,
      ...(backup === null
        ? []
        : [`  the old ${naming.baseDbName} is kept as ${backup}`, "  To go back to it: run `branchkit`, select that backup and press r"]),
    ];
    print(globals, io, { backup, base: naming.baseDbName, diff, promoted: dbName }, human.join("\n"));
  });
}

/** Drop a branch database and its checkpoints, whose names it returns. When the primary checkout uses it, that works on the base again. */
export async function dropBranch(context: CliContext, dbName: string): ReturnType<typeof dropCheckpointsOf> {
  const { ctx, mainWorktreeRoot, naming } = context;
  // The database first: its pin guard must refuse before any checkpoint is lost.
  await dropWorktreeDb(ctx, dbName);
  const checkpoints = await dropCheckpointsOf(ctx, dbName);
  const { branchDb } = await readWorktreeIdentity(mainWorktreeRoot);
  await releaseBranchDb(mainWorktreeRoot, dbName);
  if (branchDb === dbName) {
    await pointPrimaryAt(context, naming.baseDbName);
  }
  return checkpoints;
}

/** `rm` — destructive: drop this worktree's database and its checkpoints. */
export function runRm(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    // Checkpoints can outlive their database (the desktop app drops only the database): those are still dropped.
    const exists = await hasOwnDb(target);
    if (!exists && (await listCheckpoints(target.ctx.connector, target.naming, target.dbName)).length === 0) {
      const why = target.worksOnBase
        ? `the primary checkout works on the base database ${target.naming.baseDbName}, which is never dropped`
        : "this worktree has no database of its own";
      print(globals, io, { checkpoints: [], dropped: null }, `nothing to drop — ${why}`);
      return;
    }
    if (!(await confirmed(globals, io, `This DROPS database "${target.dbName}" and its checkpoints.`))) {
      return;
    }
    const checkpoints = await dropBranch(target, target.dbName);
    const gone = exists ? `dropped ${target.dbName}` : `dropped the checkpoints of ${target.dbName}, which was already gone`;
    print(
      globals,
      io,
      { checkpoints, dropped: exists ? target.dbName : null },
      target.inPrimary ? `${gone}\n  this branch works on the base database ${target.naming.baseDbName} again` : gone
    );
  });
}

/** `ls` — every branch database of this project, with where it came from and its checkpoints. */
export function runLs(globals: Globals, io: Io): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const [dbs, checkpoints, worktrees, localBranches, sharing] = await Promise.all([
      listWorktreeDbsWithMeta(context.ctx.connector, context.naming),
      listCheckpoints(context.ctx.connector, context.naming),
      listWorktreesWithTokens(context.mainWorktreeRoot),
      listLocalBranches(context.mainWorktreeRoot),
      worktreesOnBase(context.mainWorktreeRoot),
    ]);
    const currentDb = await currentWorktreeDb(context, dbs, linkContextOf(worktrees, localBranches));
    const assigned = assignWorktreeDbs(worktrees, dbs, context.naming, localBranches);
    const branchByDb = new Map([...assigned].map(([dbName, w]) => [dbName, w.branch]));
    const uses = worktreeUses(worktrees, assigned, sharing);
    // Its worktree is there, but on another branch, or it is a branch's from the primary checkout.
    const notCheckedOut = new Map(
      dbs.flatMap(({ meta, name }) => {
        const isLinked = worktrees.some(({ token }) => token !== null && token === meta.worktreeToken);
        const branch = isLinked ? branchNow(meta, localBranches) : branchOfPrimary(name, meta, localBranches);
        return branch === undefined ? [] : [[name, branch]];
      })
    );
    const databases = dbs
      .filter((db) => !db.meta.shadowOf)
      .map((db) => ({
        branch: branchByDb.get(db.name) ?? null,
        checkpoints: checkpoints.filter((c) => c.of === db.name).map((c) => c.name),
        clonedAt: db.meta.clonedAt ?? null,
        current: db.name === currentDb,
        from: db.meta.clonedFrom ?? null,
        name: db.name,
        pinned: Boolean(db.meta.protectedAt),
      }));
    const rows = databases.map((db) => [
      `${db.current ? "*" : " "} ${db.name}`,
      db.branch ?? (notCheckedOut.has(db.name) ? `${notCheckedOut.get(db.name)} (not checked out)` : "(no worktree)"),
      db.from ?? "-",
      db.checkpoints.join(", ") || "-",
    ]);
    const without = uses.filter((use) => use.database === null);
    const human = [
      databases.length > 0
        ? table([["  NAME", "BRANCH", "FROM", "CHECKPOINTS"], ...rows])
        : "no branch databases yet — run `branchkit new` on a branch",
      ...(without.length > 0
        ? [
            `\nWorktrees without a database of their own (on ${context.naming.baseDbName}):`,
            table(
              without.map((use) => [
                `  ${use.branch ?? "(detached)"}`,
                use.usesBase ? "uses base" : "not chosen yet",
                tilde(use.path, homedir()),
              ])
            ),
          ]
        : []),
    ].join("\n");
    print(globals, io, { databases, worktrees: uses }, human);
  });
}

/** Fill in each worktree database's migration state, judged exactly as the desktop app judges it. */
export async function assessBranches(context: CliContext, dbs: TreeDb[]): Promise<void> {
  const { connector, migrations } = context.ctx;
  if (!migrations.guardsPromote) {
    return;
  }
  const [inMainFolder, origin] = await Promise.all([
    migrations.listOnDiskMigrations(context.mainWorktreeRoot),
    resolveOriginMigrations(migrations, context.mainWorktreeRoot),
  ]);
  const mainOnDisk = origin.mainBranch?.migrations ?? inMainFolder;
  await Promise.all(
    dbs.map(async (db) => {
      if (db.role !== "branch" || db.path === null) {
        return;
      }
      const [applied, worktreeOnDisk] = await Promise.all([
        migrations.listAppliedMigrations(connector, db.name, [db.path, context.mainWorktreeRoot]),
        migrations.listOnDiskMigrations(db.path),
      ]);
      // Unreadable history: say nothing rather than guess.
      if (applied !== null) {
        const originMigrations = origin.migrations ?? undefined;
        db.migrations = {
          ...assessMigrationStatus({ applied, dbExists: true, mainOnDisk, originMigrations, worktreeOnDisk }),
          guarded: true,
        };
      }
    })
  );
}

/** Compare the snapshot's applied migrations with base's, as the desktop app does. */
async function assessSnapshot(context: CliContext, dbs: TreeDb[]): Promise<void> {
  const { connector, migrations } = context.ctx;
  const snapshot = dbs.find((db) => db.role === "snapshot");
  if (!(snapshot && migrations.guardsPromote)) {
    return;
  }
  const journal = [context.mainWorktreeRoot];
  const [base, applied] = await Promise.all([
    migrations.listAppliedMigrations(connector, context.naming.baseDbName, journal),
    migrations.listAppliedMigrations(connector, snapshot.name, journal),
  ]);
  if (base !== null && applied !== null) {
    snapshot.snapshotDrift = { ahead: missingFrom(base, applied).length, behind: missingFrom(applied, base).length };
  }
}

export interface LoadedTree {
  /** The database the invoking worktree works on (the base while the primary checkout works on that); null when none can be told. */
  currentDb: string | null;
  /** Every row of the tree: the databases, and a row for each worktree that has none of its own. */
  databases: TreeDb[];
  project: string;
  /** e.g. `localhost:5432  ·  PostgreSQL 18`. */
  server: string;
  /** The databases without a row: old snapshots that branches began with. */
  startCopies: StartCopyRow[];
  /** Every linked worktree, with the database it works on. */
  worktrees: WorktreeUse[];
}

/** The project's databases, each in its place: `tree` without what takes a look at each of them. */
export async function placeTree(context: CliContext): Promise<Pick<LoadedTree, "currentDb" | "databases" | "worktrees">> {
  const { connector } = context.ctx;
  const [catalog, checkpoints, worktrees, localBranches, sharing] = await Promise.all([
    listDatabases(connector, context.naming),
    listCheckpoints(connector, context.naming),
    listWorktreesWithTokens(context.mainWorktreeRoot),
    listLocalBranches(context.mainWorktreeRoot),
    worktreesOnBase(context.mainWorktreeRoot),
  ]);
  const rows = catalog.map((db) => ({ meta: parseDbMeta(db.comment), name: db.name, sizeBytes: db.sizeBytes, writes: db.writes }));
  const [currentDb, leftOver] = await Promise.all([
    currentWorktreeDb(context, rows, linkContextOf(worktrees, localBranches)),
    leftOverDbs(context.mainWorktreeRoot, context.naming, rows, (path) => tilde(path, homedir())),
  ]);
  const databases = buildTree({
    catalog: rows,
    checkpoints: checkpoints.map((c) => ({ ...c, sizeBytes: null })),
    currentDb,
    herePath: context.worktreePath,
    leftOver,
    localBranches,
    naming: context.naming,
    sharing,
    worktrees,
  });
  return {
    currentDb,
    databases,
    worktrees: worktreeUses(worktrees, assignWorktreeDbs(worktrees, rows, context.naming, localBranches), sharing),
  };
}

/** Everything `tree` shows: the project's databases, placed and assessed. Shared with the interactive view. */
export async function loadTree(context: CliContext): Promise<LoadedTree> {
  const { connector } = context.ctx;
  const [placed, starts, major] = await Promise.all([
    placeTree(context),
    listStartCopies(connector, context.naming),
    serverMajorVersion(connector),
  ]);
  const { databases } = placed;
  const measure = async (db: TreeDb): Promise<void> => {
    db.sizeBytes = await databaseSizeBytes(connector, db.name);
  };
  await Promise.all([
    ...databases.filter((db) => db.role === "checkpoint").map(measure),
    assessBranches(context, databases),
    assessSnapshot(context, databases),
  ]);
  const { host, port } = pgConnectionParams(context.connectionStringForDb("postgres"));
  return {
    ...placed,
    project: basename(context.mainWorktreeRoot),
    startCopies: await Promise.all(
      starts.map(async ({ dbName, usedBy }) => ({ name: dbName, sizeBytes: await databaseSizeBytes(connector, dbName), usedBy }))
    ),
    server: `${decodeURIComponent(host)}:${port}${major === null ? "" : `  ·  PostgreSQL ${major}`}`,
  };
}

/** `tree` — every database of this project under the one it came from, and where its worktree is. */
export function runTree(globals: Globals, io: Io): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { currentDb, databases, project, server, startCopies, worktrees } = await loadTree(context);
    const human = renderTree(databases, {
      color: io.color,
      columns: io.columns,
      home: homedir(),
      naming: context.naming,
      now: Date.now(),
      project,
      server,
      startCopies,
    });
    const here = databases.find((db) => db.current);
    const { baseDbName } = context.naming;
    const missing = here === undefined ? currentDb !== null : here.role === "worktree";
    const note = here?.usesBase
      ? `This worktree uses the shared ${baseDbName}. \`branchkit new\` gives it a database of its own.`
      : `This worktree has no database of its own — \`branchkit new\` creates one, \`branchkit use-base\` keeps the shared ${baseDbName}.`;
    // `databases` stays what it says: worktrees without one are listed beside it.
    const listed = databases.filter((db) => db.role !== "worktree").map(({ usesBase: _, ...db }) => db);
    print(globals, io, { databases: listed, startCopies, worktrees }, missing ? `${human}\n\n${note}` : human);
  });
}

/** `checkpoint save <name>` — save point of this worktree's database (briefly disconnects its clients). */
export function runCheckpointSave(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    await assertNotOnBase(target);
    if (!(await hasOwnDb(target))) {
      throw noOwnDb("checkpoint");
    }
    const database = await saveCheckpoint(target.ctx, target.dbName, name);
    const checkpoint = slugifyCheckpointName(name);
    print(globals, io, { checkpoint, database, of: target.dbName }, `saved checkpoint "${checkpoint}" of ${target.dbName}`);
  });
}

/** `checkpoint restore <name>` — destructive: roll this worktree's database back, in place. */
export function runCheckpointRestore(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    await assertNotOnBase(target);
    const checkpoint = slugifyCheckpointName(name);
    const prompt = `This ROLLS BACK database "${target.dbName}" to checkpoint "${checkpoint}" — everything written since is lost.`;
    if (!(await confirmed(globals, io, prompt))) {
      return;
    }
    await restoreCheckpoint(target.ctx, target.dbName, name);
    print(globals, io, { checkpoint, restored: target.dbName }, `restored ${target.dbName} to checkpoint "${checkpoint}"`);
  });
}

/** `checkpoint ls` — this worktree database's checkpoints. */
export function runCheckpointLs(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const checkpoints = await listCheckpoints(target.ctx.connector, target.naming, target.dbName);
    const human =
      checkpoints.length > 0
        ? table([["NAME", "SAVED"], ...checkpoints.map((c) => [c.name, c.savedAt ? formatAge(c.savedAt, Date.now()) : "-"])])
        : ((await baseHasNoCheckpoints(target)) ?? `no checkpoints of ${target.dbName}`);
    print(globals, io, { checkpoints, of: target.dbName }, human);
  });
}

/** `checkpoint rm <name>` — destructive: drop one checkpoint. */
export function runCheckpointRm(globals: Globals, io: Io, name: string): Promise<void> {
  return withTarget(globals, io, async (target) => {
    await assertNotOnBase(target);
    const checkpoint = slugifyCheckpointName(name);
    if (!(await confirmed(globals, io, `This DROPS checkpoint "${checkpoint}" of "${target.dbName}".`))) {
      return;
    }
    await dropCheckpoint(target.ctx, target.dbName, name);
    print(globals, io, { checkpoint, of: target.dbName }, `dropped checkpoint "${checkpoint}" of ${target.dbName}`);
  });
}
