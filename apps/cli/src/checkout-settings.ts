/**
 * The settings that hold in a checkout, each with where it comes from: every command, the interactive view and `config` go
 * by these. What the project's own `branchkit.json` says wins over what is saved for this clone. `init` always saved an env
 * file and a variable, also when nobody chose them, so the other way round the project's file would do nothing.
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { dbNameFromConnectionString } from "@branchkit/core/worktree-naming";
import { askGit, findMainBranch } from "@branchkit/node/git";

import type { RepoPlace } from "./context";
import { detectEnvFile, isSafeFile } from "./env-refs";
import {
  DEFAULT_ENV_KEY,
  type EnvSettings,
  injectionFor,
  type MergeSettings,
  mergeSettingsBeside,
  parseProjectFile,
  type ProjectFile,
  readSettings,
  type SavedSettings,
  SETTINGS_FILENAME,
} from "./settings";

export interface Setting<T> {
  source: "default" | "project" | "saved";
  value: T;
}

export interface CheckoutSettings {
  /** Null: whichever env file the worktree has. */
  envFile: Setting<string | null>;
  envKey: Setting<string>;
  /** Those two, for what writes the connection string. */
  injection: EnvSettings;
  /** What a merge is told beforehand: by the project, and what is only saved for this clone. */
  merge: { project: MergeSettings; saved: MergeSettings };
  /** The folder that the project's migrations are in; undefined when they are to be found. */
  migrations?: string;
  /** The project's file that these are from; null without one. */
  project: ProjectFile | null;
}

export interface CloneSettings {
  /** What holds in the checkout at `worktreePath`: a branch goes by its own copy of the project's file, or else by the main branch's. */
  at(worktreePath: string): CheckoutSettings;
  /**
   * What holds on the main branch. The base is looked up with these, wherever a command runs: a branch of somebody else,
   * also when it is checked out in the primary checkout, must not decide which database is the base.
   */
  main: CheckoutSettings;
  /** What is saved for this clone; null when nothing is. */
  saved: SavedSettings | null;
}

/** The first of the two that says something. */
function pick<T>(project: T | undefined, saved: T | undefined, fallback: T): Setting<T> {
  if (project !== undefined) {
    return { source: "project", value: project };
  }

  return saved === undefined ? { source: "default", value: fallback } : { source: "saved", value: saved };
}

function resolve(saved: SavedSettings | null, project: ProjectFile | null): CheckoutSettings {
  const shared = project?.settings;
  const envFile = pick<string | null>(shared?.envFile, saved?.envFile, null);
  const envKey = pick(shared?.envKey, saved?.envKey, DEFAULT_ENV_KEY);

  return {
    envFile,
    envKey,
    injection: injectionFor(envFile.value, envKey.value),
    merge: { project: mergeSettingsBeside(shared?.merge), saved: mergeSettingsBeside(saved?.merge, shared?.merge) },
    migrations: shared?.migrations,
    project,
  };
}

/**
 * The project's file in the checkout at `root`. The saved setup of a bare repository is where that would be. A link is refused:
 * a branch can have one to the saved setup, and `config share` would write what is in there to a file to commit.
 */
function readProjectFile(root: string, settingsFile: string): ProjectFile | null {
  const path = join(root, SETTINGS_FILENAME);
  const found = path === settingsFile ? undefined : lstatSync(path, { throwIfNoEntry: false });

  if (found?.isSymbolicLink()) {
    throw new RefusalError(`${path} is a link: it has to be a file of the project itself`, { code: "BAD_PROJECT_FILE" });
  }

  return found?.isFile() ? parseProjectFile(readFileSync(path, "utf8"), path) : null;
}

/**
 * The project's file on the main branch: as it is in the primary checkout while that is on it, else as committed. As origin
 * has it when the main branch here is only behind that, for somebody who works in worktrees and never updates it.
 */
async function readMainFile({
  mainWorktreeRoot,
  settingsFile,
}: Pick<RepoPlace, "mainWorktreeRoot" | "settingsFile">): Promise<ProjectFile | null> {
  const [main, branch] = await Promise.all([findMainBranch(mainWorktreeRoot), askGit(mainWorktreeRoot, "branch", "--show-current")]);

  if (main === null) {
    return readProjectFile(mainWorktreeRoot, settingsFile);
  }

  const [here, origin] = [`refs/heads/${main.name}`, `refs/remotes/origin/${main.name}`];
  const show = (ref: string): Promise<string | null> => askGit(mainWorktreeRoot, "show", `${ref}:${SETTINGS_FILENAME}`);

  const [committed, onOrigin, isBehind] = await Promise.all([
    show(here),
    show(origin),
    main.ref === here ? askGit(mainWorktreeRoot, "merge-base", "--is-ancestor", here, origin) : "",
  ]);

  // A bare repository has nothing checked out.
  if (main.name === branch && join(mainWorktreeRoot, SETTINGS_FILENAME) !== settingsFile) {
    const inCheckout = readProjectFile(mainWorktreeRoot, settingsFile);

    // One that is committed and not there was deleted.
    if (inCheckout !== null || committed !== null) {
      return inCheckout;
    }
  }

  const text = committed ?? (isBehind === null ? null : onOrigin);

  return text === null ? null : parseProjectFile(text, `${SETTINGS_FILENAME} on ${main.name}`);
}

/** The settings of a clone from what is saved for it alone. */
export function savedSettingsOnly(saved: SavedSettings | null): CloneSettings {
  const main = resolve(saved, null);

  return { at: () => main, main, saved };
}

/** The settings of the clone that `place` is in. `saved`: when the caller read that. Refuses a file of the project that can't be used. */
export async function loadSettings(
  place: Pick<RepoPlace, "mainWorktreeRoot" | "settingsFile">,
  saved = readSettings(place.settingsFile)
): Promise<CloneSettings> {
  const onMain = await readMainFile(place);
  const { mainWorktreeRoot, settingsFile } = place;
  // `at` is called for every frame of the view, and git takes too long for that.
  const safe = new Map<string, boolean>();

  const isSafe = (root: string, file: string): boolean => {
    const known = safe.get(root) ?? isSafeFile(root, file);

    safe.set(root, known);

    return known;
  };

  const base = (saved && dbNameFromConnectionString(saved.url)) ?? undefined;

  return {
    at: (worktreePath) => {
      const here = resolve(saved, readProjectFile(worktreePath, settingsFile) ?? onMain);

      // In the primary checkout the setting that is there is changed, in whatever file.
      return here.envFile.value !== null || worktreePath === mainWorktreeRoot
        ? here
        : {
            ...here,
            injection: injectionFor(detectEnvFile(worktreePath, mainWorktreeRoot, here.envKey.value, isSafe, base), here.envKey.value),
          };
    },
    main: resolve(saved, onMain),
    saved,
  };
}
