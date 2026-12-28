/** How every git command of ours is run. */
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { gitEnv } from "@branchkit/core/git-env";
import { gitProgram } from "@branchkit/core/git-program";

const execFileAsync = promisify(execFile);

type Answer = Promise<{ stderr: string; stdout: string }>;

const answers = new AsyncLocalStorage<Map<string, Answer>>();

/**
 * `fn`, for which git answers the same question once: a listing asks some of them five times. Only for what reads, and shows
 * how things are at one moment. What `fn` learns elsewhere, such as which databases there are, it has to ask before git.
 */
export const askingGitOnce =
  <A extends unknown[], T>(fn: (...args: A) => Promise<T>): ((...args: A) => Promise<T>) =>
  (...args) =>
    answers.run(new Map(), () => fn(...args));

/** Far more than any answer: by itself Node stops a program after 1 MB, which the log of a large repository can have. */
const MAX_ANSWER = 1 << 28;

/** Run git with `args`, which name the folder, whatever repository the environment names. Whatever does more than answer has to say so. */
export async function execGit(args: string[], options?: { changes: true; env?: NodeJS.ProcessEnv; timeout?: number }): Answer {
  const { env, timeout } = options ?? {};
  const run = (): Answer => execFileAsync(gitProgram(env), args, { env: gitEnv(env), maxBuffer: MAX_ANSWER, timeout });
  const known = answers.getStore();

  if (known === undefined) {
    return run();
  }

  if (options?.changes) {
    return run().finally(() => known.clear());
  }

  const question = args.join("\0");
  const answer = known.get(question) ?? run();

  known.set(question, answer);

  return answer;
}
