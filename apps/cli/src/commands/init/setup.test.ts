import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { nextStep } from "./init-view";
import { Setup } from "./setup";

describe("the next step at the end of the setup", () => {
  let tmp: string;
  const git = (...args: string[]): void => {
    execFileSync("git", ["-C", join(tmp, "repo"), "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "ignore" });
  };
  const next = async (dir: string): Promise<string> => {
    const setup = await Setup.open({ json: false, worktree: join(tmp, dir), yes: false }, {});
    return nextStep(await setup.newTarget());
  };

  beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "");
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-setup-")));
    execFileSync("git", ["init", "-q", "-b", "main", join(tmp, "repo")]);
    git("commit", "-q", "--allow-empty", "-m", "init");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmp, { force: true, recursive: true });
  });

  it("starts with a branch or a worktree on main, which keeps the base", async () => {
    expect(await next("repo")).toBe(
      "Next: start a branch (`git checkout -b <branch>`) or a worktree, then run `branchkit new` there to give it its own database"
    );
  });

  it("is `new` for the branch you are on", async () => {
    git("checkout", "-q", "-b", "new-prices");
    expect(await next("repo")).toBe("Next: run `branchkit new` to give new-prices its own database");
  });

  it("is `new` for the worktree you are in", async () => {
    git("worktree", "add", "-q", join(tmp, "other"), "-b", "other");
    expect(await next("other")).toBe("Next: run `branchkit new` to give this worktree its own database");
  });
});
