/**
 * What can be set, and the file that `branchkit init` saves it in: one in the repo's SHARED git directory, so every
 * worktree reads the same settings and the connection string (password included) can
 * never be committed. Optional: without it everything is found as in ./context. What holds in a checkout is worked out
 * in ./checkout-settings.
 */
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, posix, relative } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { DEFAULT_INJECTION, type InjectionSettings } from "@branchkit/core/injection-settings";
import { connectionStringSchema, injectionSchema } from "@branchkit/core/project-schema";
import { gitCommonDir } from "@branchkit/node/git";

export interface MergeSettings {
  /** `orders.customer`: `customers`. */
  refs: Record<string, string>;
  skip: string[];
}

/** Where a worktree's connection string goes. The CLI only ever writes it to an env file, so there always is a variable for it. */
export interface EnvSettings extends InjectionSettings {
  key: string;
}

export interface SavedSettings {
  /** Set when setup was run with --allow-remote for this very connection string. */
  allowRemote?: boolean;
  /** Whether `new` drops what has been left over for a while. Undefined while nobody answered that, and then it doesn't. */
  autoPrune?: boolean;
  /** The env file that takes a worktree's connection string. Undefined: whichever one the worktree has. */
  envFile?: string;
  /** The variable for it. */
  envKey: string;
  /** What `merge` was told once: tables to leave alone, and columns that point at a table without a foreign key. */
  merge?: MergeSettings;
  /** A directory holding pg_dump/pg_restore, besides the ones found automatically. */
  pgBinDir?: string;
  /** Whether new branch databases take their ids from the base's counters. Undefined while nobody answered that, and then they don't. */
  sharedIds?: boolean;
  /** The base database's connection string. */
  url: string;
}

/** How the file has them: with the env file and the variable as `injection`. */
type SavedFile = Omit<SavedSettings, "envFile" | "envKey"> & { injection: EnvSettings };

const SETTINGS_FILENAME = "branchkit.json";

/**
 * The settings file as a person is shown it: `.git/branchkit.json` in the main checkout, where that
 * path leads to it. A linked worktree's `.git` is a file, so there it is the whole path.
 */
export function shownSettingsPath(path: string, mainWorktreeRoot: string, inPrimary: boolean): string {
  const inside = relative(mainWorktreeRoot, path);
  return !inPrimary || inside.startsWith("..") || isAbsolute(inside) ? path : inside;
}

/** The settings file of the clone whose shared git dir is `commonDir`. */
export const settingsIn = (commonDir: string): string => join(commonDir, SETTINGS_FILENAME);

export const notInRepoError = (dir: string): RefusalError =>
  new RefusalError(`${dir} is not inside a git repository — run branchkit in your project's checkout, or pass --worktree <path>`);

export async function settingsPath(repoDir: string): Promise<string> {
  const commonDir = await gitCommonDir(repoDir);
  if (commonDir === null) {
    throw notInRepoError(repoDir);
  }
  return settingsIn(commonDir);
}

const isText = (value: unknown): value is string => typeof value === "string";

function mergeSettings(saved: Partial<MergeSettings> | undefined): MergeSettings | undefined {
  const refs = Object.entries(saved?.refs ?? {}).filter(([, table]) => isText(table));
  const skip = Array.isArray(saved?.skip) ? saved.skip.filter(isText) : [];
  return refs.length + skip.length > 0 ? { refs: Object.fromEntries(refs), skip } : undefined;
}

/** Both together: `second` wins where they say something else of the same column. */
export const mergedSettings = (first: MergeSettings | undefined, second: MergeSettings): MergeSettings => ({
  refs: { ...first?.refs, ...second.refs },
  skip: [...new Set([...(first?.skip ?? []), ...second.skip])],
});

/** The saved settings, or null when setup never ran. A file that no longer validates is refused, never half-used. */
export function readSettings(path: string): SavedSettings | null {
  if (!existsSync(path)) {
    return null;
  }
  const invalid = (reason: string): RefusalError =>
    new RefusalError(`the saved setup in ${path} is not valid (${reason}) — run \`branchkit init\` again, or delete the file`);
  let parsed: Partial<SavedFile>;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<SavedFile>;
  } catch {
    throw invalid("not JSON");
  }
  const url = connectionStringSchema.safeParse(parsed?.url);
  if (!(url.success && url.data)) {
    throw invalid(url.success ? "no connection string" : url.error.issues[0].message);
  }
  const injection = injectionSchema.safeParse(parsed.injection);
  // Only file injection is ever saved here: command mode would run a shell string from this file.
  if (!injection.success || injection.data.mode !== "file") {
    throw invalid(injection.success ? "unsupported env settings" : injection.error.issues[0].message);
  }
  return {
    allowRemote: parsed.allowRemote === true ? true : undefined,
    autoPrune: typeof parsed.autoPrune === "boolean" ? parsed.autoPrune : undefined,
    envFile: injection.data.autoDetect ? undefined : injection.data.targetFile,
    envKey: injection.data.key as string,
    merge: mergeSettings(parsed.merge),
    pgBinDir: typeof parsed.pgBinDir === "string" ? parsed.pgBinDir : undefined,
    sharedIds: typeof parsed.sharedIds === "boolean" ? parsed.sharedIds : undefined,
    url: url.data,
  };
}

/** Save atomically, readable by the user alone: the connection string carries a password. */
export function writeSettings(path: string, { envFile, envKey, ...rest }: SavedSettings): void {
  const settings: SavedFile = { ...rest, injection: injectionFor(envFile ?? null, envKey) };
  const staging = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(staging, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    chmodSync(staging, 0o600);
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

/** Saves what `change` makes of the saved settings, which keep the rest. False when nothing was saved to change. */
export function changeSettings(path: string, change: (saved: SavedSettings) => Partial<SavedSettings>): boolean {
  const saved = readSettings(path);
  if (saved !== null) {
    writeSettings(path, { ...saved, ...change(saved) });
  }
  return saved !== null;
}

/** Injection settings for an env file and variable; `file` null means "whichever env file the worktree has". */
export function injectionFor(file: string | null, key: string): EnvSettings {
  return file === null
    ? { ...DEFAULT_INJECTION, key }
    : {
        autoDetect: false,
        format: basename(file) === ".envrc" ? "shell" : "dotenv",
        key,
        mode: "file",
        targetFile: file && posix.normalize(file),
      };
}

/** The variable that takes the connection string, unless another one is set. */
export const DEFAULT_ENV_KEY = "DATABASE_URL";

/** Why `file`/`key` can't be used, or null when they can. */
export function injectionProblem(file: string | null, key: string): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    return `"${key}" is not a valid variable name`;
  }
  const result = injectionSchema.safeParse(injectionFor(file, key));
  return result.success ? null : result.error.issues[0].message;
}
