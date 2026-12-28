/**
 * `branchkit config` — the setup every command works with, and where each value comes from.
 * `init` is where that changes, but for what `config set` takes, and `config share` writes the project's own file. It answers
 * without a server and without a saved setup, and never prints the connection string, which carries a password.
 */
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { readDbMeta } from "@branchkit/core/db-meta";
import { messageOf, RefusalError } from "@branchkit/core/errors";
import { dbNameFromConnectionString } from "@branchkit/core/worktree-naming";
import { askGit } from "@branchkit/node/git";
import { connectionStringForDb, createConnector, serverMajorVersion } from "@branchkit/node/pg-client";
import { tlsOptions } from "@branchkit/node/pg-tls";

import { envFileFor } from "../actions/env-files";
import { DAYS_KEPT } from "../actions/left-over";
import { loadSettings, savedSettingsOnly, type Setting } from "../checkout-settings";
import {
  assertBaseUrl,
  type ConnectionCandidate,
  connectionCandidates,
  derivedBaseError,
  detectMigration,
  isDerivedDb,
  locateRepo,
  migrationsProblem,
  migrationToolName,
  namingFor,
  pickConnection,
  type RepoPlace,
  serverAddress,
} from "../context";
import { envSpot } from "../env-refs";
import { folderOf, type Globals, type Io } from "../io";
import { mergeFlags } from "../output/merge-lines";
import { escaped, escapedLines, quoted, tilde } from "../output/text";
import { painter, textWidth } from "../output/text-width";
import { hasOwnTools } from "../own-tools";
import { installedToolMajors } from "../pg-tools";
import {
  changeSettings,
  DEFAULT_ENV_KEY,
  mergedSettings,
  type MergeSettings,
  mergeSettingsBeside,
  parseProjectFile,
  type ProjectSettings,
  readSettings,
  type SavedSettings,
  SETTINGS_FILENAME,
  shownSettingsPath,
  writeProjectFile,
} from "../settings";
import { SOURCE_LABELS } from "./init/init-view";

interface Value<T, Source extends string = string> {
  /** Where the value comes from, as a word a script can match. */
  source: Source;
  value: T;
}

const FROM_PROJECT = `from ${SETTINGS_FILENAME}`;
const FILE_NOTES = { detected: "detected in this worktree", project: FROM_PROJECT, saved: "saved, in each worktree" };
const KEY_NOTES = { default: "default", project: FROM_PROJECT, saved: "saved" };
const REMOTE_NOTES = { default: "default", flag: "from --allow-remote", saved: "saved" };

const TOOLS_NOTES = {
  env: "from $BRANCHKIT_PG_DIR",
  found: "found on this machine",
  own: "inside Branchkit",
  saved: "with the folder saved by init",
};

function toolsSource(savedDir: string | undefined, url: string | null): keyof typeof TOOLS_NOTES {
  if (process.env.BRANCHKIT_PG_DIR) {
    return "env";
  }

  if (savedDir) {
    return "saved";
  }

  return hasOwnTools(url) ? "own" : "found";
}

export interface Config {
  allowRemote: Value<boolean, keyof typeof REMOTE_NOTES>;
  /** Whether `new` drops the databases that have been left over for a while. */
  autoPrune: Value<boolean, "default" | "saved">;
  /** Null when no connection string was found anywhere. */
  base: Value<string, ConnectionCandidate["source"]> | null;
  /** e.g. `shop_dev_<branch>`; null without a base. */
  branchDatabases: string | null;
  /** The main checkout: where the base's env files are read. */
  checkout: string;
  envFile: Value<string, "detected" | "project" | "saved">;
  envKey: Setting<string>;
  /** The saved setup's file, whether or not it exists. */
  file: string;
  /** Another database that $DATABASE_URL names, which the source in use overrules; null when there is none. */
  ignoredEnv: string | null;
  /** What every `merge` does: what the project says, and what versions up to 0.7.0 saved of `--skip`. */
  merge: MergeSettings;
  migrations: (Value<string, "detected" | "project"> & { path: string }) | null;
  /** The majors of the installed pg_dump/pg_restore. */
  pgTools: Value<number[], keyof typeof TOOLS_NOTES>;
  project: string;
  /** Why the saved setup or the project's file can't be read; null when they can, or when there is none. */
  problem: string | null;
  /** What of `merge` the project's file says. */
  projectMerge: MergeSettings;
  /** Why the commands refuse this connection (a remote host, say, or a branch database); null when they take it. The server is only contacted for what it alone can tell. */
  refused: string | null;
  saved: boolean;
  /** `version`: the server's major, null when it could not be reached. */
  server: (Value<string> & { version: number | null }) | null;
  /** Whether new branch databases take their ids from the base's counters. */
  sharedIds: Value<boolean, "default" | "saved">;
  /** What in the project's file does nothing, or is not there. */
  warnings: string[];
}

