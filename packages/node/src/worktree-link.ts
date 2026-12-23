import { execFile } from "node:child_process";
/**
 * Git + catalog side of linking a worktree to its database (the pure rules live in
 * `@branchkit/core/worktree-link`): reading and writing the worktree's token file and the
 * branches' ids, collecting the tokens of live worktrees, and resolving which database a worktree has.
 *
 * Every surface (standalone CLI, desktop CLI, app) resolves through
 * {@link resolveWorktreeDb}, so none can pick a different database for a worktree.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import {
  BRANCH_DB_KEY,
  BRANCH_ID_KEY,
  branchById,
  type BranchRecord,
  holdersOf,
  isBranchId,
  type LocalBranches,
  NO_RECORD,
  ownBranchId,
} from "@branchkit/core/branch-id";
import { listWorktreeDbsWithMeta } from "@branchkit/core/db-catalog";
import type { PgConnector } from "@branchkit/core/pg-ports";
import {
  assignWorktreeDbs,
  type DbWithMeta,
  isRepoId,
  isWorktreeToken,
  type LinkContext,
  linkContextOf,
  matchWorktreeDb,
  REPO_ID_FILE,
  type WorktreeDbMatch,
  type WorktreeIdentity,
  type WorktreeLink,
  WORKTREE_TOKEN_FILE,
  worktreeLinkFor,
} from "@branchkit/core/worktree-link";
import { devDbNameForBranch, type NamingConfig } from "@branchkit/core/worktree-naming";

import { gitCommonDir, listWorktrees, type WorktreeInfo } from "./git";

const execFileAsync = promisify(execFile);

/** Where a worktree's identity lives in git. */
interface WorktreeGitLocation {
  branch: string | null;
  /** The worktree's private git dir (`<common>/worktrees/<id>`); equals `commonDir` in the primary checkout. */
  gitDir: string;
  commonDir: string;
  /** Its folder; the git dir itself in a bare repository, which has none. */
  root: string;
}

async function gitLocation(worktreePath: string): Promise<WorktreeGitLocation> {
  const ask = async (...what: string[]): Promise<string[]> => {
    const { stdout } = await execFileAsync("git", ["-C", worktreePath, "rev-parse", "--path-format=absolute", ...what]);
    return stdout.trim().split("\n");
  };
  const dirs = ["--git-dir", "--git-common-dir"];
  // Not `rev-parse --abbrev-ref`: that prints `heads/<name>` when a tag has the same name, and fails on a branch without commits.
  const [[gitDir = "", commonDir = "", root = gitDir], head] = await Promise.all([
    ask(...dirs, "--show-toplevel").catch(() => ask(...dirs)),
    execFileAsync("git", ["-C", worktreePath, "symbolic-ref", "-q", "HEAD"]).then(
      ({ stdout }) => stdout.trim(),
      () => null
    ),
  ]);
  // The HEAD of a bare repository names a branch too, but none is checked out there.
  const named = root === gitDir ? null : head === null ? await rebasingBranch(gitDir) : branchOfRef(head);
  const branch = named === null ? null : await storedBranch(worktreePath, named);
  return { branch, commonDir, gitDir, root };
}

/**
 * `branch` with the capitals it is stored with. Where the disk ignores those, as on macOS, `git switch -c Feat/x` beside
 * `feat/y` puts `Feat/x` in HEAD and makes `feat/x`, and git lists only that one.
 */
async function storedBranch(repoDir: string, branch: string): Promise<string> {
  const ref = `refs/heads/${branch}`;
  try {
    const list = ["for-each-ref", "--ignore-case", "--format=%(refname:lstrip=2)", ref];
    const { stdout } = await execFileAsync("git", ["-C", repoDir, ...list]);
    const names = stdout.split("\n").filter((name) => name.toLowerCase() === branch.toLowerCase());
    if (names.length !== 1 || names[0] === branch) {
      return branch;
    }
    // Fails where capitals count: then HEAD names a branch without commits, and the one that is listed is another.
    await execFileAsync("git", ["-C", repoDir, "rev-parse", "--verify", "--quiet", ref]);
    return names[0];
  } catch {
    return branch;
  }
}

/** The branch a full ref names; null for anything else. */
const branchOfRef = (ref: string): string | null => (ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null);

