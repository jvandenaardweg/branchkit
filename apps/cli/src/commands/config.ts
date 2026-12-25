/**
 * `branchkit config` — the setup every command works with, and where each value comes from.
 * `init` is where that changes, but for `--shared-ids` and `--auto-prune`, and for `--forget`: what `merge` remembers. It answers
 * without a server and without a saved setup, and never prints the connection string, which carries a password.
 */
import { homedir } from "node:os";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { messageOf, RefusalError } from "@branchkit/core/errors";
import { dbNameFromConnectionString } from "@branchkit/core/worktree-naming";
import { connectionStringForDb, createConnector, serverMajorVersion } from "@branchkit/node/pg-client";
import { tlsOptions } from "@branchkit/node/pg-tls";

import { envFileFor } from "../actions/env-files";
import { DAYS_KEPT } from "../actions/left-over";
import {
  assertBaseUrl,
  type ConnectionCandidate,
  connectionCandidates,
  detectMigration,
  locateRepo,
  migrationToolName,
  namingFor,
  pickConnection,
  type RepoPlace,
  serverAddress,
} from "../context";
import { envSpot } from "../env-refs";
import { folderOf, type Globals, type Io } from "../io";
import { mergeFlags } from "../output/merge-lines";
import { quoted, tilde } from "../output/text";
import { painter, textWidth } from "../output/text-width";
import { hasOwnTools } from "../own-tools";
import { installedToolMajors } from "../pg-tools";
import { type CliSettings, DEFAULT_ENV, type MergeSettings, readSettings, shownSettingsPath, writeSettings } from "../settings";
import { SOURCE_LABELS } from "./init/init-view";

interface Value<T, Source extends string = string> {
  /** Where the value comes from, as a word a script can match. */
  source: Source;
  value: T;
}

const REMOTE_NOTES = { default: "default", flag: "from --allow-remote", saved: "saved" };
const TOOLS_NOTES = {
  env: "from $BRANCHKIT_PG_DIR",
  found: "found on this machine",
  own: "inside Branchkit",
  saved: "with the folder saved by init",
};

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
  envFile: Value<string, "detected" | "saved">;
  envKey: Value<string>;
  /** The saved setup's file, whether or not it exists. */
  file: string;
  /** Another database that $DATABASE_URL names, which the source in use overrules; null when there is none. */
  ignoredEnv: string | null;
  /** What `merge` was told once and still does. */
  merge: MergeSettings;
  migrations: (Value<string> & { path: string }) | null;
  /** The majors of the installed pg_dump/pg_restore. */
  pgTools: Value<number[], keyof typeof TOOLS_NOTES>;
  project: string;
  /** Why the saved setup can't be read; null when it can, or when there is none. */
  problem: string | null;
  /** Why the commands refuse this connection (a remote host, say); null when they take it. The server is then not contacted. */
  refused: string | null;
  saved: boolean;
  /** `version`: the server's major, null when it could not be reached. */
  server: (Value<string> & { version: number | null }) | null;
  /** Whether new branch databases take their ids from the base's counters. */
  sharedIds: Value<boolean, "default" | "saved">;
}

const SERVER_WAIT_MS = 2000;

/** The server's major version, or null when it does not answer soon: `config` must not wait on a server. */
const serverMajor = (url: string): Promise<number | null> =>
  Promise.race([serverMajorVersion(createConnector(url, { queryTimeoutMs: SERVER_WAIT_MS })), sleep(SERVER_WAIT_MS, null, { ref: false })]);

