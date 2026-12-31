/**
 * What Branchkit keeps in git, and the only module that reads and writes it: each worktree's token and its choice for
 * the base, the clone's id, and the ids and databases of branches in the git config. What follows from it for a
 * checkout is up to `./checkout`.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  BRANCH_BASE_KEY,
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
import { CodedError } from "@branchkit/core/errors";
import {
  type DbWithMeta,
  isRepoId,
  isWorktreeToken,
  type LinkContext,
  linkContextOf,
  REPO_ID_FILE,
  type WorktreeIdentity,
  type WorktreeLink,
  WORKTREE_TOKEN_FILE,
  worktreeLinkFor,
} from "@branchkit/core/worktree-link";

import { execGit } from "./exec-git";
import { listWorktrees, readCommonDir, type WorktreeInfo } from "./git";

/** An empty file beside a worktree's token, which goes when the worktree does: it uses the base on purpose. */
const BASE_CHOICE_FILE = "branchkit-use-base";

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
    const { stdout } = await execGit(["-C", worktreePath, "rev-parse", "--path-format=absolute", ...what]);

    return stdout.trim().split("\n");
  };

  const dirs = ["--git-dir", "--git-common-dir"];

  // Not `rev-parse --abbrev-ref`: that prints `heads/<name>` when a tag has the same name, and fails on a branch without commits.
  const [[gitDir = "", commonDir = "", root = gitDir], head] = await Promise.all([
    ask(...dirs, "--show-toplevel").catch(() => ask(...dirs)),
    execGit(["-C", worktreePath, "symbolic-ref", "-q", "HEAD"]).then(
      ({ stdout }) => stdout.trim(),
      () => null
    ),
  ]);

  // The HEAD of a bare repository names a branch too, but none is checked out there.
  if (root === gitDir) {
    return { branch: null, commonDir, gitDir, root };
  }

  const named = head === null ? await rebasingBranch(gitDir) : branchOfRef(head);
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
    const { stdout } = await execGit(["-C", repoDir, ...list]);
    const names = stdout.split("\n").filter((name) => name.toLowerCase() === branch.toLowerCase());

    if (names.length !== 1 || names[0] === branch) {
      return branch;
    }

    // Fails where capitals count: then HEAD names a branch without commits, and the one that is listed is another.
    await execGit(["-C", repoDir, "rev-parse", "--verify", "--quiet", ref]);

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
  /** This linked worktree, or in the primary checkout its branch, uses the base on purpose ({@link recordBaseChoice}). */
  choseBase: boolean;
  /** The git dir all worktrees of the clone share. */
  commonDir: string;
  isPrimary: boolean;
  /** What the git config has on the clone's branches, also on those that are gone; empty in a linked worktree, which doesn't go by it. */
  records: LocalBranches;
  /** Where the token is (or would be) stored. */
  tokenFile: string;
  /** The primary checkout, on a branch that has no database of its own there, or on none. */
  worksOnBase: boolean;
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
    choseBase: isPrimary
      ? own === null && records.get(location.branch ?? "")?.choseBase === true
      : existsSync(join(location.gitDir, BASE_CHOICE_FILE)),
    commonDir: location.commonDir,
    isPrimary,
    path: location.root,
    records,
    repo: await readRepoId(location.commonDir),
    token: isPrimary ? (own?.token ?? null) : await readToken(tokenFile),
    tokenFile,
    worksOnBase: isPrimary && own === null,
  };
}

/** Where the choice for the base is: a file for a linked worktree, and a variable of the branch in the primary checkout, null when that is on none. */
async function baseChoiceAt(worktreePath: string): Promise<{ file: string } | { variable: string | null }> {
  const { branch, commonDir, gitDir } = await gitLocation(worktreePath);

  if (gitDir !== commonDir) {
    return { file: join(gitDir, BASE_CHOICE_FILE) };
  }

  return { variable: branch && `branch.${branch}.${BRANCH_BASE_KEY}` };
}

/** The linked worktree at `worktreePath`, or the branch in the primary checkout there, uses the base from now on, and that is no question any more. False when a branch can't be given that (a sandboxed agent): it is on the base anyhow. */
export async function recordBaseChoice(worktreePath: string): Promise<boolean> {
  const place = await baseChoiceAt(worktreePath);

  if ("file" in place) {
    await writeFile(place.file, "");

    return true;
  }

  return place.variable !== null && (await writeConfig(worktreePath, ["--replace-all", place.variable, "true"]));
}