const SERVER_WAIT_MS = 2000;

/** What the server says of itself and of the database `base`; nothing when it does not answer soon: `config` must not wait on a server. */
async function askServer(url: string, base: string): Promise<{ isDerived: boolean; version: number | null }> {
  const connector = createConnector(url, { queryTimeoutMs: SERVER_WAIT_MS });
  const answers = Promise.all([serverMajorVersion(connector), readDbMeta(connector, base).then(isDerivedDb, () => false)]);
  const [version, isDerived] = await Promise.race([answers, sleep(SERVER_WAIT_MS, [null, false] as const, { ref: false })]);

  return { isDerived, version };
}

/** `place`: where the command runs, when the caller knows. */
export async function readConfig(globals: Globals, place?: RepoPlace): Promise<Config> {
  const here = place ?? (await locateRepo(folderOf(globals)));
  const { mainWorktreeRoot, settingsFile: file, worktreePath } = here;
  let saved: SavedSettings | null = null;
  let problem: string | null = null;

  try {
    saved = readSettings(file);
  } catch (error) {
    problem = messageOf(error);
  }

  let settings = savedSettingsOnly(saved);

  try {
    const all = await loadSettings(here, saved);

    all.at(worktreePath);
    settings = all;
  } catch (error) {
    problem = messageOf(error);
  }

  const candidates = await connectionCandidates(globals, mainWorktreeRoot, settings);

  // The same pick as every command; when that takes a server that is down, the first on offer.
  const candidate: ConnectionCandidate | undefined = await pickConnection(candidates, Boolean(globals.allowRemote)).catch(() =>
    candidates.at(0)
  );

  const base = candidate ? dbNameFromConnectionString(candidate.url) : null;
  // Null when it is not a postgres:// URL: the commands refuse it, and say why.
  const address = serverAddress(candidate?.url ?? "");
  const { envFile: setFile, envKey, injection, merge, project } = settings.at(worktreePath);
  const naming = base === null ? null : namingFor(base);
  const spot = envSpot(worktreePath, injection);

  // A file that is set is shown as it is: that is where every worktree has it.
  const envFile =
    candidate && address && naming && injection.autoDetect
      ? await envFileFor({
          connectionStringForDb: (dbName) => connectionStringForDb(candidate.url, dbName),
          mainWorktreeRoot,
          naming,
          settings,
          worktreePath,
        })
      : spot.file;

  const { main } = settings;
  const migration = await detectMigration(mainWorktreeRoot, main.migrations);
  const noMigrations = migrationsProblem(migration, main);
  const envUrl = candidates.find((other) => other.source === "env" && other !== candidate);
  const envDb = envUrl ? dbNameFromConnectionString(envUrl.url) : null;
  const allowSaved = Boolean(candidate?.source === "saved" && saved?.allowRemote);
  // The guard every command applies: a host it refuses is never contacted, not even for its version.
  let refused: string | null = null;
  let url: string | null = null;
  let version: number | null = null;

  try {
    if (candidate) {
      const name = assertBaseUrl(candidate.url, Boolean(globals.allowRemote || allowSaved));

      // Refuses what can't be done as asked.
      tlsOptions(candidate.url);
      ({ url } = candidate);
      const server = await askServer(url, name);

      ({ version } = server);

      if (server.isDerived) {
        throw derivedBaseError(name);
      }
    }
  } catch (error) {
    refused = messageOf(error);
  }

  /** A choice that is off until it is made. */
  const choice = (value: boolean | undefined): Config["autoPrune"] => ({
    source: value === undefined ? "default" : "saved",
    value: value === true,
  });

  const savedRemote = allowSaved ? "saved" : "default";

  return {
    allowRemote: {
      source: globals.allowRemote ? "flag" : savedRemote,
      value: Boolean(globals.allowRemote || allowSaved),
    },
    autoPrune: choice(saved?.autoPrune),
    base: candidate && base ? { source: candidate.source, value: base } : null,
    branchDatabases: naming && `${naming.devDbPrefix}<branch>`,
    checkout: mainWorktreeRoot,
    envFile: { source: setFile.source === "default" ? "detected" : setFile.source, value: envFile },
    envKey,
    file,
    ignoredEnv: envDb !== null && envDb !== base ? envDb : null,
    merge: mergedSettings(merge.project, merge.saved),
    migrations:
      migration.type === "none"
        ? null
        : {
            path: migration.migrationsPath,
            source: main.migrations === undefined ? "detected" : "project",
            value: migrationToolName(migration),
          },
    pgTools: {
      source: toolsSource(saved?.pgBinDir, url),
      value: installedToolMajors({ dir: saved?.pgBinDir, serverMajor: version, url }),
    },
    problem,
    project: basename(mainWorktreeRoot),
    projectMerge: merge.project,
    refused,
    saved: saved !== null,
    server: candidate && address ? { source: candidate.source, value: address, version } : null,
    sharedIds: choice(saved?.sharedIds),
    warnings: [...(project?.warnings ?? []), ...(noMigrations === null ? [] : [noMigrations])],
  };
}