/** The branch a rebase in progress will return to: git detaches HEAD meanwhile, but the work is still that branch's. */
export async function rebasingBranch(gitDir: string): Promise<string | null> {
  for (const state of ["rebase-merge", "rebase-apply"]) {
    try {
      return branchOfRef((await readFile(join(gitDir, state, "head-name"), "utf8")).trim());
    } catch {
      // Not this kind of rebase, or none.
    }
  }
  return null;
}

async function readId(file: string, isId: (value: string) => boolean): Promise<string | null> {
  try {
    const value = (await readFile(file, "utf8")).trim();
    return isId(value) ? value : null;
  } catch {
    return null;
  }
}

const readToken = (file: string): Promise<string | null> => readId(file, isWorktreeToken);

/**
 * The clone whose shared git dir is `commonDir`, as a database's provenance has it: its id and where it is, since a
 * copied repository has the same id. Null when it has none yet, or none that can be read.
 */
export async function readRepoId(commonDir: string): Promise<string | null> {
  const id = await readId(join(commonDir, REPO_ID_FILE), isRepoId);
  return id === null ? null : `${id}@${await realpath(commonDir)}`;
}

/** A worktree as far as linking goes, plus whether it is the primary checkout (which never gets a token file). */
export interface WorktreeIdentityInfo extends WorktreeIdentity {
  /** In the primary checkout, the database recorded for the branch it is on ({@link recordBranchDb}); null while that works on the base. */
  branchDb: string | null;
  /** The git dir all worktrees of the clone share. */
  commonDir: string;
  isPrimary: boolean;
  /** What the git config has on the clone's branches, also on those that are gone; empty in a linked worktree, which doesn't go by it. */
  records: LocalBranches;
  /** Where the token is (or would be) stored. */
  tokenFile: string;
}

/** Read a worktree's branch, root and token (no writes). */
export async function readWorktreeIdentity(worktreePath: string): Promise<WorktreeIdentityInfo> {
  const location = await gitLocation(worktreePath);
  const tokenFile = join(location.gitDir, WORKTREE_TOKEN_FILE);
  const isPrimary = location.gitDir === location.commonDir;
  const records = isPrimary ? await readBranchRecords(location.root, location.commonDir) : new Map<string, BranchRecord>();
  const own = location.branch === null ? null : ownInPrimary(records, location.branch);
  return {
    branch: location.branch,
    branchDb: own?.dbName ?? null,
    commonDir: location.commonDir,
    isPrimary,
    path: location.root,
    records,
    repo: await readRepoId(location.commonDir),
    token: isPrimary ? (own?.token ?? null) : await readToken(tokenFile),
    tokenFile,
  };
}

/** 12 random base32 characters. */
function randomId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  return [...randomBytes(12)].map((byte) => alphabet[byte % 32]).join("");
}

/** A fresh token: `wt_` + 12 base32 characters. */
export const newWorktreeToken = (): string => `wt_${randomId()}`;

/** The id in `file`, writing `fresh` there first when there is none; null when it can be neither read nor written. */
async function ensureId(file: string, fresh: string, isId: (value: string) => boolean): Promise<string | null> {
  try {
    await mkdir(dirname(file), { recursive: true });
    // `wx`: two hooks firing at once must not each write a different one.
    await writeFile(file, `${fresh}\n`, { flag: "wx" });
    return fresh;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      // An unwritable admin dir (a sandboxed agent): stay unlinked, fall back to the branch name.
      return null;
    }
  }
  // The process that made the file may still have to write to it.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const id = await readId(file, isId);
    if (id !== null) {
      return id;
    }
    await sleep(10);
  }
  return null;
}

/**
 * The identity with a token and its clone's id, writing them into the git admin directories when there are
 * none yet. The primary checkout is returned unchanged while it works on base (token null).
 */
export async function ensureWorktreeToken(identity: WorktreeIdentityInfo): Promise<WorktreeIdentityInfo> {
  if (identity.token === null ? identity.isPrimary : identity.repo) {
    return identity;
  }
  const { commonDir, tokenFile } = identity;
  const token = identity.token ?? (await ensureId(tokenFile, newWorktreeToken(), isWorktreeToken));
  if (identity.repo) {
    return { ...identity, token };
  }
  await ensureId(join(commonDir, REPO_ID_FILE), `repo_${randomId()}`, isRepoId);
  return { ...identity, repo: await readRepoId(commonDir), token };
}

