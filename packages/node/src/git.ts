// CONSTRAINT: electron-free — bundled into the standalone CLI (src/cli). Importing
// "electron" here would break the shipped branchkit command (build-cli.mjs smoke-checks this).
import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import { CodedError, messageOf } from "@branchkit/core/errors";

import { execGit } from "./exec-git";

/**
 * A worktree git reports as prunable — its recorded directory no longer exists — i.e.
 * exactly what "Prune stale" (`git worktree prune`) removes. The preview shown in that
 * action's confirm dialog. Advisory only: prune re-checks prunability at run time.
 */
export interface StaleWorktree {
  /** Branch the missing worktree had checked out; null when it was detached. */
  branch: string | null;
  /** The recorded worktree path whose directory is gone. */
  path: string;
  /** Git's reason, e.g. "gitdir file points to non-existent location" (may be empty). */
  reason: string;
}

export interface WorktreeInfo {
  branch: string | null;
  head: string;
  isMain: boolean;
  path: string;
}

export interface WorktreeGitInfo {
  ahead: number | null;
  behind: number | null;
  dirtyCount: number;
  lastCommitAt: number | null;
  lastCommitSubject: string | null;
}

/** `git -C <repoDir>` prefix (all git ops target the managed repo, not the app's cwd). */
function repoArgs(repoDir: string): string[] {
  return ["-C", repoDir];
}

/** What git prints for `args` in `repoDir`, trimmed; null when it fails, which is also how it says that there is none. */
export async function askGit(repoDir: string, ...args: string[]): Promise<string | null> {
  const run = execGit([...repoArgs(repoDir), ...args]);

  return (await run.catch(() => null))?.stdout.trim() ?? null;
}

// ---------------------------------------------------------------------------
// Caches for repo-level lookups that rarely change. Both feed the 8s topology
// poll, where re-running them per tick is pure waste: the default branch ref and
// the ahead/behind base candidate are stable for the life of a checkout.
// ---------------------------------------------------------------------------

const GIT_CACHE_TTL_MS = 5 * 60_000;

/**
 * Deliberately much shorter than {@link GIT_CACHE_TTL_MS}: dirty state, the last
 * commit, and ahead/behind divergence are user-visible and change with normal work,
 * so up to ~30s of lag is the accepted tradeoff for not running a working-tree-sized
 * `git status` scan (plus a `git show` and a `rev-list` walk) per worktree on every
 * 8s poll tick.
 */
const WORKTREE_INFO_TTL_MS = 30_000;

interface CacheEntry<T> {
  at: number;
  value: T;
}

/** A value valid for one commit SHA (null: the ref is not there): overwritten when the ref moves, so old-SHA entries never accumulate. */
interface ShaCacheEntry<T> {
  sha: string | null;
  value: T;
}

/** Per worktreePath; negative (null) results are cached too — a repo without an origin/HEAD stays that way. */
const defaultBranchRefCache = new Map<string, CacheEntry<string | null>>();
/** Per repoDir origin remote URL; null (no origin / not a repo) is cached too. */
const originRemoteUrlCache = new Map<string, CacheEntry<string | null>>();
/** `worktreePath\0baseRef` -> the candidate ref that last won the fallback scan. */
const aheadBehindWinnerCache = new Map<string, CacheEntry<string>>();
/** `worktreePath\0baseRef` divergence counts, on the short {@link WORKTREE_INFO_TTL_MS}. */
const aheadBehindCache = new Map<string, CacheEntry<Pick<WorktreeGitInfo, "ahead" | "behind">>>();
/** `repoDir\0treePath` -> ls-tree basenames at one SHA (one entry per path — no per-commit growth). */
const treeCache = new Map<string, ShaCacheEntry<string[]>>();
/** `repoDir\0filePath` -> file content at one SHA (null = missing on the ref, cached too). */
const treeFileCache = new Map<string, ShaCacheEntry<string | null>>();
/** Per worktreePath uncommitted-change count, on the short {@link WORKTREE_INFO_TTL_MS}. */
const dirtyCountCache = new Map<string, CacheEntry<number>>();

/** Per worktreePath HEAD commit info, on the short {@link WORKTREE_INFO_TTL_MS}. */
const lastCommitCache = new Map<
  string,
  CacheEntry<Pick<WorktreeGitInfo, "lastCommitAt" | "lastCommitSubject">>