/** The table `config` prints: a row per value, then where it is from. */
export function configLines(config: Config, color: boolean, home: string, inPrimary = true): string[] {
  const paint = painter(color);
  // The line above the table already says where the saved setup is.
  const from = (source: ConnectionCandidate["source"]): string => (source === "saved" ? "saved" : SOURCE_LABELS[source]);
  const { base, server } = config;
  const notReached = config.refused ? "not contacted" : "not reachable right now";

  const rows: Array<[label: string, value: string, note: string]> = [
    base
      ? ["Base database", paint("bold", escaped(base.value)), from(base.source)]
      : ["Base database", paint("red", "not found"), "run `branchkit init`"],
    ...(server
      ? [
          ["Server", escaped(server.value), server.version === null ? notReached : `PostgreSQL ${server.version}`] as [
            string,
            string,
            string,
          ],
        ]
      : []),
    ["Env file", escaped(config.envFile.value), FILE_NOTES[config.envFile.source]],
    ["Variable", escaped(config.envKey.value), KEY_NOTES[config.envKey.source]],
    config.migrations
      ? [
          "Migrations",
          config.migrations.value,
          `${config.migrations.source === "project" ? "" : "found "}in ${escaped(config.migrations.path)}${config.migrations.source === "project" ? `, ${FROM_PROJECT}` : ""}`,
        ]
      : ["Migrations", "none found", ""],
    ["pg tools", config.pgTools.value.join(", ") || paint("yellow", "none found"), TOOLS_NOTES[config.pgTools.source]],
    ["Remote hosts", config.allowRemote.value ? "allowed" : "refused", REMOTE_NOTES[config.allowRemote.source]],
    ...(config.branchDatabases
      ? [["Branch databases", paint("magenta", escaped(config.branchDatabases)), "from the base's name"] as [string, string, string]]
      : []),
    ["Auto-prune", config.autoPrune.value ? `after ${DAYS_KEPT} days` : "off", config.autoPrune.source],
    ["Ids of new rows", config.sharedIds.value ? "shared (experimental)" : "per database", config.sharedIds.source],
  ];

  const width = Math.max(...rows.map((row) => textWidth(row[1])));
  const saved = mergeFlags(mergeSettingsBeside(config.merge, config.projectMerge));
  const shared = mergeFlags(config.projectMerge);
  const flags = (heading: string, all: string[]): string[] => (all.length > 0 ? [heading, ...all.map((flag) => `  ${flag}`), ""] : []);

  const savedIn = config.saved
    ? `setup saved in ${escaped(tilde(shownSettingsPath(config.file, config.checkout, inPrimary), home))}`
    : "no setup saved: this is what the commands detect";

  const setup = config.problem ? paint("red", "the setup can't be read") : savedIn;

  return [
    `${paint("bold", escaped(config.project))}  ${paint("dim", setup)}`,
    "",
    ...rows.map(([label, value, note]) =>
      `  ${label.padEnd(18)}${value}${note === "" ? "" : `${" ".repeat(width - textWidth(value))}  ${paint("dim", note)}`}`.trimEnd()
    ),
    "",
    ...flags(`Every merge has these flags, ${FROM_PROJECT}:`, shared),
    ...flags("Every merge has these flags too, which an earlier version saved. Take `merge` out of that file to end it:", saved),
    ...[config.problem, config.refused].flatMap((reason) => (reason ? [paint("red", `✗ ${escapedLines(reason)}`)] : [])),
    ...(config.ignoredEnv && base
      ? [
          `${paint("yellow", "!")} $DATABASE_URL names ${escaped(config.ignoredEnv)}: ignored, ${base.source === "saved" ? "the saved setup" : from(base.source).replace(/^from /, "")} wins`,
        ]
      : []),
    ...config.warnings.map((warning) => `${paint("yellow", "!")} ${escaped(warning)}`),
    `${paint("dim", config.saved ? "Change any of these with:" : "Save and change these with:")} branchkit init`,
    ...(config.saved ? [`${paint("dim", "Only auto-prune or shared ids:")} branchkit config set <auto-prune|shared-ids> <on|off>`] : []),
  ];
}

/** What `config share` did: the settings that are now in the project's file. */
interface Shared {
  /** The env file, when only this computer has git ignore it. */
  ignoredHere: string | null;
  names: string[];
}