/** A live linked worktree as its git admin dir records it. */
interface LiveWorktree {
  /** Its private git dir, `<common>/worktrees/<id>`. */
  adminDir: string;
  branch: string | null;
  root: string;
  token: string | null;
}

/**
 * The repo's live linked worktrees, read straight from `<common>/worktrees/*` without
 * spawning git per worktree. A worktree whose directory is gone (prunable) does not
 * count, so its database reads as an orphan before `git worktree prune` runs.
 */
async function scanLiveWorktrees(repoDir: string): Promise<LiveWorktree[]> {
  let commonDir: string;
  try {
    commonDir = (await gitLocation(repoDir)).commonDir;
  } catch {
    return [];
  }
  const adminRoot = join(commonDir, "worktrees");
  let entries: string[];
  try {
    entries = await readdir(adminRoot);
  } catch {
    return [];
  }
  const found = await Promise.all(
    entries.map(async (entry): Promise<LiveWorktree | null> => {
      const adminDir = join(adminRoot, entry);
      let gitdirFile: string;
      let head: string;
      try {
        // `<worktree root>/.git` — the worktree's own pointer back to this admin dir
        // (relative to the admin dir under `worktree.useRelativePaths`).
        gitdirFile = (await readFile(join(adminDir, "gitdir"), "utf8")).trim();
        head = (await readFile(join(adminDir, "HEAD"), "utf8")).trim();
      } catch {
        return null;
      }
      const gitdir = isAbsolute(gitdirFile) ? gitdirFile : resolve(adminDir, gitdirFile);
      if (!existsSync(gitdir)) {
        return null;
      }
      const branch = head.startsWith("ref: ") ? branchOfRef(head.slice("ref: ".length)) : await rebasingBranch(adminDir);
      return { adminDir, branch, root: dirname(gitdir), token: await readToken(join(adminDir, WORKTREE_TOKEN_FILE)) };
    })
  );
  return found.filter((worktree): worktree is LiveWorktree => worktree !== null);
}

/** Tokens of the repo's live linked worktrees, by worktree root. */
export async function liveWorktreeTokens(repoDir: string): Promise<Map<string, string>> {
  const live = await scanLiveWorktrees(repoDir);
  return new Map(live.flatMap((worktree) => (worktree.token === null ? [] : [[worktree.root, worktree.token] as const])));
}

/** The git admin dir of each of the repo's live linked worktrees, by worktree root: where per-worktree files of the tool live. */
export async function liveWorktreeAdminDirs(repoDir: string): Promise<Map<string, string>> {
  return new Map((await scanLiveWorktrees(repoDir)).map((worktree) => [worktree.root, worktree.adminDir] as const));
}

/** The records in the clone's git config, by branch: also of branches that are gone. None when it can't be read. */
async function readBranchRecords(repoDir: string, knownCommonDir?: string): Promise<Map<string, BranchRecord>> {
  const records = new Map<string, BranchRecord>();
  try {
    const keys = String.raw`^branch\..*\.(${BRANCH_ID_KEY}|${BRANCH_DB_KEY})$`;
    const [commonDir, { stdout }] = await Promise.all([
      knownCommonDir ?? gitCommonDir(repoDir),
      execFileAsync("git", ["-C", repoDir, "config", "--local", "--null", "--get-regexp", keys]),
    ]);
    const clone = await realpath(commonDir ?? "");
    for (const entry of stdout.split("\0").slice(0, -1)) {
      const [key = "", value = ""] = entry.split("\n");
      const variable = key.slice(key.lastIndexOf(".") + 1);
      const branch = key.slice("branch.".length, -`.${variable}`.length);
      const record = records.get(branch) ?? NO_RECORD;
      if (variable === BRANCH_DB_KEY) {
        const [dbName = null, recordedAs = null] = value.split(" ");
        records.set(branch, { ...record, dbName, recordedAs });
      } else if (isBranchId(value)) {
        records.set(branch, { ...record, ids: [...record.ids, `${value}@${clone}`] });
      }
    }
  } catch {
    // Also how git says that there are none.
  }
  return records;
}

/** The link of `branch` in the primary checkout: its id in the place of a token, and its database. Null while it works on the base. */
function ownInPrimary(records: LocalBranches, branch: string): { dbName: string; token: string } | null {
  const { dbName, ids } = records.get(branch) ?? NO_RECORD;
  // The last one, as git reads a variable that is there twice: after `git branch -M` over another branch.
  const token = ids.at(-1);
  return dbName === null || token === undefined || !holdersOf(dbName, records).includes(branch) ? null : { dbName, token };
}

