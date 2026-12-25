/**
 * What can be set, and the two files that have it. What `branchkit init` saves is in the repo's SHARED git directory, so
 * every worktree reads the same settings and the connection string (password included) can never be committed. What is
 * true for everyone who works on a project can be in a `branchkit.json` that is committed with it. Both are optional:
 * without them everything is found as in ./context. What holds in a checkout is worked out in ./checkout-settings.
 */
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, posix, relative } from "node:path";

import { RefusalError } from "@branchkit/core/errors";
import { DEFAULT_INJECTION, type InjectionSettings } from "@branchkit/core/injection-settings";
import { connectionStringSchema, injectionSchema } from "@branchkit/core/project-schema";
import { gitCommonDir } from "@branchkit/node/git";

import { escaped } from "./output/text";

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

export const SETTINGS_FILENAME = "branchkit.json";

/**
 * What a project can say for everyone. Anyone who can push a branch can change that file, so it only has facts about the
 * code: nothing in it may connect to another server, drop anything or run a command. What does stays in {@link SavedSettings}.
 */
export interface ProjectSettings {
  envFile?: string;
  envKey?: string;
  merge?: MergeSettings;
  /** The folder with the migrations to go by, in a project that has several. */
  migrations?: string;
}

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
export const mergedSettings = (first?: MergeSettings, second?: MergeSettings): MergeSettings => ({
  refs: { ...first?.refs, ...second?.refs },
  skip: [...new Set([...(first?.skip ?? []), ...(second?.skip ?? [])])],
});

/** What of `settings` is about a table or column that `other` says nothing of. */
export const mergeSettingsBeside = (settings?: MergeSettings, other?: MergeSettings): MergeSettings => ({
  refs: Object.fromEntries(Object.entries(settings?.refs ?? {}).filter(([column]) => !Object.hasOwn(other?.refs ?? {}, column))),
  skip: (settings?.skip ?? []).filter((table) => !other?.skip.includes(table)),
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

/** Write `content` to `path`, all of it or nothing. */
function writeJson(path: string, content: object, mode: number): void {
  const staging = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(staging, `${JSON.stringify(content, null, 2)}\n`, { mode });
    chmodSync(staging, mode);
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

/** Save for this clone, readable by the user alone: the connection string carries a password. */
export function writeSettings(path: string, { envFile, envKey, ...rest }: SavedSettings): void {
  const settings: SavedFile = { ...rest, injection: injectionFor(envFile ?? null, envKey) };
  writeJson(path, settings, 0o600);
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

const isPlainText = (value: unknown): value is string => isText(value) && value.trim() !== "" && !/\p{Cc}/u.test(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const pathProblem = (value: unknown): string | null =>
  isPlainText(value) && injectionProblem(value, DEFAULT_ENV_KEY) === null ? null : "is not a path inside the project";

/**
 * A word that says a variable is for a connection string. Other ones can steer what `run` starts: a connection string in PATH
 * or PSQLRC is read as a path in the project, where a branch can have put a program or a script.
 */
const SAYS_CONNECTION = /^(?:CONN|CONNECTION|DATABASE|DSN|POSTGRES|POSTGRESQL|URI|URL|(?:DATABASE|DB|PG|POSTGRES)(?:DSN|URI|URL))$/i;

/** Why the project can't have `value` as its variable, or null when it can. */
function envKeyProblem(value: unknown): string | null {
  if (!isPlainText(value) || injectionProblem(null, value) !== null) {
    return "is not a valid variable name";
  }
  // The words of DATABASE_URL and of databaseUrl.
  return value.split(/_|(?<=[a-z\d])(?=[A-Z])/).some((word) => SAYS_CONNECTION.test(word))
    ? null
    : `is ${value}, which has no word such as URL or DATABASE in it. Everyone can set such a variable for themselves, with \`branchkit init --env-key\``;
}

/** What can be in the project's file, each with why a value of it can't be used, or null when it can. */
const PROJECT_SETTINGS: Record<keyof ProjectSettings, (value: unknown) => string | null> = {
  envFile: pathProblem,
  envKey: envKeyProblem,
  merge: (value) => {
    const { refs = {}, skip = [] } = isObject(value) ? value : { skip: null };
    const isUsable =
      Array.isArray(skip) &&
      skip.every(isPlainText) &&
      isObject(refs) &&
      Object.entries(refs).every(([column, table]) => isPlainText(column) && column.includes(".") && isPlainText(table));
    return isUsable ? null : 'is not like { "skip": ["audit"], "refs": { "activity.product_id": "products" } }';
  },
  migrations: pathProblem,
};

/** What everyone sets for themselves, by its name in the saved file. */
const OWN_SETTINGS: ReadonlySet<string> = new Set(["allowRemote", "autoPrune", "injection", "pgBinDir", "sharedIds", "url"]);

export interface ProjectFile {
  /** As it is in the file, with what this version does not know. */
  content: Record<string, unknown>;
  settings: ProjectSettings;
  warnings: string[];
}

/** The project's file from its `text`. One with a value that can't be used is refused, never half-used. `name`: what to call it. */
export function parseProjectFile(text: string, name: string): ProjectFile {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    throw new RefusalError(`${name} is not valid JSON`);
  }
  if (!isObject(content)) {
    throw new RefusalError(`${name} has no settings: it has to be an object, such as { "envKey": "POSTGRES_URL" }`);
  }
  const warnings: string[] = [];
  for (const [key, value] of Object.entries(content)) {
    const problem = Object.hasOwn(PROJECT_SETTINGS, key) ? PROJECT_SETTINGS[key as keyof ProjectSettings](value) : null;
    if (problem !== null) {
      throw new RefusalError(`${key} in ${name} ${problem}`);
    }
    if (OWN_SETTINGS.has(key)) {
      warnings.push(`${key} in ${name} does nothing: everyone sets that for themselves, with \`branchkit init\` or \`branchkit config\``);
    } else if (!Object.hasOwn(PROJECT_SETTINGS, key)) {
      warnings.push(`"${escaped(key)}" in ${name} does nothing: this version of Branchkit does not know it`);
    }
  }
  const { envFile, envKey, merge, migrations } = content as ProjectSettings;
  return {
    content,
    settings: {
      envFile: envFile && posix.normalize(envFile),
      envKey,
      merge: mergeSettings(merge),
      migrations: migrations && posix.normalize(migrations).replace(/\/$/, ""),
    },
    warnings,
  };
}

/** Puts `settings` in the project's file at `path`, which keeps the rest of `content`. */
export function writeProjectFile(path: string, content: Record<string, unknown>, { merge, ...settings }: ProjectSettings): void {
  // An empty list says nothing, and people read this file.
  const parts = Object.entries(merge ?? {}).filter(([, value]) => Object.keys(value).length > 0);
  writeJson(
    path,
    { ...content, ...settings, ...(merge && { merge: { ...(content.merge as object), ...Object.fromEntries(parts) } }) },
    0o644
  );
}