/** Puts what of the saved setup is true for everyone in the project's file, in the checkout at `place`. The saved setup stays as it is. */
async function share(place: RepoPlace): Promise<Shared> {
  const { settingsFile, worktreePath } = place;
  const path = join(worktreePath, SETTINGS_FILENAME);

  if (path === settingsFile) {
    throw new RefusalError("a bare repository has no files to commit. Run this in one of its worktrees", { code: "WRONG_CHECKOUT" });
  }

  const { at, saved } = await loadSettings(place);
  const { envFile, envKey, merge, project } = at(worktreePath);

  const own: ProjectSettings = {
    ...(envKey.source === "saved" && envKey.value !== DEFAULT_ENV_KEY ? { envKey: envKey.value } : {}),
    ...(envFile.source === "saved" ? { envFile: saved?.envFile } : {}),
    ...(merge.saved.skip.length > 0 ? { merge: mergedSettings(merge.project, merge.saved) } : {}),
  };

  const names = Object.keys(own);

  if (names.length === 0) {
    throw saved === null
      ? new RefusalError("there is nothing to share yet. Run `branchkit init` first, which saves a setup", { code: "NO_SETUP" })
      : new RefusalError("there is nothing to share: your setup has nothing that your team does not get by itself", {
          code: "NOTHING_TO_SHARE",
        });
  }

  // What somebody can set for themselves is not always right for everyone.
  parseProjectFile(JSON.stringify(own), SETTINGS_FILENAME);
  writeProjectFile(path, project?.content ?? {}, own);
  const rule = own.envFile && (await askGit(worktreePath, "check-ignore", "--verbose", "--", `./${own.envFile}`));

  return { ignoredHere: own.envFile && !/^(?:[^/:][^:]*\/)?\.gitignore:/.test(rule ?? "") ? own.envFile : null, names };
}

type OnOff = "off" | "on";

/** What `config` is to change. As flags, all of it can go in one command: that is how versions up to 0.7.0 had it. */
export interface ConfigChanges {
  autoPrune?: OnOff;
  share?: boolean;
  sharedIds?: OnOff;
}

/** What `config set` takes. */
const SETTINGS = { "auto-prune": "autoPrune", "shared-ids": "sharedIds" } as const;
const VALUES: Record<string, OnOff> = { false: "off", off: "off", on: "on", true: "on" };

/** What `config set <name> <value>` is to change. `name` may also be as `config --json` has it. */
export function changeOf(name: string, value: string): ConfigChanges {
  const setting = Object.entries(SETTINGS).find((names) => names.includes(name));

  if (setting === undefined) {
    throw new RefusalError(
      `there is no setting ${quoted(name)}. These can be on or off: ${Object.keys(SETTINGS).join(", ")}. \`branchkit init\` changes the rest`,
      { code: "USAGE" }
    );
  }

  const chosen = VALUES[value.toLowerCase()];

  if (chosen === undefined) {
    throw new RefusalError(`${setting[0]} is on or off, not ${quoted(value)}`, { code: "USAGE" });
  }

  return { [setting[1]]: chosen };
}

/** Keeps `choice` in the saved setup. */
function save(file: string, choice: Pick<SavedSettings, "autoPrune" | "sharedIds">): void {
  if (!changeSettings(file, choice)) {
    throw new RefusalError("there is no saved setup to keep this in. Run `branchkit init` first", { code: "NO_SETUP" });
  }
}

/** `config` — change what `opts` has, then print the setup: human as a table, `--json` as one object without the connection string. */
export async function runConfig(globals: Globals, io: Io, opts: ConfigChanges = {}): Promise<void> {
  const place = await locateRepo(folderOf(globals));

  if (opts.autoPrune !== undefined) {
    save(place.settingsFile, { autoPrune: opts.autoPrune === "on" });
  }

  if (opts.sharedIds !== undefined) {
    save(place.settingsFile, { sharedIds: opts.sharedIds === "on" });

    if (opts.sharedIds === "on") {
      io.err(
        "note: this is experimental, and for the branch databases that you make from now on. The first one adds a role to the server that can only count, and a hidden function to the base. `branchkit reset` replaces a branch database with one that shares its ids"
      );
    }
  }

  if (opts.share) {
    const { ignoredHere, names } = await share(place);

    io.err(`note: ${SETTINGS_FILENAME} now has ${names.join(", ")}. Commit it, and everyone who works on this project has the same`);

    if (ignoredHere !== null) {
      io.err(
        `note: add ${escaped(ignoredHere)} to .gitignore too. Without that, \`branchkit new\` refuses to write a password to it for your team`
      );
    }
  }

  const config = await readConfig(globals, place);

  io.out(globals.json ? JSON.stringify(config) : configLines(config, io.color, homedir(), place.inPrimary).join("\n"));
}