export async function forgetBaseChoice(worktreePath: string): Promise<void> {
  const place = await baseChoiceAt(worktreePath);

  if ("file" in place) {
    await rm(place.file, { force: true });
  } else if (place.variable !== null) {
    await writeConfig(worktreePath, ["--unset-all", place.variable]);
  }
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
  if (identity.token === null ? identity.worksOnBase : identity.repo) {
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
  branch: string | null;
  choseBase: boolean;
  root: string;
  token: string | null;
}

/** The branch of the worktree at `root`, by what is in the HEAD file of its admin dir. */
async function branchOfHead(head: string, adminDir: string, root: string): Promise<string | null> {
  if (head === "ref: refs/heads/.invalid") {
    // With reftable that is always in the file, and only git can read the real one.
    return await gitLocation(root).then(
      ({ branch }) => branch,
      () => null
    );
  }

  return head.startsWith("ref: ") ? branchOfRef(head.slice("ref: ".length)) : await rebasingBranch(adminDir);
}

/**
 * The repo's live linked worktrees, read straight from `<common>/worktrees/*` without
 * spawning git per worktree, unless the repo has reftable. A worktree whose directory is gone (prunable) does not
 * count, so its database reads as an orphan before `git worktree prune` runs.
 */
async function scanLiveWorktrees(repoDir: string): Promise<LiveWorktree[]> {
  let commonDir: string;

  try {
    commonDir = (await gitLocation(repoDir)).commonDir;
  } catch {
    // oxlint-disable-next-line branchkit/no-error-as-empty -- a listing: worktree-records.ts decides what is dropped
    return [];
  }

  const adminRoot = join(commonDir, "worktrees");
  let entries: string[];

  try {
    entries = await readdir(adminRoot);
  } catch {
    // oxlint-disable-next-line branchkit/no-error-as-empty -- a listing: worktree-records.ts decides what is dropped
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

      const root = dirname(gitdir);

      return {
        branch: await branchOfHead(head, adminDir, root),
        choseBase: existsSync(join(adminDir, BASE_CHOICE_FILE)),
        root,
        token: await readToken(join(adminDir, WORKTREE_TOKEN_FILE)),
      };
    })
  );

  return found.filter((worktree): worktree is LiveWorktree => worktree !== null);
}

/** What the clone's git config has on branches, as git prints it: `<variable>\n<value>\0` for each. */
async function readBranchVariables(repoDir: string): Promise<string> {
  const keys = String.raw`^branch\..*\.(${BRANCH_ID_KEY}|${BRANCH_DB_KEY}|${BRANCH_BASE_KEY})$`;

  try {
    return (await execGit(["-C", repoDir, "config", "--local", "--null", "--get-regexp", keys])).stdout;
  } catch (error) {
    // How git says that there are none.
    if ((error as { code?: unknown }).code === 1) {
      return "";
    }

    throw error;
  }
}

/** The records in the clone's git config, by branch: also of branches that are gone. Throws when it can't be read. */
async function readAllBranchRecords(repoDir: string, knownCommonDir?: string): Promise<Map<string, BranchRecord>> {
  const [commonDir, stdout] = await Promise.all([knownCommonDir ?? readCommonDir(repoDir), readBranchVariables(repoDir)]);

  const clone = await realpath(commonDir);
  const records = new Map<string, BranchRecord>();

  for (const entry of stdout.split("\0").slice(0, -1)) {
    const [key = "", value = ""] = entry.split("\n");
    const variable = key.slice(key.lastIndexOf(".") + 1);
    const branch = key.slice("branch.".length, -`.${variable}`.length);
    const record = records.get(branch) ?? NO_RECORD;

    if (variable === BRANCH_DB_KEY) {
      const [dbName = null, recordedAs = null] = value.split(" ");

      records.set(branch, { ...record, dbName, recordedAs });
    } else if (variable === BRANCH_BASE_KEY) {
      records.set(branch, { ...record, choseBase: true });
    } else if (isBranchId(value)) {
      records.set(branch, { ...record, ids: [...record.ids, `${value}@${clone}`] });
    }
  }

  return records;
}

/** {@link readAllBranchRecords}, none when it can't be read. */
const readBranchRecords = (repoDir: string, knownCommonDir?: string): Promise<Map<string, BranchRecord>> =>
  // oxlint-disable-next-line branchkit/no-error-as-empty -- a listing: worktree-records.ts decides what is dropped
  readAllBranchRecords(repoDir, knownCommonDir).catch(() => new Map());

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