>();

/** Per repoDir FETCH_HEAD mtime, on the short {@link WORKTREE_INFO_TTL_MS} (a fetch can happen any time). */
const lastFetchAtCache = new Map<string, CacheEntry<number | null>>();

// Cache groups, each defined once. Worktree-keyed maps clear wholesale (a repo-level
// event cannot be mapped back to worktree paths); the repo-keyed lastFetchAt is
// invalidated per repoDir by the callers instead.
/** What a fetch can stale-date: the default-branch ref and ahead/behind counts. */
const FETCH_STALED_CACHES: ReadonlyArray<{ clear(): void }> = [
  defaultBranchRefCache,
  aheadBehindCache,
];

/** What any external git op (fetch, checkout, commit, branch move, worktree add/remove) can stale-date. */
const REPO_STATE_CACHES: ReadonlyArray<{ clear(): void }> = [
  ...FETCH_STALED_CACHES,
  aheadBehindWinnerCache,
  dirtyCountCache,
  lastCommitCache,
];

/** Every cache in this module (test hook). */
const ALL_GIT_CACHES: ReadonlyArray<{ clear(): void }> = [
  ...REPO_STATE_CACHES,
  originRemoteUrlCache,
  treeCache,
  treeFileCache,
  lastFetchAtCache,
];

function clearAll(caches: ReadonlyArray<{ clear(): void }>): void {
  for (const cache of caches) {
    cache.clear();
  }
}

function cacheGet<T>(
  map: Map<string, CacheEntry<T>>,
  key: string,
  ttlMs: number = GIT_CACHE_TTL_MS,
): CacheEntry<T> | undefined {
  const entry = map.get(key);

  if (entry && Date.now() - entry.at < ttlMs) {
    return entry;
  }

  map.delete(key);
}

/** Test hook. */
export function clearGitCaches(): void {
  clearAll(ALL_GIT_CACHES);
}

/**
 * Invalidate the caches an EXTERNAL git operation — observed by the desktop app's git
 * watcher, not performed by this process — can stale-date: fetch, checkout, commit,
 * branch move, worktree add/remove. Worktree-keyed maps clear wholesale (a gitdir event
 * cannot be mapped back to worktree paths); the repo-keyed lastFetchAt drops just this
 * repo. Left alone: SHA-keyed tree caches (self-invalidating), originRemoteUrl
 * (config-driven; the watcher ignores `config`), and in-flight fetch coalescing.
 */
export function invalidateRepoStateCaches(repoDir: string): void {
  clearAll(REPO_STATE_CACHES);
  lastFetchAtCache.delete(repoDir);
}

interface FetchOriginOptions {
  /**
   * Suppress every credential prompt (app/background use): `GIT_TERMINAL_PROMPT=0`,
   * `credential.interactive=false`, and ssh BatchMode when the user configured no ssh
   * command of their own. Omit for CLI use, where a TTY prompt is acceptable.
   */
  nonInteractive?: boolean;
  /** Kill the fetch after this many ms (bounds a hung ssh under a user-configured ssh command). */
  timeoutMs?: number;
}

/** What a fetch actually did: git's ref-update lines (e.g. `abc123..def456  main -> origin/main`); empty when origin had nothing new. */
export interface FetchOriginResult {
  refUpdates: string[];
}

/** Human one-liner for a fetch outcome — shared by the app's activity log and the CLI's `--fetch` note so the surfaces read identically. */
export function fetchOutcomeLabel({ refUpdates }: FetchOriginResult): string {
  return refUpdates.length === 0
    ? "origin fetched — already up to date"
    : `origin fetched — ${refUpdates.length} ref${refUpdates.length === 1 ? "" : "s"} updated`;
}

/** In-flight fetch per repoDir: concurrent callers (background timer, manual action, two projects sharing a repo) coalesce onto one `git fetch`. */
const inflightFetches = new Map<string, Promise<FetchOriginResult>>();

/**
 * Env for a non-interactive fetch. Only sets ssh BatchMode when the user has configured
 * no ssh command anywhere (`GIT_SSH_COMMAND`/`GIT_SSH` env or `core.sshCommand` git
 * config) — a user-configured command is never clobbered, so it may hang instead of
 * failing fast (callers bound that with {@link FetchOriginOptions.timeoutMs}).
 * Exported for unit tests.
 */
