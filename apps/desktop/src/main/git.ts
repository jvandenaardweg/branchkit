import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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
  lastCommitRelative: string | null;
  lastCommitSubject: string | null;
}

/** `git -C <repoDir>` prefix (all git ops target the managed repo, not the app's cwd). */
function repoArgs(repoDir: string): string[] {
  return ["-C", repoDir];
}

/** Absolute path of the primary worktree of the managed repository. */
export async function getMainWorktreeRoot(repoDir: string): Promise<string> {
  const { stdout } = await execFileAsync("git", [...repoArgs(repoDir), "worktree", "list", "--porcelain"]);
  const first = stdout.split("\n").find((line) => line.startsWith("worktree "));
  if (first) {
    return first.slice("worktree ".length).trim();
  }
  const top = await execFileAsync("git", [...repoArgs(repoDir), "rev-parse", "--show-toplevel"]);
  return top.stdout.trim();
}

/** Parse `git worktree list --porcelain` into structured entries (prunable ones skipped). */
export async function listWorktrees(repoDir: string): Promise<WorktreeInfo[]> {
  const { stdout } = await execFileAsync("git", [...repoArgs(repoDir), "worktree", "list", "--porcelain"]);
  const worktrees: WorktreeInfo[] = [];
  let current: (Partial<WorktreeInfo> & { prunable?: boolean }) | null = null;

  const flush = () => {
    if (current?.path && !current.prunable) {
      worktrees.push({ branch: current.branch ?? null, head: current.head ?? "", isMain: worktrees.length === 0, path: current.path });
    }
    current = null;
  };

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("worktree ")) {
      current = { branch: null, head: "", path: line.slice("worktree ".length) };
    } else if (line.startsWith("HEAD ") && current) {
      current.head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch ") && current) {
      current.branch = line.slice("branch ".length).replace("refs/heads/", "");
    } else if (line === "detached" && current) {
      current.branch = null;
    } else if (line.startsWith("prunable") && current) {
      current.prunable = true;
    } else if (line === "" && current) {
      flush();
    }
  }
  flush();
  return worktrees;
}

async function lastCommit(worktreePath: string): Promise<Pick<WorktreeGitInfo, "lastCommitAt" | "lastCommitRelative" | "lastCommitSubject">> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", worktreePath, "show", "-s", "--format=%ct%x00%cr%x00%s", "HEAD"]);
    const [timestamp, relative, subject] = stdout.trim().split("\0");
    return {
      lastCommitAt: timestamp ? Number(timestamp) : null,
      lastCommitRelative: relative || null,
      lastCommitSubject: subject || null,
    };
  } catch {
    return { lastCommitAt: null, lastCommitRelative: null, lastCommitSubject: null };
  }
}

/**
 * The repo's configured default branch (e.g. "origin/develop"), if resolvable.
 * `refs/remotes/origin/HEAD` is repo-level, so callers resolve it once and pass it
 * to {@link getWorktreeGitInfo} instead of re-running this per worktree.
 */
export async function defaultBranchRef(worktreePath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", worktreePath, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
    return stdout.trim().replace("refs/remotes/", "") || null;
  } catch {
    return null;
  }
}

async function aheadBehind(worktreePath: string, baseRef: string | null): Promise<Pick<WorktreeGitInfo, "ahead" | "behind">> {
  // Prefer the repo's actual default branch so non-main/master mainlines (develop,
  // trunk, …) still get a divergence count; fall back to the common names.
  const candidates = [...new Set([baseRef, "main", "origin/main", "master", "origin/master"].filter(Boolean) as string[])];
  for (const base of candidates) {
    try {
      const { stdout } = await execFileAsync("git", ["-C", worktreePath, "rev-list", "--left-right", "--count", `${base}...HEAD`]);
      const [behind, ahead] = stdout.trim().split(/\s+/).map(Number);
      return { ahead: Number.isNaN(ahead) ? null : ahead, behind: Number.isNaN(behind) ? null : behind };
    } catch {
      // try next base ref
    }
  }
  return { ahead: null, behind: null };
}

async function dirtyCount(worktreePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", worktreePath, "status", "--porcelain"]);
    return stdout.split("\n").filter((line) => line.trim()).length;
  } catch {
    return 0;
  }
}

/**
 * Per-worktree git signals: recency, divergence from main, and uncommitted work.
 * `baseRef` is the repo's default branch from {@link defaultBranchRef} (null falls
 * back to the common main/master names).
 */
export async function getWorktreeGitInfo(worktreePath: string, baseRef: string | null = null): Promise<WorktreeGitInfo> {
  const [commit, divergence, dirty] = await Promise.all([lastCommit(worktreePath), aheadBehind(worktreePath, baseRef), dirtyCount(worktreePath)]);
  return { ...commit, ...divergence, dirtyCount: dirty };
}

/** Current branch of an arbitrary worktree directory. */
export async function getBranchForPath(worktreePath: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", worktreePath, "rev-parse", "--abbrev-ref", "HEAD"]);
  return stdout.trim();
}

/** Prune git's records for worktrees whose directory no longer exists. */
export async function pruneWorktrees(repoDir: string): Promise<string[]> {
  const { stdout } = await execFileAsync("git", [...repoArgs(repoDir), "worktree", "prune", "--verbose"]);
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
