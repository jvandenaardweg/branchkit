/**
 * The git hook that points the env files of the primary checkout to the right database after a `git switch`. Git 2.54
 * and later run hooks from the git config beside the files of a hooks folder. Before that there is one file for each
 * hook, which can be somebody else's: then it is theirs to add the line to.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { askGit } from "@branchkit/node/git";
import { writeConfig } from "@branchkit/node/worktree-link";

const NAME = "hook.branchkit";
const MARK = "branchkit hook post-checkout";
/**
 * Nothing to do when git only checked out files (0). The exit code of this hook becomes that of `git switch`. A git client
 * that is no shell's child has a shorter PATH.
 */
const COMMAND = `[ "$3" = 0 ] || PATH="$PATH:$HOME/.local/bin" ${MARK} "$@" || true`;
const FILE = `#!/bin/sh\n${COMMAND}\n`;

export const HOOK_HINT =
  "The env file does not follow yet when you switch branches: `branchkit hook install` adds a git hook that points it to the right database";

const readText = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");

/** Where git looks for hook files, and whether that is somebody else's folder: with Husky, one that it writes itself. */
async function hooksDir(repoDir: string): Promise<{ dir: string; isSet: boolean }> {
  const [dir, configured] = await Promise.all([
    askGit(repoDir, "rev-parse", "--path-format=absolute", "--git-path", "hooks"),
    askGit(repoDir, "config", "core.hooksPath"),
  ]);
  if (dir === null) {
    throw new RefusalError(`${repoDir} is not inside a git repository`);
  }
  return { dir, isSet: configured !== null };
}

/** Whether git runs hooks from its config: since 2.54. */
export function hasConfigHooks(version: string): boolean {
  const [major = 0, minor = 0] = (version.match(/\d+/g) ?? []).map(Number);
  return major > 2 || (major === 2 && minor >= 54);
}

/** Whether the hook is there: added by `installHook`, or by hand to a hook file, also Husky's one folder up. */
export async function hasHook(repoDir: string): Promise<boolean> {
  if ((await askGit(repoDir, "config", `${NAME}.command`)) !== null) {
    return true;
  }
  const { dir } = await hooksDir(repoDir);
  return [dir, dirname(dir)].some((folder) => readText(join(folder, "post-checkout")).includes(MARK));
}

/** Add the hook, and say where. Refuses with the line to add by hand where it can't be added without changing somebody else's hook. */
export async function installHook(repoDir: string): Promise<string> {
  if (await hasHook(repoDir)) {
    return "the git hook is there already";
  }
  if (hasConfigHooks((await askGit(repoDir, "version")) ?? "")) {
    const isAdded =
      (await writeConfig(repoDir, [`${NAME}.command`, COMMAND])) && (await writeConfig(repoDir, [`${NAME}.event`, "post-checkout"]));
    if (!isAdded) {
      throw new Error(`could not write to the git config of ${repoDir}`);
    }
    return "added a git hook to the config of this repository: when you switch branches, the env file leads to the right database";
  }
  const { dir, isSet } = await hooksDir(repoDir);
  const file = join(dir, "post-checkout");
  if (isSet || existsSync(file)) {
    throw new RefusalError(
      `this repository has its own git hooks in ${dir}, and before git 2.54 Branchkit can't add one beside them. Add this line to its post-checkout hook (with Husky the file .husky/post-checkout):\n  ${COMMAND}`
    );
  }
  writeFileSync(file, FILE, { mode: 0o755 });
  return `added a git hook, ${file}: when you switch branches, the env file leads to the right database`;
}

/** Take out what `installHook` added. */
export async function removeHook(repoDir: string): Promise<string> {
  const isInConfig = await writeConfig(repoDir, ["--remove-section", NAME]);
  const file = join((await hooksDir(repoDir)).dir, "post-checkout");
  const isFile = readText(file) === FILE;
  if (isFile) {
    rmSync(file);
  }
  if (await hasHook(repoDir)) {
    throw new RefusalError(`the line with \`${MARK}\` was added to a hook file by hand: take it out there`);
  }
  return isInConfig || isFile ? "removed the git hook" : "there is no git hook to remove";
}
