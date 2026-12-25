/**
 * What `branchkit init` saves: one file in the repo's SHARED git directory, so every
 * worktree reads the same settings and the connection string (password included) can
 * never be committed. Optional — without it everything is resolved as in ./context.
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

export interface CliSettings {
  /** Set when setup was run with --allow-remote for this very connection string. */
  allowRemote?: boolean;
  /** Whether `new` drops what has been left over for a while. Undefined while nobody answered that, and then it doesn't. */
  autoPrune?: boolean;
  injection: EnvSettings;
  /** What `merge` was told once: tables to leave alone, and columns that point at a table without a foreign key. */
  merge?: MergeSettings;
  /** A directory holding pg_dump/pg_restore, besides the ones found automatically. */
  pgBinDir?: string;
  /** Whether new branch databases take their ids from the base's counters. Undefined while nobody answered that, and then they don't. */
  sharedIds?: boolean;
  /** The base database's connection string. */
  url: string;
}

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
  new RefusalError(`${dir} is not inside a git repository — run branchkit in your project's checkout, or pass --worktree <path>`, {
    code: "no-repository",
  });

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

/** The saved settings, or null when setup never ran. A file that no longer validates is refused, never half-used. */
export function readSettings(path: string): CliSettings | null {
  if (!existsSync(path)) {
    return null;
  }
  const invalid = (reason: string): RefusalError =>
    new RefusalError(`the saved setup in ${path} is not valid (${reason}) — run \`branchkit init\` again, or delete the file`, {
      code: "bad-setup",
    });
  let parsed: Partial<CliSettings>;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<CliSettings>;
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
    injection: injection.data as EnvSettings,
    merge: mergeSettings(parsed.merge),
    pgBinDir: typeof parsed.pgBinDir === "string" ? parsed.pgBinDir : undefined,
    sharedIds: typeof parsed.sharedIds === "boolean" ? parsed.sharedIds : undefined,
    url: url.data,
  };
}

/** Save atomically, readable by the user alone: the connection string carries a password. */
export function writeSettings(path: string, settings: CliSettings): void {
  const staging = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(staging, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    chmodSync(staging, 0o600);
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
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

/** Without a saved setup: `DATABASE_URL`, in whichever env file the worktree has. */
export const DEFAULT_ENV = injectionFor(null, "DATABASE_URL");

/** Why `file`/`key` can't be used, or null when they can. */
export function injectionProblem(file: string | null, key: string): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    return `"${key}" is not a valid variable name`;
  }
  const result = injectionSchema.safeParse(injectionFor(file, key));
  return result.success ? null : result.error.issues[0].message;
}