export function buildFetchEnv(
  base: NodeJS.ProcessEnv,
  userSshCommandConfigured: boolean,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, GIT_TERMINAL_PROMPT: "0" };

  if (!(userSshCommandConfigured || base.GIT_SSH_COMMAND || base.GIT_SSH)) {
    env.GIT_SSH_COMMAND = "ssh -oBatchMode=yes";
  }

  return env;
}

/**
 * `git fetch origin` (full fetch, no prune) for the managed repo, resolving with the
 * ref updates git reported so callers can surface the outcome. Rejects with git's
 * stderr in the message. On success, invalidates the caches a fetch can stale-date:
 * this repo's {@link lastFetchAt} plus the default-branch-ref and ahead/behind caches
 * (worktree-keyed, so cleared wholesale). SHA-keyed tree caches self-invalidate when
 * refs move and are left alone.
 *
 * Not `async` so coalesced callers get the identical promise back.
 */
export function fetchOrigin(
  repoDir: string,
  opts: FetchOriginOptions = {},
): Promise<FetchOriginResult> {
  const inflight = inflightFetches.get(repoDir);

  if (inflight) {
    return inflight;
  }

  const run = runFetchOrigin(repoDir, opts).finally(() => {
    inflightFetches.delete(repoDir);
  });

  inflightFetches.set(repoDir, run);

  return run;
}

async function runFetchOrigin(
  repoDir: string,
  opts: FetchOriginOptions,
): Promise<FetchOriginResult> {
  const args = [...repoArgs(repoDir)];
  const options: NonNullable<Parameters<typeof execGit>[1]> = { changes: true };

  if (opts.nonInteractive) {
    args.push("-c", "credential.interactive=false");

    options.env = buildFetchEnv(
      process.env,
      Boolean(await askGit(repoDir, "config", "--get", "core.sshCommand")),
    );
  }

  args.push("fetch", "origin");

  if (opts.timeoutMs !== undefined) {
    options.timeout = opts.timeoutMs;
  }

  let fetchOutput: string;

  try {
    fetchOutput = (await execGit(args, options)).stderr;
  } catch (error) {
    // Git says nothing when the timeout ended it.
    const detail = (error as { stderr: string }).stderr.trim() || messageOf(error);

    throw new CodedError(`git fetch origin failed: ${detail}`, { cause: error, code: "FAILED" });
  }

  lastFetchAtCache.delete(repoDir);
  clearAll(FETCH_STALED_CACHES);

  // Git reports the fetch summary on stderr: a "From <url>" header plus one
  // "<old>..<new>  <from> -> <to>" line per moved ref — keep only the ref lines.
  return {
    refUpdates: fetchOutput
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes(" -> ")),
  };
}

/**
 * Absolute path of the repo's SHARED git directory (`git rev-parse --git-common-dir`,
 * resolved against repoDir — git may print a relative ".git"), or null when repoDir
 * isn't a git repo. Works from a linked worktree too, whose private gitdir is
 * `<common>/worktrees/<name>`. Uncached: one cheap rev-parse, and callers arm
 * long-lived watchers from the result.
 */
export async function gitCommonDir(repoDir: string): Promise<string | null> {
  return await readCommonDir(repoDir).catch(() => null);
}

/** {@link gitCommonDir}, which throws when `repoDir` isn't in a repo. */
export async function readCommonDir(repoDir: string): Promise<string> {
  const { stdout } = await execGit([...repoArgs(repoDir), "rev-parse", "--git-common-dir"]);

  return resolve(repoDir, stdout.trim());
}

/**
 * When the repo last fetched from any remote (FETCH_HEAD mtime, epoch ms), or null
 * when it never fetched / isn't a repo. Remote-tracking refs are only as fresh as
 * this — surfaces comparing against origin pair the result with this timestamp.
 */
export async function lastFetchAt(repoDir: string): Promise<number | null> {
  const cached = cacheGet(lastFetchAtCache, repoDir, WORKTREE_INFO_TTL_MS);

  if (cached) {
    return cached.value;
  }

  let value: number | null = null;
  const commonDir = await gitCommonDir(repoDir);

  if (commonDir !== null) {
    // The refs are shared, but a fetch in a linked worktree writes the FETCH_HEAD of that one.
    const linked = join(commonDir, "worktrees");
    // oxlint-disable-next-line branchkit/no-error-as-empty -- the folder is only there once a worktree was made
    const names = await readdir(linked).catch(() => []);

    for (const gitDir of [commonDir, ...names.map((name) => join(linked, name))]) {
      const fetched = await stat(join(gitDir, "FETCH_HEAD")).catch(() => null);

      value = fetched === null ? value : Math.max(value ?? 0, Math.floor(fetched.mtimeMs));
    }
  }

  lastFetchAtCache.set(repoDir, { at: Date.now(), value });

  return value;
}

