/**
 * Everything one invocation needs, resolved with NO required configuration: the repo from
 * git, the connection from `--url` → what `branchkit init` saved (./checkout-settings) →
 * `$DATABASE_URL` → the primary checkout's `.env`,
 * database names derived from the base database in that URL, and the migration
 * adapter auto-detected from the repo. Nothing is read from the desktop app.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix, relative } from "node:path";

import { type DirEntry, type ListDirEntries, memoizeListDirEntries, readDirEntries } from "@branchkit/core/adapters/adapter";
import { ALEMBIC_TEMPLATE, type AlembicSettings, findAlembicPath } from "@branchkit/core/adapters/alembic";
import { findDrizzleMigrationsPath } from "@branchkit/core/adapters/drizzle";
import { findPrismaMigrationsPath } from "@branchkit/core/adapters/prisma";
import { findPrisma8MigrationsPath } from "@branchkit/core/adapters/prisma-8";
import { codeOf, type ErrorCode, RefusalError } from "@branchkit/core/errors";
import type { OnEvent, PgConnector } from "@branchkit/core/pg-ports";
import type { MigrationSettings } from "@branchkit/core/project-schema";
import { dbNameFromConnectionString, defaultNamingForBase, type NamingConfig } from "@branchkit/core/worktree-naming";
import { type DbMeta, hasRecord, kindOf, readDbMeta, readDbMetas, type WorktreeOpsContext } from "@branchkit/core/worktree-ops";
import { findMainBranch, getMainWorktreeRoot } from "@branchkit/node/git";
import { ALEMBIC_CONFIG, alembicCommand, commandDir } from "@branchkit/node/package-dir";
import { connectionStringForDb, createConnector, serverMajorVersion } from "@branchkit/node/pg-client";
import { pgConnectionParams, serverAddressOf } from "@branchkit/node/pg-connection-url";
import { keepCounters, shareCounters } from "@branchkit/node/shared-counters";
import { createSnapshotSync } from "@branchkit/node/snapshot-sync";
import { readWorktreeIdentity, type WorktreeIdentityInfo } from "@branchkit/node/worktree-link";
import { createWorktreeOpsContext } from "@branchkit/node/worktree-ops-factory";
import { parse } from "pg-connection-string";

import { type CheckoutSettings, type CloneSettings, loadSettings } from "./checkout-settings";
import { connectionsIn, envFiles, isOtherMode, LOOPBACK_HOSTS, normalHost, readEnvValue } from "./env-refs";
import { folderOf } from "./io";
import { tilde } from "./output/text";
import { localToolsIssue, pgToolsRoot, type ToolsFor, type ToolsIssue } from "./pg-tools";
import { notInRepoError, SETTINGS_FILENAME, settingsIn, shownSettingsPath } from "./settings";

export interface CliContext {
  /** The server may be another machine: asked for now, or saved by `init`. */
  allowRemote: boolean;
  connectionStringForDb(dbName: string): string;
  ctx: WorktreeOpsContext;
  /** Close the pooled maintenance connection. */
  dispose(): Promise<void>;
  /** Installed pg_dump/pg_restore that can't serve this server (re-checked on each call), or null. */
  toolsIssue(): ToolsIssue | null;
  /** True in the repo's primary checkout. */
  inPrimary: boolean;
  mainWorktreeRoot: string;
  /** The migrations that everything is checked with: those in the primary checkout. */
  migration: FoundMigrations;
  naming: NamingConfig;
  settings: CloneSettings;
  /** The setup saved by `init`, whether or not it exists. */
  settingsFile: string;
  /** Where the connection string was found, for an error about it; null when it was given with the command. */
  urlFrom: string | null;
  /** The top of the checkout, wherever in it the command runs. */
  worktreePath: string;
}

/** What the primary checkout is on while that works on the base; null when its branch has a database of its own. */
export async function primaryOnBase({ mainWorktreeRoot }: CliContext): Promise<{ branch: string | null } | null> {
  const { branch, worksOnBase } = await readWorktreeIdentity(mainWorktreeRoot);

  return worksOnBase ? { branch } : null;
}

/** The branch whose work the base has, as far as git can tell. */
export async function mainBranch({ mainWorktreeRoot }: Pick<CliContext, "mainWorktreeRoot">): Promise<string | null> {
  return (await findMainBranch(mainWorktreeRoot))?.name ?? null;
}

