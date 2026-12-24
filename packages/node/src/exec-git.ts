/** How every git command of ours is run. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { gitEnv } from "@branchkit/core/git-env";

const execFileAsync = promisify(execFile);

/** Run git with `args`, which name the folder, whatever repository the environment names. */
export const execGit = (
  args: string[],
  { env, timeout }: { env?: NodeJS.ProcessEnv; timeout?: number } = {}
): Promise<{ stderr: string; stdout: string }> => execFileAsync("git", args, { env: gitEnv(env), timeout });