/** The repo's `origin` remote URL, if configured; cached (it rarely changes). */
export async function originRemoteUrl(repoDir: string): Promise<string | null> {
  const cached = cacheGet(originRemoteUrlCache, repoDir);

  if (cached) {
    return cached.value;
  }

  const value = await askGit(repoDir, "remote", "get-url", "origin");

  originRemoteUrlCache.set(repoDir, { at: Date.now(), value });

  return value;
}

/**
 * A browsable https URL for a git remote: the SCP (`git@host:owner/repo`) and
 * ssh/git schemes are rewritten to `https://host/owner/repo`, a trailing `.git` is
 * stripped, and anything already http(s) is returned trimmed. Falls back to the raw
 * URL when it can't be normalized. For the "external git URL" shown in project settings.
 */
export function toExternalGitUrl(remoteUrl: string): string {
  const url = remoteUrl.trim();
  const scp = url.match(/^[^@\s]+@([^:/\s]+):(.+)$/);

  if (scp) {
    return `https://${scp[1]}/${scp[2].replace(/\.git$/, "")}`;
  }

  const ssh = url.match(/^(?:ssh|git):\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/);

  if (ssh) {
    return `https://${ssh[1]}/${ssh[2].replace(/\.git$/, "")}`;
  }

  if (/^https?:\/\//i.test(url)) {
    return url.replace(/\.git$/, "");
  }

  return url;
}

/**
 * The GitHub org/user login from a remote URL, or null when it isn't a github.com
 * remote. Handles the SCP-style (`git@github.com:owner/repo.git`), https, and ssh
 * forms; the login is validated against GitHub's charset so a garbage owner can't
 * be interpolated into an avatar URL downstream.
 */
export function parseGithubOwner(remoteUrl: string): string | null {
  const match = remoteUrl.trim().match(/github\.com[/:]([^/]+)\/[^/]+?(?:\.git)?\/?$/i);
  const owner = match?.[1];

  return owner && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(owner) ? owner : null;
}

/** Convenience: the GitHub owner for a repo's origin remote, or null. */
export async function githubOwner(repoDir: string): Promise<string | null> {
  const url = await originRemoteUrl(repoDir);

  return url ? parseGithubOwner(url) : null;
}

/** The folder of the primary worktree that git lists as `path`. For a submodule that is its git dir, which knows the folder; a bare repository has none. */
async function primaryFolder(path: string): Promise<string> {
  const isGitDir = existsSync(join(path, "HEAD"));

  return (isGitDir ? await askGit(path, "rev-parse", "--show-toplevel") : null) ?? path;
}

/** Absolute path of the primary worktree of the managed repository. */
export async function getMainWorktreeRoot(repoDir: string): Promise<string> {
  const [primary] = await readPorcelainWorktrees(repoDir);

  return primary.path;
}

/** One `git worktree list --porcelain` record, prunable ones included. */
export interface PorcelainWorktree {
  branch: string | null;
  head: string;
  path: string;
  prunable: boolean;
  /** Git's prunable reason (empty when not prunable or git gave none). */
  reason: string;
}

/** The worktree records in what `git worktree list --porcelain` prints, in git's order (primary first). */
export function parsePorcelainWorktrees(stdout: string): PorcelainWorktree[] {
  const records: PorcelainWorktree[] = [];
  let current: PorcelainWorktree | null = null;

  const flush = () => {
    if (current) {
      records.push(current);
    }

    current = null;
  };

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();

    if (line.startsWith("worktree ")) {
      current = {
        branch: null,
        head: "",
        path: line.slice("worktree ".length),
        prunable: false,
        reason: "",
      };
    } else if (line.startsWith("HEAD ") && current) {
      current.head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch ") && current) {
      current.branch = line.slice("branch ".length).replace("refs/heads/", "");
    } else if (line.startsWith("prunable") && current) {
      current.prunable = true;
      current.reason = line.slice("prunable".length).trim();
    } else if (line === "" && current) {
      flush();
    }
  }

  flush();

  return records;
}