/** What it takes to point env files to a database: known without the server (`ctx`), once a setup is saved. */
export type EnvContext = Pick<CliContext, "connectionStringForDb" | "mainWorktreeRoot" | "naming" | "settings" | "worktreePath"> &
  Partial<Pick<CliContext, "ctx">>;

export interface ConnectionTargets {
  /** Every host the string can reach, through either consumer. */
  hosts: string[];
  /** True when the driver and the pg tools resolve the same host and port. */
  sameServer: boolean;
}

/**
 * Where a connection string leads. It has TWO consumers that parse it differently:
 * node-postgres (pg-connection-string: a `?host=`/`?port=` parameter overrides the
 * URL's authority, and a missing one falls back to $PGHOST/$PGPORT) runs the SQL,
 * while pg_dump/pg_restore get the URL's own hostname and port (pgConnectionParams).
 * Both are resolved here, so a guard can never check one and connect to the other.
 * Null when the string is not a URL both can parse.
 */
export function connectionTargets(
  connectionString: string,
  env: Record<string, string | undefined> = process.env
): ConnectionTargets | null {
  try {
    // Only host and port matter here. For the rest, the parser would read certificate files and print warnings.
    const url = new URL(connectionString);

    for (const name of [...url.searchParams.keys()].filter((param) => param.startsWith("ssl"))) {
      url.searchParams.delete(name);
    }

    const driver = parse(url.toString()) as unknown as Record<string, unknown>;
    const tools = pgConnectionParams(connectionString);
    const driverHost = String(driver.host || env.PGHOST || "localhost");
    const driverPort = Number(driver.port) || Number(env.PGPORT) || 5432;

    return {
      hosts: [driverHost, tools.host, ...(driver.hostaddr ? [String(driver.hostaddr)] : [])],
      sameServer: driverHost.toLowerCase() === tools.host.toLowerCase() && driverPort === tools.port,
    };
  } catch {
    return null;
  }
}

/** `host:port` of a connection string; null when it is not a postgres:// URL. */
export function serverAddress(url: string): string | null {
  try {
    return serverAddressOf(pgConnectionParams(url));
  } catch {
    return null;
  }
}

/** True when every host is this machine (TCP loopback or a unix socket). */
export function isLocalTargets(targets: ConnectionTargets): boolean {
  return targets.hosts.every((host) => host.startsWith("/") || LOOPBACK_HOSTS.has(host.toLowerCase()));
}

export interface RepoPlace {
  /** As read when this was looked up. */
  identity: WorktreeIdentityInfo;
  /** True in the primary checkout. */
  inPrimary: boolean;
  mainWorktreeRoot: string;
  settingsFile: string;
  /**
   * The top of the checkout `dir` is in: env files are found and written from there, also when a command runs in a
   * folder inside it. The git dir in a bare repository.
   */
  worktreePath: string;
}

/** Where in its repo the checkout with this identity is. */
export async function placeOf(identity: WorktreeIdentityInfo): Promise<RepoPlace> {
  const { commonDir, isPrimary, path } = identity;

  return {
    identity,
    inPrimary: isPrimary,
    mainWorktreeRoot: isPrimary ? path : await getMainWorktreeRoot(path),
    settingsFile: settingsIn(commonDir),
    worktreePath: path,
  };
}

/** Where in a repo `dir` is. */
export async function locateRepo(dir: string): Promise<RepoPlace> {
  const identity = await readWorktreeIdentity(dir).catch(() => {
    throw notInRepoError(dir);
  });

  return placeOf(identity);
}

/** The base that a saved connection string names. One without a database is never saved, nor read back. */
export const savedBaseName = (url: string): string => dbNameFromConnectionString(url) as string;

/** The context for the env files of a checkout, from the saved setup alone; null when none is saved. */
export async function savedEnvContext(place: RepoPlace): Promise<EnvContext | null> {
  const { mainWorktreeRoot, worktreePath } = place;
  const settings = await loadSettings(place);
  const { saved } = settings;

  return (
    saved && {
      connectionStringForDb: (dbName) => connectionStringForDb(saved.url, dbName),
      mainWorktreeRoot,
      naming: defaultNamingForBase(savedBaseName(saved.url)),
      settings,
      worktreePath,
    }
  );
}

/**
 * The base by the saved setup or an env file, without the server; null when neither names one that Branchkit can work with. Not by
 * $DATABASE_URL: that can be a branch's, and only the server tells.
 */
