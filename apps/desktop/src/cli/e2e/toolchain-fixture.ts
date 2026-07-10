/**
 * Tier 2 support: stage one of the non-published fixture packages (tests/fixtures/*)
 * into a tmp git repo and run its REAL migration toolchain against the container.
 *
 * The fixture is copied (sans node_modules) so the toolchain + CLI never mutate the
 * committed fixture; its node_modules is symlinked in for bin + driver resolution. The
 * copy is then `git init`ed so the CLI's git-based resolution (getMainWorktreeRoot,
 * worktree add) works exactly as in a real project.
 */
import { execFileSync } from "node:child_process";
import { cpSync, symlinkSync } from "node:fs";
import { join, resolve, sep } from "node:path";

import { adoptRepo, type GitRepo } from "./git-fixture";

/** Repo-root of the pg-worktrees checkout (apps/desktop/src/cli/e2e → 5 levels up). */
function fixturesRoot(): string {
  return resolve(import.meta.dirname, "..", "..", "..", "..", "..", "tests", "fixtures");
}

export interface ToolchainRepo {
  repo: GitRepo;
  /** Run `<node_modules/.bin/bin> <args>` in the repo with DATABASE_URL set (the real toolchain). */
  runToolchain(bin: string, args: string[], databaseUrl: string): void;
}

/**
 * Copy `tests/fixtures/<fixtureName>` into `<parent>/<fixtureName>` (excluding
 * node_modules, which is symlinked back to the source), git-init it, and return a
 * handle that runs the fixture's toolchain binaries against a given database.
 */
export function stageFixture(fixtureName: string, parent: string): ToolchainRepo {
  const src = join(fixturesRoot(), fixtureName);
  const dest = join(parent, fixtureName);
  cpSync(src, dest, { recursive: true, filter: (p) => !p.split(sep).includes("node_modules") });
  // Symlink the installed deps so the copy's toolchain bins + drivers resolve.
  symlinkSync(join(src, "node_modules"), join(dest, "node_modules"));
  const repo = adoptRepo(dest);
  return {
    repo,
    runToolchain(bin, args, databaseUrl) {
      execFileSync(join(repo.root, "node_modules", ".bin", bin), args, {
        cwd: repo.root,
        env: { ...process.env, DATABASE_URL: databaseUrl },
        encoding: "utf8",
        stdio: "pipe",
      });
    },
  };
}
