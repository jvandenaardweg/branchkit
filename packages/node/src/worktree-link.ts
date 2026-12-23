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

import { BRANCH_ID_KEY, branchById, isBranchId, type LocalBranches, ownBranchId } from "@branchkit/core/branch-id";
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
  const branch = root === gitDir ? null : head === null ? await rebasingBranch(gitDir) : branchOfRef(head);
  return { branch, commonDir, gitDir, root };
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

/** A worktree as far as linking goes, plus whether it is the primary checkout (which never gets a token). */
export interface WorktreeIdentityInfo extends WorktreeIdentity {
  /** The git dir all worktrees of the clone share. */
  commonDir: string;
  isPrimary: boolean;
  /** Where the token is (or would be) stored. */
  tokenFile: string;
}

/** Read a worktree's branch, root and token (no writes). */
export async function readWorktreeIdentity(worktreePath: string): Promise<WorktreeIdentityInfo> {
  const location = await gitLocation(worktreePath);
  const tokenFile = join(location.gitDir, WORKTREE_TOKEN_FILE);
  const isPrimary = location.gitDir === location.commonDir;
  return {
    branch: location.branch,
    commonDir: location.commonDir,
    isPrimary,
    path: location.root,
    repo: await readRepoId(location.commonDir),
    token: isPrimary ? null : await readToken(tokenFile),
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
 * none yet. The primary checkout is returned unchanged (token null): it works on base.
 */
export async function ensureWorktreeToken(identity: WorktreeIdentityInfo): Promise<WorktreeIdentityInfo> {
  if (identity.isPrimary || (identity.token !== null && identity.repo)) {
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

/** The ids in the clone's git config, by branch: also of branches that are gone. None when it can't be read. */
async function readBranchIds(repoDir: string): Promise<Map<string, string[]>> {
  const ids = new Map<string, string[]>();
  try {
    const [commonDir, { stdout }] = await Promise.all([
      gitCommonDir(repoDir),
      execFileAsync("git", ["-C", repoDir, "config", "--local", "--null", "--get-regexp", String.raw`^branch\..*\.${BRANCH_ID_KEY}$`]),
    ]);
    const clone = await realpath(commonDir ?? "");
    for (const entry of stdout.split("\0")) {
      const [key = "", id = ""] = entry.split("\n");
      if (isBranchId(id)) {
        const branch = key.slice("branch.".length, -`.${BRANCH_ID_KEY}`.length);
        ids.set(branch, [...(ids.get(branch) ?? []), `${id}@${clone}`]);
      }
    }
  } catch {
    // Also how git says that there are none.
  }
  return ids;
}

/** The repo's local branches with their ids; undefined when git can't say. */
export async function listLocalBranches(repoDir: string): Promise<LocalBranches | undefined> {
  try {
    const [{ stdout }, ids] = await Promise.all([
      execFileAsync("git", ["-C", repoDir, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]),
      readBranchIds(repoDir),
    ]);
    const names = stdout.split("\n").filter((line) => line !== "");
    return new Map(names.map((name) => [name, ids.get(name) ?? []]));
  } catch {
    return undefined;
  }
}

/** How long to wait for another process that writes to the config. A lock can also be left behind, and then this delays every command. */
const BRANCH_ID_WAIT_MS = 1000;

/**
 * The id of `branch` for its database `dbName` (see `ownBranchId`), giving it one when it has none. Undefined when the
 * config can't be written (a sandboxed agent), or when nothing tells whether the id it has is a copy: then its
 * database is found by the branch's name alone.
 */
async function ensureBranchId(repoDir: string, branch: string, dbs: readonly DbWithMeta[], dbName: string): Promise<string | undefined> {
  const deadline = Date.now() + BRANCH_ID_WAIT_MS;
  while (Date.now() < deadline) {
    const branches = await readBranchIds(repoDir);
    const own = ownBranchId(branch, branches, dbs, dbName);
    if (own !== undefined) {
      return own;
    }
    const copied = branches.get(branch) ?? [];
    if (dbs.some(({ meta }) => copied.includes(meta.worktreeBranchId ?? "") && branchById(meta, branches) === undefined)) {
      // The branch of that database was renamed, and this can be the one: without the id nobody could tell any more.
      return undefined;
    }
    // Only the copied ids are replaced: of two processes at once both new ones stay, so what each recorded is right.
    const old = copied.length === 0 ? "^$" : `^(${copied.map((id) => id.split("@")[0]).join("|")})$`;
    try {
      await execFileAsync(
        "git",
        ["-C", repoDir, "config", "--local", "--replace-all", `branch.${branch}.${BRANCH_ID_KEY}`, `br_${randomId()}`, old],
        { env: { ...process.env, LC_ALL: "C" } }
      );
      return ownBranchId(branch, await readBranchIds(repoDir), dbs, dbName);
    } catch (error) {
      if (!String((error as { stderr?: unknown }).stderr).includes("File exists")) {
        return undefined;
      }
      // Each `new` that runs now needs the lock for a moment. Older versions of git don't wait for it, newer ones do for a second.
      await sleep(10 + Math.random() * 40);
    }
  }
  return undefined;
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
  /** Null in the primary checkout (no token — callers refuse there anyway). */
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
  const { branch, path, token } = identity;
  if (token === null) {
    return { identity, lacksBranchId: false, link: null, match };
  }
  const recorded = dbs.find((db) => db.name === match.dbName)?.meta;
  // One that was linked without a branch is not tied to this one here: it goes with the worktree to the next.
  const isBranchs = match.kind === "adopted" || (match.kind === "linked" && recorded?.worktreeBranch !== undefined);
  const branchId =
    isBranchs && branch !== null && context.localBranches?.has(branch)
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
  // Mid-rebase git lists a worktree as detached: it keeps its branch here, so listings match resolveWorktreeDb.
  return worktrees.map((worktree) => {
    const found = byRoot.get(worktree.path);
    return { ...worktree, branch: worktree.branch ?? found?.branch ?? null, token: found?.token ?? null };
  });
}

/**
 * The link to record on `dbName`, one of `dbs` or a new one, for the worktree at `worktreePath` (writing its token
 * and its branch's id if needed); null in the primary checkout.
 */
export async function worktreeLinkAt(worktreePath: string, dbs: readonly DbWithMeta[], dbName: string): Promise<WorktreeLink | null> {
  const identity = await ensureWorktreeToken(await readWorktreeIdentity(worktreePath));
  const { branch, path, token } = identity;
  if (token === null) {
    return null;
  }
  return worktreeLinkFor({ ...identity, token }, branch === null ? undefined : await ensureBranchId(path, branch, dbs, dbName));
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
  if (listed.every((worktree) => worktree.token === null) && !localBranches?.get(target.branch ?? "")?.length) {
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
