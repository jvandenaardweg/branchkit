/**
 * The git hook that points the env files of the primary checkout to the right database after a `git switch`. Git 2.54
 * and later run hooks from the git config beside the files of a hooks folder. Before that there is one file for each
 * hook, which can be somebody else's: then it is theirs to add the line to.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { CodedError, RefusalError } from "@branchkit/core/errors";
import { askGit } from "@branchkit/node/git";
import { writeConfig } from "@branchkit/node/worktree-link";

const NAME = "hook.branchkit";
const MARK = "branchkit hook post-checkout";
/**
 * Nothing to do when git only checked out files (0). The exit code of this hook becomes that of `git switch`. A git app
 * that is no shell's child has a shorter PATH: `more` is added to its end.
 */
const commandWith = (more: string): string => `[ "$3" = 0 ] || PATH="$PATH:$HOME/.local/bin"${more} ${MARK} "$@" || true`;
/**
 * For a hook file of the user's, which can be shared: nothing of this computer is in it, and it is silent for a colleague
 * without Branchkit. In a subshell, as the rest of that file has its own PATH.
 */
const SHARED_COMMAND = `(PATH="$PATH:$HOME/.local/bin"; [ "$3" = 0 ] || ! command -v branchkit >/dev/null || ${MARK} "$@" || true)`;

const shellQuoted = (text: string): string => `'${text.replaceAll("'", String.raw`'\''`)}'`;
/**
 * `branchkit` is started by the Node on PATH. Where version managers and Homebrew put it, only a shell's PATH leads. In a
 * one-file build this is the folder of that file.
 */
const ownCommand = (): string => commandWith(shellQuoted(`:${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin`));

/** Whether `text` is a hook file that `installHook` wrote, for any Node. */
const isOwnFile = (text: string): boolean =>
  /^#!\/bin\/sh\n\[ "\$3" = 0 \] \|\| PATH=.* branchkit hook post-checkout "\$@" \|\| true\n$/.test(text);

export const HOOK_HINT =
  "The env file does not follow yet when you switch branches: `branchkit hook install` adds a git hook that points it to the right database. Without that, run `branchkit new` or, on the main branch, `branchkit use-base` after each switch";

const readText = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");

/** Where git looks for hook files, and whether that is somebody else's folder: with Husky, one that it writes itself. */
async function hooksDir(repoDir: string): Promise<{ dir: string; isSet: boolean }> {
  const [dir, configured] = await Promise.all([
    askGit(repoDir, "rev-parse", "--path-format=absolute", "--git-path", "hooks"),
    askGit(repoDir, "config", "core.hooksPath"),
  ]);

  if (dir === null) {
    throw new RefusalError(`${repoDir} is not inside a git repository`, { code: "NO_REPOSITORY" });
  }

  return { dir, isSet: configured !== null };
}

/** Whether git runs hooks from its config: since 2.54. */
export function hasConfigHooks(version: string | null): boolean {
  const [major = 0, minor = 0] = (version?.match(/\d+/g) ?? []).map(Number);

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

/** Add the hook, or renew it when Node is somewhere else now, and say where. Refuses with the line to add by hand where it can't be added without changing somebody else's hook. */
export async function installHook(repoDir: string): Promise<string> {
  const command = ownCommand();
  const configured = await askGit(repoDir, "config", `${NAME}.command`);

  if (configured !== null && configured !== command) {
    if (!(await writeConfig(repoDir, ["--replace-all", `${NAME}.command`, command]))) {
      throw new CodedError(`could not write to the git config of ${repoDir}`, { code: "GIT_CONFIG" });
    }

    return "renewed the git hook";
  }

  if (await hasHook(repoDir)) {
    return "the git hook is there already";
  }

  if (hasConfigHooks(await askGit(repoDir, "version"))) {
    const isAdded =
      (await writeConfig(repoDir, [`${NAME}.command`, command])) && (await writeConfig(repoDir, [`${NAME}.event`, "post-checkout"]));

    if (!isAdded) {
      throw new CodedError(`could not write to the git config of ${repoDir}`, { code: "GIT_CONFIG" });
    }

    return "added a git hook to the config of this repository: when you switch branches, the env file leads to the right database";
  }

  const { dir, isSet } = await hooksDir(repoDir);
  const file = join(dir, "post-checkout");

  if (isSet || existsSync(file)) {
    throw new RefusalError(
      `this repository has its own git hooks in ${dir}, and before git 2.54 Branchkit can't add one beside them. Add this line to its post-checkout hook (with Husky the file .husky/post-checkout):\n  ${SHARED_COMMAND}`,
      { code: "GIT_HOOK" }
    );
  }

  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${command}\n`, { mode: 0o755 });

  return `added a git hook, ${file}: when you switch branches, the env file leads to the right database`;
}

/** Take out what `installHook` added. */
export async function removeHook(repoDir: string): Promise<string> {
  const isInConfig = await writeConfig(repoDir, ["--remove-section", NAME]);
  const file = join((await hooksDir(repoDir)).dir, "post-checkout");
  const isFile = isOwnFile(readText(file));

  if (isFile) {
    rmSync(file);
  }

  if (await hasHook(repoDir)) {
    throw new RefusalError(`the line with \`${MARK}\` was added to a hook file by hand: take it out there`, { code: "GIT_HOOK" });
  }

  return isInConfig || isFile ? "removed the git hook" : "there is no git hook to remove";
}