/** The databases recorded with {@link recordBranchDb}, by branch. Two have the same one after `git branch -c`, which copies the record. */
export async function recordedBranchDbs(repoDir: string): Promise<Map<string, string>> {
  const records = await readBranchRecords(repoDir);
  return new Map([...records].flatMap(([branch, { dbName }]) => (dbName === null ? [] : [[branch, dbName] as const])));
}

/** The repo's local branches with what the config has on them; undefined when git can't say. */
export async function listLocalBranches(repoDir: string): Promise<LocalBranches | undefined> {
  try {
    const [{ stdout }, records] = await Promise.all([
      execFileAsync("git", ["-C", repoDir, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]),
      readBranchRecords(repoDir),
    ]);
    const names = stdout.split("\n").filter((line) => line !== "");
    return new Map(names.map((name) => [name, records.get(name) ?? NO_RECORD]));
  } catch {
    return undefined;
  }
}

/** How long to wait for another process that writes to the config. A lock can also be left behind, and then this delays every command. */
const CONFIG_WAIT_MS = 1000;

/** Change the clone's git config with these arguments of `git config --local`. False when it can't be written (a sandboxed agent). */
export async function writeConfig(repoDir: string, args: string[]): Promise<boolean> {
  const deadline = Date.now() + CONFIG_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      await execFileAsync("git", ["-C", repoDir, "config", "--local", ...args], { env: { ...process.env, LC_ALL: "C" } });
      return true;
    } catch (error) {
      if (!String((error as { stderr?: unknown }).stderr).includes("File exists")) {
        return false;
      }
      // Each `new` that runs now needs the lock for a moment. Older versions of git don't wait for it, newer ones do for a second.
      await sleep(10 + Math.random() * 40);
    }
  }
  return false;
}

/**
 * The id of `branch` for its database `dbName` (see `ownBranchId`), giving it one when it has none. Undefined when the
 * config can't be written (a sandboxed agent), or when nothing tells whether the id it has is a copy: then its
 * database is found by the branch's name alone.
 */
async function ensureBranchId(repoDir: string, branch: string, dbs: readonly DbWithMeta[], dbName: string): Promise<string | undefined> {
  const branches = await readBranchRecords(repoDir);
  const own = ownBranchId(branch, branches, dbs, dbName);
  if (own !== undefined) {
    return own;
  }
  const copied = branches.get(branch)?.ids ?? [];
  if (dbs.some(({ meta }) => copied.includes(meta.worktreeBranchId ?? "") && branchById(meta, branches) === undefined)) {
    // The branch of that database was renamed, and this can be the one: without the id nobody could tell any more.
    return undefined;
  }
  // Only the copied ids are replaced: of two processes at once both new ones stay, so what each recorded is right.
  const old = copied.length === 0 ? "^$" : `^(${copied.map((id) => id.split("@")[0]).join("|")})$`;
  const isWritten = await writeConfig(repoDir, ["--replace-all", `branch.${branch}.${BRANCH_ID_KEY}`, `br_${randomId()}`, old]);
  return isWritten ? ownBranchId(branch, await readBranchRecords(repoDir), dbs, dbName) : undefined;
}

const writeBranchDb = (repoDir: string, branch: string, dbName: string): Promise<boolean> =>
  writeConfig(repoDir, ["--replace-all", `branch.${branch}.${BRANCH_DB_KEY}`, `${dbName} ${branch}`]);

/**
 * From now on `branch` uses `dbName`, one of `dbs` or a new one, in the primary checkout, and not the base. Kept beside
 * its id, so git moves it along and removes it with the branch as well, and a git hook can read it without the server.
 */
export async function recordBranchDb(repoDir: string, branch: string, dbs: readonly DbWithMeta[], dbName: string): Promise<void> {
  const isWritten = (await ensureBranchId(repoDir, branch, dbs, dbName)) !== undefined && (await writeBranchDb(repoDir, branch, dbName));
  if (!isWritten) {
    throw new Error(`could not record the database of ${branch} in the git config of ${repoDir}`);
  }
}

/** `branch` works on the base in the primary checkout again. */
export async function forgetBranchDb(repoDir: string, branch: string): Promise<void> {
  await writeConfig(repoDir, ["--unset-all", `branch.${branch}.${BRANCH_DB_KEY}`]);
}