/** `place`: where the command runs, when the caller knows. */
export async function readConfig(globals: Globals, place?: RepoPlace): Promise<Config> {
  const { mainWorktreeRoot, settingsFile: file, worktreePath } = place ?? (await locateRepo(folderOf(globals)));
  let saved: CliSettings | null = null;
  let problem: string | null = null;
  try {
    saved = readSettings(file);
  } catch (error) {
    problem = messageOf(error);
  }
  const candidates = connectionCandidates(globals, mainWorktreeRoot, saved);
  // The same pick as every command; when that takes a server that is down, the first on offer.
  const candidate: ConnectionCandidate | undefined = await pickConnection(candidates, Boolean(globals.allowRemote)).catch(() =>
    candidates.at(0)
  );
  const base = candidate ? dbNameFromConnectionString(candidate.url) : null;
  // Null when it is not a postgres:// URL: the commands refuse it, and say why.
  const address = serverAddress(candidate?.url ?? "");
  const injection = saved?.injection ?? DEFAULT_ENV;
  const naming = base === null ? null : namingFor(base);
  const spot = envSpot(worktreePath, injection);
  // A file that the setup names is shown as saved: it is where every worktree has it.
  const envFile =
    candidate && address && naming && injection.autoDetect
      ? await envFileFor({
          connectionStringForDb: (dbName) => connectionStringForDb(candidate.url, dbName),
          injection,
          mainWorktreeRoot,
          naming,
          worktreePath,
        })
      : spot.file;
  const migration = await detectMigration(mainWorktreeRoot);
  const envUrl = candidates.find((other) => other.source === "env" && other !== candidate);
  const envDb = envUrl ? dbNameFromConnectionString(envUrl.url) : null;
  const allowSaved = Boolean(candidate?.source === "saved" && saved?.allowRemote);
  // The guard every command applies: a host it refuses is never contacted, not even for its version.
  let refused: string | null = null;
  let url: string | null = null;
  try {
    if (candidate) {
      assertBaseUrl(candidate.url, Boolean(globals.allowRemote || allowSaved));
      // Refuses what can't be done as asked.
      tlsOptions(candidate.url);
      ({ url } = candidate);
    }
  } catch (error) {
    refused = messageOf(error);
  }
  const version = url === null ? null : await serverMajor(url);
  /** A choice that is off until it is made. */
  const choice = (value: boolean | undefined): Config["autoPrune"] => ({
    source: value === undefined ? "default" : "saved",
    value: value === true,
  });
  return {
    allowRemote: {
      source: globals.allowRemote ? "flag" : allowSaved ? "saved" : "default",
      value: Boolean(globals.allowRemote || allowSaved),
    },
    autoPrune: choice(saved?.autoPrune),
    base: candidate && base ? { source: candidate.source, value: base } : null,
    branchDatabases: naming && `${naming.devDbPrefix}<branch>`,
    checkout: mainWorktreeRoot,
    envFile: { source: injection.autoDetect ? "detected" : "saved", value: envFile },
    envKey: { source: saved ? "saved" : "default", value: spot.key },
    file,
    ignoredEnv: envDb !== null && envDb !== base ? envDb : null,
    merge: saved?.merge ?? { refs: {}, skip: [] },
    migrations:
      migration.type === "none" ? null : { path: migration.migrationsPath, source: "detected", value: migrationToolName(migration) },
    pgTools: {
      source: process.env.BRANCHKIT_PG_DIR ? "env" : saved?.pgBinDir ? "saved" : hasOwnTools(url) ? "own" : "found",
      value: installedToolMajors({ dir: saved?.pgBinDir, serverMajor: version, url }),
    },
    problem,
    project: basename(mainWorktreeRoot),
    refused,
    saved: saved !== null,
    server: candidate && address ? { source: candidate.source, value: address, version } : null,
    sharedIds: choice(saved?.sharedIds),
  };
}