export async function baseByFiles(opts: { allowRemote?: boolean; url?: string }, place: RepoPlace): Promise<string | null> {
  const settings = await loadSettings(place);
  const candidates = await connectionCandidates({ url: opts.url }, place.mainWorktreeRoot, settings);
  const found = candidates.find(({ source }) => source !== "env");

  try {
    return found === undefined ? null : assertBaseUrl(found.url, Boolean(opts.allowRemote || settings.saved?.allowRemote));
  } catch {
    return null;
  }
}

/** The migration tool of a repo, with the folder that gave it away. */
type FoundMigrations = AlembicSettings | { type: "none" } | (Exclude<MigrationSettings, { type: "none" }> & { migrationsPath: string });

/** How a migration folder names the database that it is for: in Prisma's lock file, or in Drizzle's journal or snapshots. */
const DATABASE = /(?:^\s*provider\s*=|"dialect"\s*:)\s*"([^"]+)"/m;

/** What Prisma, Drizzle and SQLAlchemy call Postgres. */
const POSTGRES = new Set(["pg", "postgres", "postgresql"]);

/** The database that the config of Alembic for the folder at `path` names. A new one has `driver://`, which is none, and most projects say it in Python. */
async function alembicDatabase(root: string, path: string): Promise<string | undefined> {
  const { dir } = commandDir(root, relative(root, path), "alembic");
  const config = await readFile(join(root, dir, ALEMBIC_CONFIG), "utf8").catch(() => "");

  return /^sqlalchemy\.url\s*=\s*(?!driver:)(\w+)(?:\+\w+)?:/m.exec(config)?.[1];
}

/** Whether the folder at `path`, with `entries`, says that its migrations are for another database than Postgres, such as SQLite. */
async function isForOtherDatabase(root: string, path: string, entries: DirEntry[]): Promise<boolean> {
  const files = entries.filter(({ isDirectory, name }) => !isDirectory && ["_journal.json", "migration_lock.toml"].includes(name));
  // Since 1.0, Drizzle has it in the snapshot of each migration. They are all for the same one.
  const migration = entries.find(({ isDirectory, name }) => isDirectory && /^\d{14}_/.test(name));

  if (entries.some(({ name }) => name === ALEMBIC_TEMPLATE)) {
    const script = await readFile(join(path, "env.py"), "utf8").catch(() => "");

    // What the config says can be a placeholder then.
    if (/\b(?:environ|getenv|set_main_option)\b/.test(script)) {
      return false;
    }

    return !POSTGRES.has((await alembicDatabase(root, path)) ?? "postgresql");
  }

  for (const file of [...files.map(({ name }) => name), ...(migration ? [`${migration.name}/snapshot.json`] : [])]) {
    // One that can't be read says nothing.
    const database = DATABASE.exec(await readFile(join(path, file), "utf8").catch(() => ""))?.[1];

    if (database !== undefined && !POSTGRES.has(database)) {
      return true;
    }
  }

  return false;
}

/** `list` for a search after migrations in the checkout at `root`: a folder of them that is for another database than Postgres looks empty. */
export const listForPostgres =
  (root: string, list: ListDirEntries): ListDirEntries =>
  async (path) => {
    const entries = await list(path);

    return (await isForOtherDatabase(root, path, entries)) ? [] : entries;
  };

type FindMigrations = (repoDir: string, list: ListDirEntries, isListed?: boolean) => Promise<string | null>;

/** `find` in `folder` of the repo alone, however deep that is. */
async function findInFolder(find: FindMigrations, repoDir: string, folder: string, list: ListDirEntries): Promise<string | null> {
  // Some are told by the folder that theirs is in: Prisma 8 has them in `migrations/app`.
  const start = folder.split("/").slice(0, -2).join("/");

  const listOnTheWay = async (path: string): Promise<DirEntry[]> => {
    const at = relative(repoDir, path);

    if (at === folder || at.startsWith(`${folder}/`)) {
      return list(path);
    }

    const isOnTheWay = at === "" || folder.startsWith(`${at}/`);

    const next = join(repoDir, folder)
      .slice(path.length + 1)
      .split("/")[0];

    return isOnTheWay ? (await list(path)).filter(({ name }) => name === next) : [];
  };

  const found = await find(join(repoDir, start), listOnTheWay, true);

  return found && posix.join(start, found);
}