/** No branch has `dbName` in the primary checkout any more, except `owner`: the others got its record from `git branch -c`. */
export async function releaseBranchDb(repoDir: string, dbName: string, owner?: string): Promise<void> {
  for (const [branch, recorded] of await recordedBranchDbs(repoDir)) {
    if (recorded === dbName && branch !== owner) {
      await forgetBranchDb(repoDir, branch);
    }
  }
}

/**
 * `dbName` is what the server says that `branch` has in the primary checkout, which tells a renamed branch from a copy of
 * it: have the config say so too, since the git hook goes by that alone. No other command depends on it.
 */
async function settleBranchDb({ path, records }: WorktreeIdentityInfo, branch: string, dbName: string): Promise<void> {
  const own = records.get(branch);
  if (own?.dbName !== dbName || own.recordedAs !== branch) {
    await writeBranchDb(path, branch, dbName);
  }
  if ([...records].some(([other, record]) => record.dbName === dbName && other !== branch)) {
    await releaseBranchDb(path, dbName, branch);
  }
}

/** The {@link LinkContext} of the repo at `repoDir`: its live worktrees' tokens and branches, and its local branches. */
export async function linkContextAt(repoDir: string): Promise<LinkContext> {
  const [live, localBranches] = await Promise.all([scanLiveWorktrees(repoDir), listLocalBranches(repoDir)]);
  return linkContextOf(
    live.map((worktree) => ({ ...worktree, isMain: false, path: worktree.root })),
    localBranches
  );
}

/** Which database a worktree has, and the link to record on it. */
export interface ResolvedWorktreeDb {
  /** Null in the primary checkout while it works on the base (no token — callers refuse there anyway). */
  link: WorktreeLink | null;
  match: WorktreeDbMatch;
  identity: WorktreeIdentityInfo;
  /** The database is this branch's, but does not have the branch's id yet: made by an older version, or the config could not be written. */
  lacksBranchId: boolean;
}

export interface ResolveWorktreeDbOptions {
  /** Explicit branch (the desktop CLI's `--branch`): names the database directly. */
  branchOverride?: string;
  connector: PgConnector;
  naming: NamingConfig;
  worktreePath: string;
}

/**
 * Resolve a worktree's database (see `matchWorktreeDb` for the order) and the link to
 * store on it. Writes the worktree's token file (and the clone's id) when it has none, so the next run finds
 * the database by token even after a branch rename, and gives a branch that has a database its id.
 */
export async function resolveWorktreeDb(opts: ResolveWorktreeDbOptions): Promise<ResolvedWorktreeDb> {
  const identity = await ensureWorktreeToken(await readWorktreeIdentity(opts.worktreePath));
  const [dbs, context] = await Promise.all([listWorktreeDbsWithMeta(opts.connector, opts.naming), linkContextAt(identity.path)]);
  const match = matchWorktreeDb(identity, dbs, context, opts.naming, opts.branchOverride);
  const { branch, isPrimary, path, token } = identity;
  if (token === null) {
    return { identity, lacksBranchId: false, link: null, match };
  }
  if (isPrimary && branch !== null && match.kind !== "new" && opts.branchOverride === undefined) {
    await settleBranchDb(identity, branch, match.dbName);
  }
  const recorded = dbs.find((db) => db.name === match.dbName)?.meta;
  // One that was linked without a branch is not tied to this one here: it goes with the worktree to the next.
  const isBranchs = match.kind === "adopted" || (match.kind === "linked" && recorded?.worktreeBranch !== undefined);
  const branchId =
    isBranchs && !isPrimary && branch !== null && context.localBranches?.has(branch)
      ? (ownBranchId(branch, context.localBranches, dbs, match.dbName) ?? (await ensureBranchId(path, branch, dbs, match.dbName)))
      : undefined;
  return {
    identity,
    lacksBranchId: branchId !== undefined && branchId !== recorded?.worktreeBranchId,
    link: worktreeLinkFor({ ...identity, token }, branchId),
    match,
  };
}

