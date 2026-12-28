/** Which git is started for a command of our own. */
import { existsSync, readlinkSync } from "node:fs";
import { join } from "node:path";

const APPLE_FOLDER = "/usr/bin";

/** The developer tools in use, as `xcode-select` keeps them: in Xcode, or Apple's Command Line Tools. */
const APPLE_TOOLS = "/var/db/xcode_select_link";

/**
 * What to start for git. `/usr/bin/git` on a Mac looks up the real git before it starts it, which takes as long as most of our
 * questions, and a command asks dozens. So when `env` leads to that one, this is the git it would start, looked up each time:
 * a program that stays open sees it when the tools move. Any other git on the PATH is the user's choice.
 */
export const gitProgram = (env: NodeJS.ProcessEnv = process.env): string => {
  // `DEVELOPER_DIR` picks other tools, by rules that only Apple's git knows.
  if (process.platform !== "darwin" || env.DEVELOPER_DIR !== undefined) {
    return "git";
  }

  const folder = env.PATH?.split(":").find((entry) => entry === APPLE_FOLDER || existsSync(join(entry, "git")));

  if (folder !== APPLE_FOLDER) {
    return "git";
  }

  try {
    const real = join(readlinkSync(APPLE_TOOLS), "usr/bin/git");

    return existsSync(real) ? real : "git";
  } catch {
    // Nothing was picked with `xcode-select`: Apple's git finds the tools, or offers to install them.
    return "git";
  }
};
