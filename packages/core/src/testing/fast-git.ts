import { dirname } from "node:path";

import { gitProgram } from "../git-program";

/**
 * Puts the git that `gitProgram` starts before Apple's slow `/usr/bin/git` on PATH, for the tests, which start plain `git`
 * thousands of times.
 */
export function skipGitStarter(): void {
  const git = gitProgram();

  if (git !== "git") {
    process.env.PATH = process.env.PATH?.split(":")
      .flatMap((entry) => (entry === "/usr/bin" ? [dirname(git), entry] : [entry]))
      .join(":");
  }
}