/** The table `config` prints: a row per value, then where it is from. */
export function configLines(config: Config, color: boolean, home: string, inPrimary = true): string[] {
  const paint = painter(color);
  // The line above the table already says where the saved setup is.
  const from = (source: ConnectionCandidate["source"]): string => (source === "saved" ? "saved" : SOURCE_LABELS[source]);
  const { base, server } = config;
  const rows: Array<[label: string, value: string, note: string]> = [
    base
      ? ["Base database", paint("bold", base.value), from(base.source)]
      : ["Base database", paint("red", "not found"), "run `branchkit init`"],
    ...(server
      ? [
          [
            "Server",
            server.value,
            server.version === null ? (config.refused ? "not contacted" : "not reachable right now") : `PostgreSQL ${server.version}`,
          ] as [string, string, string],
        ]
      : []),
    ["Env file", config.envFile.value, config.envFile.source === "saved" ? "saved, in each worktree" : "detected in this worktree"],
    ["Variable", config.envKey.value, config.envKey.source],
    config.migrations ? ["Migrations", config.migrations.value, `found in ${config.migrations.path}`] : ["Migrations", "none found", ""],
    ["pg tools", config.pgTools.value.join(", ") || paint("yellow", "none found"), TOOLS_NOTES[config.pgTools.source]],
    ["Remote hosts", config.allowRemote.value ? "allowed" : "refused", REMOTE_NOTES[config.allowRemote.source]],
    ...(config.branchDatabases
      ? [["Branch databases", paint("magenta", config.branchDatabases), "from the base's name"] as [string, string, string]]
      : []),
    ["Auto-prune", config.autoPrune.value ? `after ${DAYS_KEPT} days` : "off", config.autoPrune.source],
    ["Ids of new rows", config.sharedIds.value ? "shared (experimental)" : "per database", config.sharedIds.source],
  ];
  const width = Math.max(...rows.map((row) => textWidth(row[1])));
  const remembered = mergeFlags(config.merge);
  const setup = config.problem
    ? paint("red", "the saved setup can't be read")
    : config.saved
      ? `setup saved in ${tilde(shownSettingsPath(config.file, config.checkout, inPrimary), home)}`
      : "no setup saved: this is what the commands detect";
  return [
    `${paint("bold", config.project)}  ${paint("dim", setup)}`,
    "",
    ...rows.map(([label, value, note]) =>
      `  ${label.padEnd(18)}${value}${note === "" ? "" : `${" ".repeat(width - textWidth(value))}  ${paint("dim", note)}`}`.trimEnd()
    ),
    "",
    ...(remembered.length > 0
      ? [
          `Every merge has these flags, until ${paint("dim", "branchkit config --forget <table or column>")}:`,
          ...remembered.map((flag) => `  ${flag}`),
          "",
        ]
      : []),
    ...[config.problem, config.refused].flatMap((reason) => (reason ? [paint("red", `✗ ${reason}`)] : [])),
    ...(config.ignoredEnv && base
      ? [
          `${paint("yellow", "!")} $DATABASE_URL names ${config.ignoredEnv}: ignored, ${base.source === "saved" ? "the saved setup" : from(base.source).replace(/^from /, "")} wins`,
        ]
      : []),
    `${paint("dim", config.saved ? "Change any of these with:" : "Save and change these with:")} branchkit init`,
  ];
}

/** Takes `names`, tables of `--skip` and columns of `--ref`, out of what `merge` remembers. */
function forget(file: string, names: string[]): void {
  const saved = readSettings(file);
  const { refs = {}, skip = [] } = saved?.merge ?? {};
  const known = [...skip, ...Object.keys(refs)];
  const unknown = names.filter((name) => !known.includes(name));
  if (saved === null || unknown.length > 0) {
    throw new RefusalError(
      `merge remembers nothing of ${unknown.map(quoted).join(", ")}${known.length === 0 ? "" : `, only of ${known.map(quoted).join(", ")}`}. Nothing was changed`,
      { code: "not-found" }
    );
  }
  const merge = {
    refs: Object.fromEntries(Object.entries(refs).filter(([column]) => !names.includes(column))),
    skip: skip.filter((table) => !names.includes(table)),
  };
  writeSettings(file, { ...saved, merge });
}

/** Keeps `choice` in the saved setup. */
function save(file: string, choice: Pick<CliSettings, "autoPrune" | "sharedIds">): void {
  const saved = readSettings(file);
  if (saved === null) {
    throw new RefusalError("there is no saved setup to keep this in. Run `branchkit init` first", { code: "no-setup" });
  }
  writeSettings(file, { ...saved, ...choice });
}

/** `config` — print the setup: human as a table, `--json` as one object without the connection string. */
export async function runConfig(
  globals: Globals,
  io: Io,
  opts: { autoPrune?: "off" | "on"; forget?: string[]; sharedIds?: "off" | "on" } = {}
): Promise<void> {
  const place = await locateRepo(folderOf(globals));
  if (opts.forget !== undefined) {
    forget(
      place.settingsFile,
      opts.forget.flatMap((text) => text.split(","))
    );
  }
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
  const config = await readConfig(globals, place);
  io.out(globals.json ? JSON.stringify(config) : configLines(config, io.color, homedir(), place.inPrimary).join("\n"));
}