/** The migrations of a repo: the first there are, or those in `folder`. */
export async function detectMigration(repoDir: string, folder?: string): Promise<FoundMigrations> {
  const memo = memoizeListDirEntries(listForPostgres(repoDir, readDirEntries));

  const search = (find: FindMigrations, at = folder): Promise<string | null> =>
    at === undefined ? find(repoDir, memo) : findInFolder(find, repoDir, at, memo);

  const [prisma8, prisma, drizzle, alembic] = await Promise.all([
    search(findPrisma8MigrationsPath),
    search(findPrismaMigrationsPath),
    search(findDrizzleMigrationsPath),
    // People can name the folder with the migrations too.
    search(findAlembicPath, folder?.replace(/\/versions$/, "")),
  ]);

  if (prisma8) {
    // Those of Prisma 7, that the project comes from, are in a folder of their own.
    const prisma7 = prisma ?? (await findPrismaMigrationsPath(repoDir, memo));

    return { migrationsPath: prisma8, prisma7MigrationsPath: prisma7 ?? undefined, type: "prisma", version: 8 };
  }

  if (prisma) {
    return { migrationsPath: prisma, type: "prisma" };
  }

  if (drizzle) {
    return { migrationsPath: drizzle, type: "drizzle" };
  }

  return alembic ? { command: alembicCommand(repoDir, alembic), migrationsPath: alembic, type: "alembic" } : { type: "none" };
}

/** Why nothing can be checked with the migrations that the project names; null when it can, or when it names none. */
export const migrationsProblem = (migration: FoundMigrations, { migrations }: CheckoutSettings): string | null =>
  migrations !== undefined && migration.type === "none"
    ? `there are no Prisma, Drizzle or Alembic migrations for Postgres in ${migrations}, which ${SETTINGS_FILENAME} names as their folder`
    : null;

/** What `config` and `init` call the migration tool. */
export function migrationToolName(migration: Exclude<FoundMigrations, { type: "none" }>): string {
  if (migration.type === "alembic") {
    return "Alembic";
  }

  if (migration.type === "drizzle") {
    return "Drizzle";
  }

  return migration.version === 8 ? "Prisma 8" : "Prisma";
}

/** A connection string this invocation could use, and where it came from. */
export interface ConnectionCandidate {
  /** The env file it is from, relative to the primary checkout. */
  file?: string;
  /** For one that {@link elsewhereCandidates} found: the variable that names its database, and whether that holds the URL. */
  named?: { isUrl: boolean; key: string };
  source: "dotenv" | "env" | "flag" | "saved";
  url: string;
}

/** The primary checkout's env files that can name the base, in order. */
const BASE_ENV_FILES = [".env", ".env.local", ".env.development.local", ".env.development", ".envrc"];

/** Those files, after the one that the project names: another app's can have the same variable. */
const baseEnvFiles = ({ envFile: { source, value } }: CheckoutSettings): string[] => [
  ...new Set([...(source === "project" && value !== null ? [value] : []), ...BASE_ENV_FILES]),
];

/** The server of a usable connection string, however this machine is called in it. */
export function serverKey(url: string): string {
  const { host, port } = pgConnectionParams(url);

  return `${normalHost(host)}:${port}`;
}

/** Server and database of a connection string: two that share it name the same family of databases. */
export const familyKey = (url: string): string => `${serverKey(url)}/${dbNameFromConnectionString(url)}`;

/** One of `candidates` for each database that a connection string names in full: the first that names it. */
function firstOfEach(candidates: ConnectionCandidate[]): ConnectionCandidate[] {
  const found = new Map<string, ConnectionCandidate>();

  for (const candidate of candidates) {
    if (serverAddress(candidate.url) !== null && dbNameFromConnectionString(candidate.url) !== null) {
      const key = familyKey(candidate.url);

      found.set(key, found.get(key) ?? candidate);
    }
  }

  return [...found.values()];
}

/** The databases that `files`, the env files of the project, name in the variable in a package: one connection string for each. */
function packageCandidates(mainWorktreeRoot: string, envKey: string, files: string[]): ConnectionCandidate[] {
  return firstOfEach(
    files
      .filter((path) => dirname(path) !== "." && !isOtherMode(path))
      .flatMap((file) => {
        const url = readEnvValue(join(mainWorktreeRoot, file), envKey);

        // One with another variable in it can't be read here.
        return url === null || url.includes("${") ? [] : [{ file, source: "dotenv" as const, url }];
      })
  );
}