/** The repo's live worktrees (as `listWorktrees` gives them), each with its token. */
export async function listWorktreesWithTokens(repoDir: string): Promise<Array<WorktreeInfo & { token: string | null }>> {
  const [worktrees, live] = await Promise.all([listWorktrees(repoDir), scanLiveWorktrees(repoDir)]);
  const byRoot = new Map(live.map((worktree) => [worktree.root, worktree] as const));
  const main = worktrees.find((worktree) => worktree.isMain);
  const primary = main && (await readWorktreeIdentity(main.path).catch(() => undefined));
  // Mid-rebase git lists a worktree as detached: it keeps its branch here, so listings match resolveWorktreeDb.
  return worktrees.map((worktree) => {
    const found = worktree.isMain ? primary : byRoot.get(worktree.path);
    const branch = (worktree.isMain ? found?.branch : null) ?? worktree.branch ?? found?.branch ?? null;
    return { ...worktree, branch, token: found?.token ?? null };
  });
}

/**
 * The link to record on `dbName`, one of `dbs` or a new one, for the worktree at `worktreePath` (writing its token
 * and its branch's id if needed); null in the primary checkout while it works on the base.
 */
export async function worktreeLinkAt(worktreePath: string, dbs: readonly DbWithMeta[], dbName: string): Promise<WorktreeLink | null> {
  const identity = await ensureWorktreeToken(await readWorktreeIdentity(worktreePath));
  const { branch, path, token } = identity;
  if (token === null) {
    return null;
  }
  const branchId = identity.isPrimary || branch === null ? undefined : await ensureBranchId(path, branch, dbs, dbName);
  return worktreeLinkFor({ ...identity, token }, branchId);
}

/** A worktree's link identity plus its repo's {@link LinkContext}. */
export interface WorktreeLinkState {
  context: LinkContext;
  identity: WorktreeIdentity;
}

/**
 * {@link WorktreeLinkState} for `worktreePath`, writing its token when it has none. Never
 * throws: when git can't answer (not a repo, a path that is gone) it reports no token,
 * and callers fall back to the name the branch derives.
 */
export async function worktreeLinkState(worktreePath: string): Promise<WorktreeLinkState> {
  try {
    const identity = await ensureWorktreeToken(await readWorktreeIdentity(worktreePath));
    return { context: await linkContextAt(identity.path), identity };
  } catch {
    return { context: { liveWorktrees: new Map() }, identity: { branch: null, path: worktreePath, token: null } };
  }
}

/**
 * The database `matchWorktreeDb` picks for a worktree on `branch` (`override`: an explicit
 * `--branch`, which names the database directly and records no link), and the link to
 * record on it.
 */
export function linkedDbFor(
  state: WorktreeLinkState,
  dbs: readonly DbWithMeta[],
  branch: string,
  naming: NamingConfig,
  override?: string
): { dbName: string; link: WorktreeLink | null; match: WorktreeDbMatch } {
  const { context, identity } = state;
  const match = matchWorktreeDb({ ...identity, branch }, dbs, context, naming, override);
  const link =
    identity.token === null || override !== undefined
      ? null
      : worktreeLinkFor(
          { ...identity, branch, token: identity.token },
          context.localBranches && ownBranchId(branch, context.localBranches, dbs, match.dbName)
        );
  return { dbName: match.dbName, link, match };
}

/**
 * The existing database of `target`, one of the listed `worktrees` (as
 * `listWorktreesWithTokens` gives them): the one linked to it, else the one its branch
 * derives — null when it has none yet, or another worktree holds that name. Read-only;
 * while no worktree has a token yet, nor `target`'s branch an id, it is the derived name, without a catalog query.
 */
export async function listedWorktreeDb(
  connector: PgConnector,
  naming: NamingConfig,
  worktrees: ReadonlyArray<WorktreeInfo & { token?: string | null }>,
  target: WorktreeInfo
): Promise<string | null> {
  const listed = worktrees.map((worktree) => ({ ...worktree, token: worktree.token ?? null }));
  const localBranches = await listLocalBranches(target.path);
  if (listed.every((worktree) => worktree.token === null) && !localBranches?.get(target.branch ?? "")?.ids.length) {
    // Nothing is linked yet: every database is its branch's derived name.
    return target.branch === null ? null : devDbNameForBranch(target.branch, naming);
  }
  const dbs = await listWorktreeDbsWithMeta(connector, naming);
  for (const [dbName, worktree] of assignWorktreeDbs(listed, dbs, naming, localBranches)) {
    if (worktree.path === target.path) {
      return dbName;
    }
  }
  return null;
}
