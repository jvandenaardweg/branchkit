import { execFileSync } from "node:child_process";
import { dirname } from "node:path";

/**
 * On a Mac `/usr/bin/git` is not git: it looks up the one of Xcode and starts that, which takes longer than most git commands
 * themselves. This puts the real one before it on PATH, for the tests, which run git thousands of times. A git that already
 * comes before `/usr/bin` stays the one they use.
 */
export function skipGitStarter(): void {
  if (process.platform !== "darwin") {
    return;
  }
  try {
    const folder = dirname(execFileSync("xcrun", ["--find", "git"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
    process.env.PATH = process.env.PATH?.split(":")
      .flatMap((entry) => (entry === "/usr/bin" ? [folder, entry] : [entry]))
      .join(":");
  } catch {
    // Without the developer tools there is only a git from elsewhere.
  }
}