/**
 * The databases that `files`, the env files of the project, name without the variable: in a Postgres URL under another name, or
 * in separate parts such as `DB_HOST` and `DB_DATABASE`. One connection string for each.
 */
export function elsewhereCandidates(mainWorktreeRoot: string, files: string[]): ConnectionCandidate[] {
  return firstOfEach(
    [...new Set(files.map((file) => dirname(file)))].flatMap((dir) => {
      const inDir = files.filter((file) => dirname(file) === dir);

      return connectionsIn(mainWorktreeRoot, inDir).map(({ file, url, ...named }) => ({ file, named, source: "dotenv" as const, url }));
    })
  );
}

/**
 * The databases that the project names where {@link connectionCandidates} looks last: those of its packages, and with
 * `elsewhere`, when they name none, those of {@link elsewhereCandidates}.
 */
export async function namedCandidates(mainWorktreeRoot: string, envKey: string, elsewhere = false): Promise<ConnectionCandidate[]> {
  const files = await envFiles(mainWorktreeRoot);
  const inPackages = packageCandidates(mainWorktreeRoot, envKey, files);

  return inPackages.length > 0 || !elsewhere ? inPackages : elsewhereCandidates(mainWorktreeRoot, files);
}

/**
 * Every connection string on offer, in precedence order. `envKey`: when it is not the one that is set. One of a package only
 * when nothing else says it, and all packages that have one agree. `elsewhere`: for `init`, which shows and saves what it
 * finds, also one that {@link elsewhereCandidates} gives.
 */
export async function connectionCandidates(
  opts: { elsewhere?: boolean; envKey?: string; url?: string },
  mainWorktreeRoot: string,
  { main, saved }: Pick<CloneSettings, "main" | "saved">
): Promise<ConnectionCandidate[]> {
  const envKey = opts.envKey ?? main.envKey.value;

  const all: Array<Omit<ConnectionCandidate, "url"> & { url: string | null | undefined }> = [
    { source: "flag", url: opts.url },
    { source: "saved", url: saved?.url },
    { source: "env", url: process.env.DATABASE_URL },
    ...baseEnvFiles(main).map((file) => ({
      file,
      source: "dotenv" as const,
      url: readEnvValue(join(mainWorktreeRoot, file), envKey),
    })),
  ];

  const found = all.filter((candidate): candidate is ConnectionCandidate => Boolean(candidate.url));
  const named = found.every(({ source }) => source === "env") ? await namedCandidates(mainWorktreeRoot, envKey, opts.elsewhere) : [];

  return named.length === 1 ? [...found, ...named] : found;
}

/** The names derived from a base called `name`; null when it can't be one (`my-app`: only letters, digits and underscores are safe in the statements). */
export function namingFor(name: string): NamingConfig | null {
  try {
    return defaultNamingForBase(name);
  } catch {
    return null;
  }
}

/** A database name that Branchkit can work with. */
const SAFE_NAME = /^\w+$/;

/** The base database a connection string names; refuses a string that is unusable, ambiguous or remote. */
export function assertBaseUrl(connectionString: string, allowRemote: boolean): string {
  const baseDbName = dbNameFromConnectionString(connectionString);

  if (!baseDbName) {
    throw new RefusalError("connection string must be a postgres:// URL that includes a database name (used as the base database)", {
      code: "BAD_CONNECTION_STRING",
    });
  }

  const targets = connectionTargets(connectionString);

  if (targets === null) {
    throw new RefusalError("the connection string can't be read — write a % in its user, password or parameters as %25", {
      code: "BAD_CONNECTION_STRING",
    });
  }

  if (!targets.sameServer) {
    throw new RefusalError(
      "the connection string is ambiguous — its host/port parameters (or $PGHOST/$PGPORT) send SQL and pg_dump/pg_restore to different servers. Put the host and port in the URL itself: postgres://host:port/database",
      { code: "BAD_CONNECTION_STRING" }
    );
  }

  // Every verb here creates databases and disconnects clients, which is only ever
  // expected on a developer's own machine.
  if (!(allowRemote || isLocalTargets(targets))) {
    const service = targets.hosts.find((host) => /^[a-z][\w-]*$/i.test(host) && !LOOPBACK_HOSTS.has(host.toLowerCase()));

    if (service !== undefined) {
      // The name comes from a file of the project, and people run this command: only one that means nothing to a shell goes in.
      const name = SAFE_NAME.test(baseDbName) ? baseDbName : "database";

      throw new RefusalError(
        `the connection string points at "${service}", which looks like the name of a container. From this computer that server is usually at localhost, on the port it publishes: \`branchkit init --url postgres://user:password@localhost:5432/${name}\`. Pass --allow-remote when "${service}" can be reached from here, such as inside a dev container`,
        { code: "REMOTE_SERVER" }
      );
    }

    throw new RefusalError(
      "the connection string points at a remote host — branchkit branches a local dev Postgres. Pass --allow-remote if this host really is your own dev server (e.g. a container's service name)",
      { code: "REMOTE_SERVER" }
    );
  }

  // A name the branch databases can't be derived from is refused here too, before anything relies on it.
  if (!SAFE_NAME.test(baseDbName)) {
    throw new RefusalError(
      `the database "${baseDbName}" can't be the base: Branchkit only works with names of letters, digits and underscores. Rename it, for example to ${baseDbName.replaceAll(/\W+/g, "_")}, and change the connection string`,
      { code: "BAD_NAME" }
    );
  }

  defaultNamingForBase(baseDbName);

  return baseDbName;
}