/** Every worktree record `git worktree list --porcelain` reports, in git's order (primary first). */
export async function readPorcelainWorktrees(repoDir: string): Promise<PorcelainWorktree[]> {
  const { stdout } = await execGit([...repoArgs(repoDir), "worktree", "list", "--porcelain"]);
  const records = parsePorcelainWorktrees(stdout);
  // There is always a primary one: outside a repository git fails.
  const [primary] = records;

  primary.path = await primaryFolder(primary.path);

  return records;
}

/** Parse `git worktree list --porcelain` into structured entries (prunable ones skipped). */
export async function listWorktrees(repoDir: string): Promise<WorktreeInfo[]> {
  const records = await readPorcelainWorktrees(repoDir);

  return records
    .filter((record) => record.path && !record.prunable)
    .map((record, i) => ({
      branch: record.branch,
      head: record.head,
      isMain: i === 0,
      path: record.path,
    }));
}

async function lastCommit(
  worktreePath: string,
): Promise<Pick<WorktreeGitInfo, "lastCommitAt" | "lastCommitSubject">> {
  const cached = cacheGet(lastCommitCache, worktreePath, WORKTREE_INFO_TTL_MS);

  if (cached) {
    return cached.value;
  }

  let value: Pick<WorktreeGitInfo, "lastCommitAt" | "lastCommitSubject">;

  try {
    const { stdout } = await execGit([
      "-C",
      worktreePath,
      "show",
      "-s",
      "--format=%ct%x00%s",
      "HEAD",
    ]);

    const [timestamp, subject] = stdout.trim().split("\0");

    value = { lastCommitAt: Number(timestamp), lastCommitSubject: subject || null };
  } catch {
    value = { lastCommitAt: null, lastCommitSubject: null };
  }

  lastCommitCache.set(worktreePath, { at: Date.now(), value });

  return value;
}

/**
 * The repo's configured default branch (e.g. "origin/develop"), if resolvable.
 * `refs/remotes/origin/HEAD` is repo-level, so callers resolve it once and pass it
 * to {@link getWorktreeGitInfo} instead of re-running this per worktree.
 */
