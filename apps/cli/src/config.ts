/**
 * `branchkit config` — the setup every command works with, and where each value comes from.
 * Read-only: `init` is where it changes. It answers without a server and without a saved
 * setup, and never prints the connection string, which carries a password.
 */
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

import { detectInjectionTarget } from "@branchkit/core/env-injection";
import { DEFAULT_INJECTION } from "@branchkit/core/injection-settings";
import { dbNameFromConnectionString } from "@branchkit/core/worktree-naming";
import { getMainWorktreeRoot } from "@branchkit/node/git";
import { createConnector, serverMajorVersion } from "@branchkit/node/pg-client";
import { pgConnectionParams } from "@branchkit/node/pg-connection-url";

import type { Globals, Io } from "./commands";
import {
  assertBaseUrl,
  checkoutRoot,
  type ConnectionCandidate,
  connectionCandidates,
  detectMigration,
  isPrimaryCheckout,
  namingFor,
  pickConnection,
} from "./context";
import { painter, SOURCE_LABELS } from "./init-view";
import { installedToolMajors } from "./pg-tools";
import { type CliSettings, readSettings, settingsPath, shownSettingsPath } from "./settings";

interface Value<T> {
  /** Where the value comes from, as a word a script can match. */
  source: string;
  value: T;
}

export interface Config {
  allowRemote: Value<boolean>;
  /** Null when no connection string was found anywhere. */
  baseDatabase: Value<string> | null;
  /** e.g. `shop_dev_<branch>`; null without a base. */
  branchDatabases: string | null;
  /** The main checkout: where the base's env files are read. */
  checkout: string;
  envFile: Value<string>;
  envKey: Value<string>;
  /** The saved setup's file, whether or not it exists. */
  file: string;
  /** Another database that $DATABASE_URL names, which the source in use overrules; null when there is none. */
  ignoredEnv: string | null;
  migrations: (Value<string> & { path: string }) | null;
  /** The majors of the installed pg_dump/pg_restore. */
  pgTools: Value<number[]>;
  project: string;
  /** Why the saved setup can't be read; null when it can, or when there is none. */
  problem: string | null;
  /** Why the commands refuse this connection (a remote host, say); null when they take it. The server is then not contacted. */
  refused: string | null;
  saved: boolean;
  /** `version`: the server's major, null when it could not be reached. */
  server: (Value<string> & { version: number | null }) | null;
}

const SERVER_WAIT_MS = 2000;

/** The server's major version, or null when it does not answer soon: `config` must not wait on a server. */
const serverMajor = (url: string): Promise<number | null> =>
  Promise.race([serverMajorVersion(createConnector(url, { queryTimeoutMs: SERVER_WAIT_MS })), sleep(SERVER_WAIT_MS, null, { ref: false })]);