/** The repo's local branches with what the config has on them, and all `records` in that. Throws when git can't say. */
export async function readBranches(repoDir: string): Promise<{ localBranches: LocalBranches; records: LocalBranches }> {
  const [{ stdout }, records] = await Promise.all([
    execGit(["-C", repoDir, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]),
    readAllBranchRecords(repoDir),
  ]);

  const names = stdout.split("\n").filter((line) => line !== "");

  return { localBranches: new Map(names.map((name) => [name, records.get(name) ?? NO_RECORD])), records };
}

/** The repo's local branches with what the config has on them. Throws when git can't say. */
export const readLocalBranches = async (repoDir: string): Promise<LocalBranches> => (await readBranches(repoDir)).localBranches;

/** {@link readLocalBranches}, undefined when git can't say. */
export async function listLocalBranches(repoDir: string): Promise<LocalBranches | undefined> {
  return await readLocalBranches(repoDir).catch(() => undefined);
}

/** How long to wait for another process that writes to the config. A lock can also be left behind, and then this delays every command. */
const CONFIG_WAIT_MS = 1000;

/** Change the clone's git config with these arguments of `git config --local`. False when it can't be written (a sandboxed agent). */
export async function writeConfig(repoDir: string, args: string[]): Promise<boolean> {
  const deadline = Date.now() + CONFIG_WAIT_MS;

  while (Date.now() < deadline) {
    try {
      await execGit(["-C", repoDir, "config", "--local", ...args], { changes: true, env: { ...process.env, LC_ALL: "C" } });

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
export async function ensureBranchId(
  repoDir: string,
  branch: string,
  dbs: readonly DbWithMeta[],
  dbName: string
): Promise<string | undefined> {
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
    throw new CodedError(`could not record the database of ${branch} in the git config of ${repoDir}`, { code: "GIT_CONFIG" });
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
export async function settleBranchDb({ path, records }: WorktreeIdentityInfo, branch: string, dbName: string): Promise<void> {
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

/** A live worktree as `listWorktrees` gives it, with what Branchkit keeps for it. */
export interface LinkedWorktreeInfo extends WorktreeInfo {
  choseBase: boolean;
  token: string | null;
}

/** The repo's live worktrees, each with its token. */
export async function listWorktreesWithTokens(repoDir: string): Promise<LinkedWorktreeInfo[]> {
  const [worktrees, live] = await Promise.all([listWorktrees(repoDir), scanLiveWorktrees(repoDir)]);
  const byRoot = new Map(live.map((worktree) => [worktree.root, worktree] as const));
  const main = worktrees.find((worktree) => worktree.isMain);
  const primary = main && (await readWorktreeIdentity(main.path).catch(() => undefined));

  // Mid-rebase git lists a worktree as detached: it keeps its branch here, as in readWorktreeIdentity.
  return worktrees.map((worktree) => {
    const found = worktree.isMain ? primary : byRoot.get(worktree.path);
    const branch = (worktree.isMain ? found?.branch : null) ?? worktree.branch ?? found?.branch ?? null;

    return { ...worktree, branch, choseBase: found?.choseBase ?? false, token: found?.token ?? null };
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

/** All that this module wrote for a clone, also for branches that are gone. */
interface CloneRecords {
  /** Its id, and what is beside its worktrees. */
  files: string[];
  /** The variables of branches in the git config. */
  variables: string[];
}

export async function readCloneRecords(repoDir: string): Promise<CloneRecords> {
  const [commonDir, stdout] = await Promise.all([readCommonDir(repoDir), readBranchVariables(repoDir)]);
  const adminRoot = join(commonDir, "worktrees");
  const admins = existsSync(adminRoot) ? await readdir(adminRoot) : [];

  const files = [
    ...admins.flatMap((admin) => [WORKTREE_TOKEN_FILE, BASE_CHOICE_FILE].map((name) => join(adminRoot, admin, name))),
    join(commonDir, REPO_ID_FILE),
  ];

  const variables = stdout
    .split("\0")
    .slice(0, -1)
    .map((entry) => entry.split("\n")[0]);

  return { files: files.filter((file) => existsSync(file)), variables: [...new Set(variables)] };
}

/** Take {@link CloneRecords} out again: Branchkit is not used here any more. */
export async function forgetClone(repoDir: string, { files, variables }: CloneRecords): Promise<void> {
  for (const variable of variables) {
    if (!(await writeConfig(repoDir, ["--unset-all", variable]))) {
      throw new CodedError(`could not take ${variable} out of the git config of ${repoDir}`, { code: "GIT_CONFIG" });
    }
  }

  for (const file of files) {
    await rm(file, { force: true });
  }
}