export async function defaultBranchRef(worktreePath: string): Promise<string | null> {
  const cached = cacheGet(defaultBranchRefCache, worktreePath);

  if (cached) {
    return cached.value;
  }

  const ref = await askGit(worktreePath, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD");
  const value = ref && ref.replace("refs/remotes/", "");

  defaultBranchRefCache.set(worktreePath, { at: Date.now(), value });

  return value;
}

/**
 * The branch whose work the base database has, and the ref with it: origin's default one, else the HEAD of a bare
 * repository or the name this machine or git itself gives a first branch. Null when there is no telling.
 */
export async function findMainBranch(
  repoDir: string,
): Promise<{ name: string; ref: string } | null> {
  const isThere = async (ref: string): Promise<boolean> =>
    (await resolveRefSha(repoDir, ref)) !== null;

  const origin = await defaultBranchRef(repoDir);

  if (origin !== null) {
    const name = origin.replace(/^origin\//, "");
    const ref = `refs/heads/${name}`;

    return { name, ref: (await isThere(ref)) ? ref : origin };
  }

  const [isBare, head, configured] = await Promise.all([
    askGit(repoDir, "rev-parse", "--is-bare-repository"),
    getBranchForPath(repoDir).catch(() => null),
    askGit(repoDir, "config", "init.defaultBranch"),
  ]);

  for (const name of [isBare === "true" ? head : null, configured, "main", "master"]) {
    const ref = `refs/heads/${name}`;

    if (name && (await isThere(ref))) {
      return { name, ref };
    }
  }

  return null;
}

/**
 * Resolved commit SHA of `ref`, or null when it doesn't resolve. Deliberately uncached:
 * this IS the change detector for the ref-tree caches below — one cheap rev-parse per
 * poll tick replaces an ls-tree/show whose output only changes when the ref moves.
 */
const resolveRefSha = (repoDir: string, ref: string): Promise<string | null> =>
  askGit(repoDir, "rev-parse", "--verify", `${ref}^{commit}`);

/**
 * List directory entry basenames inside `treePath` on a specific git ref, without
 * requiring that ref to be checked out. Used to read migration directories from the
 * default branch regardless of what the working tree has checked out. Cached per
 * resolved commit SHA (a tree at a SHA is immutable).
 *
 * `git ls-tree --name-only` emits full repo-relative paths (e.g.
 * `prisma/migrations/2024…_init`), so entries are reduced to their basename to match
 * the applied/on-disk migration names callers compare against. Without `-z` it quotes
 * the ones with other letters than ASCII, which then match nothing. A non-existent path
 * yields empty output with a zero exit (no throw); a genuine git failure (bad ref,
 * repo lock, corrupt index) throws and is logged rather than silently masked.
 */
async function listTree(
  repoDir: string,
  ref: string,
  treePath: string,
  ...options: string[]
): Promise<string[]> {
  const sha = await resolveRefSha(repoDir, ref);
  const key = [repoDir, treePath, ...options].join("\0");
  const cached = treeCache.get(key);

  if (cached?.sha === sha) {
    return cached.value;
  }

  try {
    const path = treePath.endsWith("/") ? treePath : `${treePath}/`;

    const { stdout } = await execGit([
      ...repoArgs(repoDir),
      "ls-tree",
      "-z",
      "--name-only",
      ...options,
      "--end-of-options",
      ref,
      "--",
      path,
    ]);

    const entries = stdout
      .split("\0")
      .filter(Boolean)
      .map((entry) => basename(entry));

    treeCache.set(key, { sha, value: entries });

    return entries;
  } catch (error) {
    console.error(`git ls-tree failed for ${ref}:${treePath}:`, messageOf(error));

    // oxlint-disable-next-line branchkit/no-error-as-empty -- it says so, and no migration counts as merged then
    return [];
  }
}

/** The directories in `treePath` on a git ref. See {@link listTree}. */
export const listTreeDirectories = (
  repoDir: string,
  ref: string,
  treePath: string,
): Promise<string[]> => listTree(repoDir, ref, treePath, "-d");

/** The files and directories in `treePath` on a git ref. See {@link listTree}. */
export const listTreeEntries = (
  repoDir: string,
  ref: string,
  treePath: string,
): Promise<string[]> => listTree(repoDir, ref, treePath);

/**
 * Read a file's content at a specific git ref, without requiring that ref to be checked
 * out. Used by hash-based migration adapters to read a committed migration journal.
 * A missing path on the ref is an expected case (not every ref has every file), so —
 * unlike {@link listTreeDirectories} — this returns null on ANY error without logging.
 * Cached per resolved commit SHA like {@link listTreeDirectories} (missing-path nulls
 * included — a path absent at a SHA stays absent).
 */
export async function readTreeFile(
  repoDir: string,
  ref: string,
  filePath: string,
): Promise<string | null> {
  const sha = await resolveRefSha(repoDir, ref);
  const key = `${repoDir}\0${filePath}`;
  const cached = treeFileCache.get(key);

  if (cached?.sha === sha) {
    return cached.value;
  }

  let value: string | null;

  try {
    const { stdout } = await execGit([...repoArgs(repoDir), "show", `${ref}:${filePath}`]);

    value = stdout;
  } catch {
    value = null;
  }

  treeFileCache.set(key, { sha, value });

  return value;
}

async function revListCounts(
  worktreePath: string,
  base: string,
): Promise<Pick<WorktreeGitInfo, "ahead" | "behind">> {
  const { stdout } = await execGit([
    "-C",
    worktreePath,
    "rev-list",
    "--left-right",
    "--count",
    `${base}...HEAD`,
  ]);

  const [behind, ahead] = stdout.split("\t").map(Number);

  return { ahead, behind };
}

async function aheadBehind(
  worktreePath: string,
  baseRef: string | null,
): Promise<Pick<WorktreeGitInfo, "ahead" | "behind">> {
  // Counts ride the short worktree-info TTL (like dirtyCount/lastCommit): a rev-list
  // walk per worktree per 8s tick is steady background CPU for a signal that only
  // changes when someone commits or fetches — ≤30s of lag is the accepted tradeoff,
  // and it moves in step with lastCommit which shares the same TTL.
  const cacheKey = `${worktreePath}\0${baseRef ?? ""}`;
  const cached = cacheGet(aheadBehindCache, cacheKey, WORKTREE_INFO_TTL_MS);

  if (cached) {
    return cached.value;
  }

  const counts = await computeAheadBehind(worktreePath, baseRef, cacheKey);

  aheadBehindCache.set(cacheKey, { at: Date.now(), value: counts });

  return counts;
}

async function computeAheadBehind(
  worktreePath: string,
  baseRef: string | null,
  cacheKey: string,
): Promise<Pick<WorktreeGitInfo, "ahead" | "behind">> {
  // The winning candidate is cached separately (which ref exists doesn't change tick
  // to tick). If the cached winner starts failing (ref deleted), fall through to the
  // full loop.
  const winner = cacheGet(aheadBehindWinnerCache, cacheKey);

  if (winner) {
    try {
      return await revListCounts(worktreePath, winner.value);
    } catch {
      aheadBehindWinnerCache.delete(cacheKey);
    }
  }

  // Prefer the repo's actual default branch so non-main/master mainlines (develop,
  // trunk, …) still get a divergence count; fall back to the common names.
  const candidates = [
    ...new Set(
      [baseRef, "main", "origin/main", "master", "origin/master"].filter(Boolean) as string[],
    ),
  ];

  for (const base of candidates) {
    try {
      const counts = await revListCounts(worktreePath, base);

      aheadBehindWinnerCache.set(cacheKey, { at: Date.now(), value: base });

      return counts;
    } catch {
      // try next base ref
    }
  }

  return { ahead: null, behind: null };
}

async function dirtyCount(worktreePath: string): Promise<number> {
  const cached = cacheGet(dirtyCountCache, worktreePath, WORKTREE_INFO_TTL_MS);

  if (cached) {
    return cached.value;
  }

  let value: number;

  try {
    // --no-optional-locks: the 8s poll must not write .git/index.lock (or contend with
    // the user's own git commands). Git-level flag, so it must precede the subcommand.
    const { stdout } = await execGit([
      "-C",
      worktreePath,
      "--no-optional-locks",
      "status",
      "--porcelain",
    ]);

    value = stdout.split("\n").filter((line) => line.trim()).length;
  } catch {
    value = 0;
  }

  dirtyCountCache.set(worktreePath, { at: Date.now(), value });

  return value;
}

/**
 * Per-worktree git signals: recency, divergence from main, and uncommitted work.
 * `baseRef` is the repo's default branch from {@link defaultBranchRef} (null falls
 * back to the common main/master names).
 */
export async function getWorktreeGitInfo(
  worktreePath: string,
  baseRef: string | null = null,
): Promise<WorktreeGitInfo> {
  const [commit, divergence, dirty] = await Promise.all([
    lastCommit(worktreePath),
    aheadBehind(worktreePath, baseRef),
    dirtyCount(worktreePath),
  ]);

  return { ...commit, ...divergence, dirtyCount: dirty };
}

/** Current branch of an arbitrary worktree directory; null when HEAD is detached (like {@link WorktreeInfo.branch}). */
export async function getBranchForPath(worktreePath: string): Promise<string | null> {
  // Not `rev-parse --abbrev-ref`: that prints `heads/<name>` when a tag has the same name, and fails on a branch without commits.
  const { stdout } = await execGit(["-C", worktreePath, "branch", "--show-current"]);

  return stdout.trim() || null;
}

/** Prune git's records for worktrees whose directory no longer exists. */
export async function pruneWorktrees(repoDir: string): Promise<string[]> {
  const { stderr, stdout } = await execGit(
    [...repoArgs(repoDir), "worktree", "prune", "--verbose"],
    { changes: true },
  );

  // Newer versions of git say it on stderr, older ones on stdout.
  return `${stdout}${stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * The worktrees {@link pruneWorktrees} would remove: git's prunable entries, whose gitdir
 * points at a directory that no longer exists. Reads the same porcelain as
 * {@link listWorktrees} but keeps only the prunable ones (which listWorktrees drops), so
 * the UI can preview the removal before confirming. `git worktree prune` applies the same
 * prunability check, so this list is what the prune actually deletes.
 */
export async function listStaleWorktrees(repoDir: string): Promise<StaleWorktree[]> {
  const records = await readPorcelainWorktrees(repoDir);

  return records
    .filter((record) => record.prunable)
    .map(({ branch, path, reason }) => ({ branch, path, reason }));
}
