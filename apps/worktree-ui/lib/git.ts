import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { WorktreeInfo } from "./types";

const execFileAsync = promisify(execFile);

/**
 * `git -C <dir>` prefix for the repository whose worktrees this tool manages.
 * Defaults to the repo the process runs in; set WORKTREE_REPO_DIR to point it at
 * another checkout (e.g. manage a different repo's worktrees from this install).
 */
function repoDirArgs(): string[] {
  const dir = process.env.WORKTREE_REPO_DIR;
  return dir ? ["-C", dir] : [];
}

/** Absolute path of the primary worktree of the managed repository. */
export async function getCurrentWorktreeRoot(): Promise<string> {
  const { stdout } = await execFileAsync("git", [...repoDirArgs(), "rev-parse", "--show-toplevel"]);
  return stdout.trim();
}

/**
 * Parse `git worktree list --porcelain` into structured entries. Works from any
 * worktree — git always reports the full set.
 */
export async function listWorktrees(): Promise<WorktreeInfo[]> {
  const { stdout } = await execFileAsync("git", [...repoDirArgs(), "worktree", "list", "--porcelain"]);
  const worktrees: WorktreeInfo[] = [];
  // `prunable` marks worktrees whose directory is gone (deleted without
  // `git worktree remove`); skip them so stale entries don't leak into the UI.
  let current: (Partial<WorktreeInfo> & { prunable?: boolean }) | null = null;

  const flush = () => {
    if (current?.path && !current.prunable) {
      // git lists the primary working tree first; everything else is a linked worktree.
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

export interface WorktreeGitInfo {
  ahead: number | null;
  behind: number | null;
  dirtyCount: number;
  lastCommitAt: number | null;
  lastCommitRelative: string | null;
  lastCommitSubject: string | null;
}

async function lastCommit(
  worktreePath: string
): Promise<Pick<WorktreeGitInfo, "lastCommitAt" | "lastCommitRelative" | "lastCommitSubject">> {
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

async function aheadBehind(worktreePath: string): Promise<Pick<WorktreeGitInfo, "ahead" | "behind">> {
  for (const base of ["main", "origin/main"]) {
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

/** Per-worktree git signals: recency, divergence from main, and uncommitted work. */
export async function getWorktreeGitInfo(worktreePath: string): Promise<WorktreeGitInfo> {
  const [commit, divergence, dirty] = await Promise.all([lastCommit(worktreePath), aheadBehind(worktreePath), dirtyCount(worktreePath)]);
  return { ...commit, ...divergence, dirtyCount: dirty };
}