export async function readConfig(globals: Globals): Promise<Config> {
  const dir = resolve(globals.worktree ?? process.cwd());
  const file = await settingsPath(dir);
  const worktreePath = await checkoutRoot(dir);
  const mainWorktreeRoot = await getMainWorktreeRoot(worktreePath);
  let saved: CliSettings | null = null;
  let problem: string | null = null;
  try {
    saved = readSettings(file);
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  const candidates = connectionCandidates(globals, mainWorktreeRoot, saved);
  // The same pick as every command; when that takes a server that is down, the first on offer.
  const candidate: ConnectionCandidate | undefined = await pickConnection(candidates, Boolean(globals.allowRemote)).catch(() =>
    candidates.at(0)
  );
  const base = candidate ? dbNameFromConnectionString(candidate.url) : null;
  let address: string | null = null;
  try {
    const { host, port } = pgConnectionParams(candidate?.url ?? "");
    address = `${decodeURIComponent(host)}:${port}`;
  } catch {
    // Not a postgres:// URL: the commands refuse it, and say why.
  }
  const injection = saved?.injection ?? DEFAULT_INJECTION;
  const migration = await detectMigration(mainWorktreeRoot);
  const envUrl = candidates.find((other) => other.source === "env" && other !== candidate);
  const envDb = envUrl ? dbNameFromConnectionString(envUrl.url) : null;
  const allowSaved = Boolean(candidate?.source === "saved" && saved?.allowRemote);
  // The guard every command applies: a host it refuses is never contacted, not even for its version.
  let refused: string | null = null;
  try {
    if (candidate) {
      assertBaseUrl(candidate.url, Boolean(globals.allowRemote || allowSaved));
    }
  } catch (error) {
    refused = error instanceof Error ? error.message : String(error);
  }
  const naming = base === null ? null : namingFor(base);
  return {
    allowRemote: {
      source: globals.allowRemote ? "flag" : allowSaved ? "saved" : "default",
      value: Boolean(globals.allowRemote || allowSaved),
    },
    baseDatabase: candidate && base ? { source: candidate.source, value: base } : null,
    branchDatabases: naming && `${naming.devDbPrefix}<branch>`,
    checkout: mainWorktreeRoot,
    envFile: injection.autoDetect
      ? { source: "detected", value: detectInjectionTarget(worktreePath).targetFile }
      : { source: "saved", value: injection.targetFile ?? "" },
    envKey: { source: saved ? "saved" : "default", value: injection.key ?? "DATABASE_URL" },
    file,
    ignoredEnv: envDb !== null && envDb !== base ? envDb : null,
    migrations:
      migration.type === "none"
        ? null
        : { path: migration.migrationsPath ?? "", source: "detected", value: migration.type === "prisma" ? "Prisma" : "Drizzle" },
    pgTools: {
      source: process.env.BRANCHKIT_PG_DIR ? "env" : saved?.pgBinDir ? "saved" : "found",
      value: installedToolMajors(saved?.pgBinDir),
    },
    problem,
    project: basename(mainWorktreeRoot),
    refused,
    saved: saved !== null,
    server:
      candidate && address
        ? { source: candidate.source, value: address, version: refused === null ? await serverMajor(candidate.url) : null }
        : null,
  };
}

/** The table `config` prints: a row per value, then where it is from. */
export function configLines(config: Config, color: boolean, home: string, inPrimary = true): string[] {
  const paint = painter(color);
  const tilde = (path: string): string => (path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
  // The line above the table already says where the saved setup is.
  const from = (source: string): string => (source === "saved" ? "saved" : (SOURCE_LABELS[source as keyof typeof SOURCE_LABELS] ?? source));
  const { baseDatabase: base, server } = config;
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
    [
      "pg tools",
      config.pgTools.value.join(", ") || paint("yellow", "none found"),
      { env: "from $BRANCHKIT_PG_DIR", found: "found on this machine", saved: "with the folder saved by init" }[config.pgTools.source] ??
        "",
    ],
    [
      "Remote hosts",
      config.allowRemote.value ? "allowed" : "refused",
      { flag: "from --allow-remote" }[config.allowRemote.source] ?? config.allowRemote.source,
    ],
    ...(config.branchDatabases
      ? [["Branch databases", paint("magenta", config.branchDatabases), "from the base's name"] as [string, string, string]]
      : []),
  ];
  const visible = (text: string): number => stripVTControlCharacters(text).length;
  const width = Math.max(...rows.map((row) => visible(row[1])));
  const setup = config.problem
    ? paint("red", "the saved setup can't be read")
    : config.saved
      ? `setup saved in ${tilde(shownSettingsPath(config.file, config.checkout, inPrimary))}`
      : "no setup saved: this is what the commands detect";
  return [
    `${paint("bold", config.project)}  ${paint("dim", setup)}`,
    "",
    ...rows.map(([label, value, note]) =>
      `  ${label.padEnd(18)}${value}${note === "" ? "" : `${" ".repeat(width - visible(value))}  ${paint("dim", note)}`}`.trimEnd()
    ),
    "",
    ...[config.problem, config.refused].flatMap((reason) => (reason ? [paint("red", `✗ ${reason}`)] : [])),
    ...(config.ignoredEnv && base
      ? [
          `${paint("yellow", "!")} $DATABASE_URL names ${config.ignoredEnv}: ignored, ${base.source === "saved" ? "the saved setup" : from(base.source).replace(/^from /, "")} wins`,
        ]
      : []),
    `${paint("dim", config.saved ? "Change any of these with:" : "Save and change these with:")} branchkit init`,
  ];
}

/** `config` — print the setup: human as a table, `--json` as one object without the connection string. */
export async function runConfig(globals: Globals, io: Io): Promise<void> {
  const config = await readConfig(globals);
  const inPrimary = globals.json || (await isPrimaryCheckout(resolve(globals.worktree ?? process.cwd())));
  io.out(globals.json ? JSON.stringify(config) : configLines(config, io.color, homedir(), inPrimary).join("\n"));
}