/** A copy that Branchkit made to work with: a branch, checkpoint, shadow or snapshot database, never a base. */
export const isDerivedDb = (meta: DbMeta): boolean => hasRecord(meta) && ![undefined, "backup", "base"].includes(kindOf(meta));

/** Why `name`, for which {@link isDerivedDb} holds, can't be the base. */
export const derivedBaseError = (name: string): RefusalError =>
  new RefusalError(
    `"${name}" is a Branchkit branch database, not your base — the connection string must point at the base dev database (pass --url, or fix DATABASE_URL)`,
    { code: "BAD_BASE" }
  );

/** Whether `name` is one a branch of the base in `baseUrl` would get: all that tells a branch database once it is dropped. */
export function isBranchNameOf(name: string, baseUrl: string): boolean {
  const naming = namingFor(dbNameFromConnectionString(baseUrl) ?? "");

  return naming !== null && name !== naming.baseDbName && name.startsWith(naming.devDbPrefix);
}

/**
 * True when the first candidate is a $DATABASE_URL that names a branch database and
 * another source is left to find the base: a shell that loaded a worktree's env file
 * (direnv), or a command started by `run`, hands its own branch back this way. Also
 * after `rm`: a database that is gone has no provenance, but its name is one of the next base's branches.
 */
async function leaksBranch(candidates: ConnectionCandidate[], allowRemote: boolean): Promise<boolean> {
  const [first, next] = candidates;

  if (first?.source !== "env" || next === undefined) {
    return false;
  }

  const connector = createConnector(first.url);
  const name = assertBaseUrl(first.url, allowRemote);
  const meta = (await readDbMetas(connector, [name])).get(name);

  return meta === undefined ? isBranchNameOf(name, next.url) : isDerivedDb(meta);
}

/** The connection string every command uses: the first on offer, unless that one is a leaked branch URL. */
export async function pickConnection(candidates: ConnectionCandidate[], allowRemote: boolean): Promise<ConnectionCandidate | undefined> {
  return (await leaksBranch(candidates, allowRemote)) ? candidates[1] : candidates.at(0);
}

/** Where `candidate` is from, for a list of several: its env file, and the variable when that is not the one that is set. */
export const candidatePlace = ({ file, named }: Pick<ConnectionCandidate, "file" | "named">): string =>
  named ? `${named.key} in ${file}` : String(file);

/** For when no base was found: refuse a project whose env files name several databases, with what they are. `elsewhere`: as in {@link namedCandidates}. */
export async function refuseSeveralBases(mainWorktreeRoot: string, envKey: string, elsewhere = false): Promise<void> {
  const candidates = await namedCandidates(mainWorktreeRoot, envKey, elsewhere);

  if (candidates.length > 0) {
    throw new RefusalError(
      `this project has several databases: ${candidates.map((candidate) => `${savedBaseName(candidate.url)} ${candidate.named ? "by" : "in"} ${candidatePlace(candidate)}`).join(", ")}. Choose the one that branches start from: \`branchkit init\` in a terminal lists them, \`branchkit init --url <url>\` takes one`,
      { code: "NO_CONNECTION_STRING" }
    );
  }
}

