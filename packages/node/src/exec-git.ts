/** How every git command of ours is run. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { gitEnv } from "@branchkit/core/git-env";
import { gitProgram } from "@branchkit/core/git-program";

const execFileAsync = promisify(execFile);

/** Run git with `args`, which name the folder, whatever repository the environment names. */
export const execGit = (
  args: string[],
  { env, timeout }: { env?: NodeJS.ProcessEnv; timeout?: number } = {}
): Promise<{ stderr: string; stdout: string }> => execFileAsync(gitProgram(env), args, { env: gitEnv(env), timeout });
