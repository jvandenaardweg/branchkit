/**
 * Real git repositories + worktrees for the e2e suites — no git faking. A repo is
 * `git init`ed inside a caller-owned tmp parent (so worktrees add as siblings, the
 * layout `claude-create` expects), with a repo-local identity and an initial commit so
 * `rev-parse --abbrev-ref HEAD` resolves. All paths are realpath'd (git porcelain
 * prints realpaths, and macOS routes tmp through the `/var → /private/var` symlink), so
 * they compare equal to what `getMainWorktreeRoot`/`worktreeRecords` report.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

export interface GitRepo {
  /** Realpath'd main worktree root — matches `getMainWorktreeRoot`. */
  root: string;
  /** The realpath'd tmp parent; worktree siblings live directly under it. */
  parent: string;
  git(args: string[]): string;
  commitAll(message: string): void;
  /** `git worktree add -b <branch>` into a sibling dir; returns the realpath'd dir. */
  addWorktree(branch: string): string;
  /** `git worktree add --detach` into a sibling dir (HEAD, no branch); returns the realpath'd dir. */
  addDetachedWorktree(alias: string): string;
  /** rm -rf the worktree dir; `pruneRecord` also runs `git worktree prune`. */
  removeWorktree(dir: string, opts?: { pruneRecord?: boolean }): void;
}

/** A realpath'd `mkdtemp` parent the caller cleans up in afterEach. */
export function makeTmpParent(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "branchkit-e2e-")));
}

/** Remove a tmp parent tree (afterEach). */
export function rmTmp(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

function dirNameForBranch(branch: string): string {
  return branch.replace(/[^A-Za-z0-9]+/g, "-");
}

/** Wrap an already-`git init`ed directory in the GitRepo interface (paths realpath'd). */
function repoHandle(root: string): GitRepo {
  const git = (args: string[]): string => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  const realRoot = realpathSync(root);
  const realParent = realpathSync(dirname(root));
  const name = basename(root);

  return {
    root: realRoot,
    parent: realParent,
    git,
    commitAll(message: string) {
      git(["add", "-A"]);
      git(["commit", "-m", message]);
    },
    addWorktree(branch: string): string {
      const dir = join(realParent, `${name}-${dirNameForBranch(branch)}`);

      git(["worktree", "add", "-b", branch, dir]);

      return realpathSync(dir);
    },
    addDetachedWorktree(alias: string): string {
      const dir = join(realParent, `${name}-${dirNameForBranch(alias)}`);

      git(["worktree", "add", "--detach", dir]);

      return realpathSync(dir);
    },
    removeWorktree(dir: string, opts: { pruneRecord?: boolean } = {}) {
      rmSync(dir, { recursive: true, force: true });

      if (opts.pruneRecord) {
        git(["worktree", "prune"]);
      }
    },
  };
}

function initGit(dir: string): void {
  execFileSync("git", ["-C", dir, "init", "-b", "main"], { encoding: "utf8" });
  execFileSync("git", ["-C", dir, "config", "user.email", "e2e@example.com"]);
  execFileSync("git", ["-C", dir, "config", "user.name", "branchkit e2e"]);
  execFileSync("git", ["-C", dir, "config", "commit.gpgsign", "false"]);
}

export function createRepo(parent: string, name = "app"): GitRepo {
  const root = join(parent, name);

  mkdirSync(root, { recursive: true });
  initGit(root);
  // An initial commit so the repo has a resolvable HEAD (getBranchForPath, worktree add).
  writeFileSync(join(root, ".gitkeep"), "");
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "commit", "-m", "chore: init"]);

  return repoHandle(root);
}

/** Turn an existing, already-populated directory into a committed git repo (fixture copies). */
export function adoptRepo(dir: string): GitRepo {
  initGit(dir);
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  execFileSync("git", ["-C", dir, "add", "-A"]);
  execFileSync("git", ["-C", dir, "commit", "-m", "chore: fixture"]);

  return repoHandle(dir);
}