/** The settings file as a person is shown it. */
export const shownSettings = ({
  inPrimary,
  mainWorktreeRoot,
  settingsFile,
}: Pick<RepoPlace, "inPrimary" | "mainWorktreeRoot" | "settingsFile">): string =>
  tilde(shownSettingsPath(settingsFile, mainWorktreeRoot, inPrimary), homedir());

/** Where to change the connection string of `candidate`, for an error about it; null when it was given with the command. */
function whereFrom(
  { file = "", source }: ConnectionCandidate,
  place: Pick<RepoPlace, "inPrimary" | "mainWorktreeRoot" | "settingsFile">
): string | null {
  const places: Record<ConnectionCandidate["source"], string | null> = {
    dotenv: place.inPrimary ? file : tilde(join(place.mainWorktreeRoot, file), homedir()),
    env: "$DATABASE_URL",
    flag: null,
    saved: `the saved setup, ${shownSettings(place)}. \`branchkit init --url <url>\` changes it`,
  };

  return places[source] && `The connection string is from ${places[source]}`;
}

/** What can be wrong with a connection string itself. */
const ABOUT_THE_URL: readonly ErrorCode[] = [
  "BAD_BASE",
  "BAD_CONNECTION_STRING",
  "BAD_NAME",
  "NO_BASE",
  "REMOTE_SERVER",
  "UNREACHABLE_SERVER",
];

/** Runs `fn`, and has an error with one of `codes` say where the connection string is `from`. So does a login that is refused. */
async function sayingFrom<T>(from: string | null, codes: readonly ErrorCode[], fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    // Postgres' own codes for that start with 28.
    if (
      from !== null &&
      error instanceof Error &&
      (codes.includes(codeOf(error)) || String((error as { code?: unknown }).code).startsWith("28"))
    ) {
      error.message += `\n${from}`;
    }

    throw error;
  }
}

/** Whether Postgres refused something to the role, however far down in `error` that is. */
const isNotAllowed = (error: unknown): boolean =>
  error instanceof Error && ((error as { code?: unknown }).code === "42501" || isNotAllowed(error.cause));

/** The role of the connection when it may not create databases; null when it may. */
async function roleWithoutDatabases(connector: PgConnector): Promise<string | null> {
  const { rows } = await connector.withClient("postgres", (client) =>
    client.query<{ name: string }>("SELECT rolname AS name FROM pg_roles WHERE rolname = current_user AND NOT (rolcreatedb OR rolsuper)")
  );

  return rows.at(0)?.name ?? null;
}

/** Run `fn` with this invocation's context, always releasing the connection. */
export async function withContext<T>(
  opts: Parameters<typeof buildContext>[0],
  onEvent: OnEvent,
  fn: (context: CliContext) => Promise<T>
): Promise<T> {
  const context = await buildContext(opts, onEvent);

  try {
    return await sayingFrom(context.urlFrom, ["NO_BASE"], () => fn(context));
  } catch (error) {
    const role = isNotAllowed(error) ? await roleWithoutDatabases(context.ctx.connector).catch(() => null) : null;

    if (role !== null) {
      throw new RefusalError(
        `the Postgres user "${role}" may not create databases, and Branchkit makes one for each branch. Allow it once, as a superuser: ALTER ROLE "${role}" CREATEDB`,
        { cause: error, code: "MISSING_RIGHTS" }
      );
    }

    throw error;
  } finally {
    await context.dispose();
  }
}

/** `place`: where `worktree` is, when the caller knows. */
export async function buildContext(
  opts: { allowRemote?: boolean; place?: RepoPlace; url?: string; worktree?: string },
  onEvent: OnEvent
): Promise<CliContext> {
  const place = opts.place ?? (await locateRepo(folderOf(opts)));
  const { mainWorktreeRoot, worktreePath } = place;
  // With --url the saved setup still says which env file to write, just not where to connect.
  const settings = await loadSettings(place);
  const { main } = settings;

  for (const warning of settings.at(worktreePath).project?.warnings ?? []) {
    onEvent({ data: `warning: ${warning}`, type: "log" });
  }

  const candidates = await connectionCandidates(opts, mainWorktreeRoot, settings);

  if (candidates.length === 0) {
    const { envKey } = main;

    await refuseSeveralBases(mainWorktreeRoot, envKey.value);
    const here = settings.at(worktreePath).envKey;

    const onlyHere =
      here.source === "project" && here.value !== envKey.value
        ? `. The ${here.value} of this branch's ${SETTINGS_FILENAME} only counts here once that is on the main branch: until then, run \`branchkit init --env-key ${here.value}\``
        : "";

    throw new RefusalError(
      `no connection string found — run \`branchkit init\`, pass --url, set DATABASE_URL, or add a ${envKey.value} line to ${join(mainWorktreeRoot, baseEnvFiles(main)[0])}${onlyHere}`,
      { code: "NO_CONNECTION_STRING" }
    );
  }

  const candidate = (await sayingFrom(whereFrom(candidates[0], place), ABOUT_THE_URL, () =>
    pickConnection(candidates, Boolean(opts.allowRemote))
  )) as ConnectionCandidate;

  const urlFrom = whereFrom(candidate, place);

  return sayingFrom(urlFrom, ABOUT_THE_URL, () => openContext(opts, place, settings, candidate, urlFrom, onEvent));
}

/** The context for the connection string of `candidate`. */
async function openContext(
  opts: { allowRemote?: boolean },
  { inPrimary, mainWorktreeRoot, settingsFile, worktreePath }: RepoPlace,
  settings: CloneSettings,
  candidate: ConnectionCandidate,
  urlFrom: string | null,
  onEvent: OnEvent
): Promise<CliContext> {
  const { main, saved } = settings;
  const connectionString = candidate.url;
  const allowRemote = Boolean(opts.allowRemote || (candidate.source === "saved" && saved?.allowRemote));
  const baseDbName = assertBaseUrl(connectionString, allowRemote);
  const naming = defaultNamingForBase(baseDbName);
  const migration = await detectMigration(mainWorktreeRoot, main.migrations);
  const problem = migrationsProblem(migration, main);

  if (problem !== null) {
    onEvent({ data: `warning: ${problem}. Until that is right, promote and merge refuse`, type: "log" });
  }

  // The server is probed once the connector exists, below; tools are only resolved after that.
  const tools: ToolsFor = { dir: saved?.pgBinDir, serverMajor: null, url: connectionString };

  const { connector, ctx } = createWorktreeOpsContext({
    connectionString,
    migration,
    naming,
    onEvent,
    // allowExitOnIdle: a parked maintenance connection must not hold the process open.
    pool: { allowExitOnIdle: true, idleTimeoutMillis: 10_000 },
    snapshotSync: createSnapshotSync,
    // A getter: tools are only resolved (and PATH probed) by commands that dump/restore.
    tools: {
      get pgRootDir() {
        return pgToolsRoot(tools);
      },
    },
  });

  ctx.keepCounters = async (from, to) => {
    const reason = await keepCounters(connectionString, from, to);

    // Asked again after the swap, from the backup. It was said then.
    if (reason !== null && from === baseDbName) {
      onEvent({ data: `note: from now on, the branch databases that exist give out ids by themselves: ${reason}`, type: "log" });
    }
  };

  if (saved?.sharedIds) {
    ctx.shareCounters = async (dbName) => {
      const reason = await shareCounters(connectionString, baseDbName, dbName);

      if (reason !== null) {
        onEvent({
          data: `note: this database gives out ids by itself, so new rows can get an id that a row elsewhere has too: ${reason}. To not try this again: branchkit config set shared-ids off`,
          type: "log",
        });
      }
    };
  }

  // `new` writes a BRANCH database's URL into .env.local, and whatever loads that file
  // into the shell (direnv, an agent harness) hands it back here as $DATABASE_URL.
  // Taking it as base would grow a nested family (a snapshot of the branch, then
  // `<branch>_dev_<branch>`), so a database carrying clone provenance is never a base.
  const baseMeta = await readDbMeta(connector, baseDbName);

  if (isDerivedDb(baseMeta)) {
    await connector.end();

    throw derivedBaseError(baseDbName);
  }

  tools.serverMajor = await serverMajorVersion(connector);

  return {
    allowRemote,
    connectionStringForDb: (dbName) => connectionStringForDb(connectionString, dbName),
    ctx,
    toolsIssue: () => localToolsIssue(tools),
    dispose: () => connector.end(),
    inPrimary,
    mainWorktreeRoot,
    migration,
    naming,
    settings,
    settingsFile,
    urlFrom,
    worktreePath,
  };
}
