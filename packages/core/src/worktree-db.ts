/**
 * Per-worktree dev database helper.
 *
 * Problem: every git worktree shares one local Postgres DB. The moment one
 * branch runs a Prisma migration it mutates the schema the others rely on,
 * producing migration-history conflicts and schema drift.
 *
 * Solution: give each worktree its own database, cloned from a snapshot of your
 * complete local dev data. Because the seed is only a thin slice, the snapshot DB
 * is a full copy of `acme_development` (your accumulated local data),
 * refreshed on demand. New worktree DBs are created with
 * `CREATE DATABASE ... TEMPLATE snapshot`, which is a fast filesystem copy that
 * carries all rows along — and never touches your running dev DB.
 *
 * Commands:
 *   refresh                 Rebuild the snapshot DB from BASE_DB (live-safe pg_dump | pg_restore)
 *   backup                  Snapshot BASE_DB to acme_development_bak_<timestamp>
 *   drop-backup <name>      Drop a timestamped backup database (refuses non-backup names)
 *   create [name]           Create acme_dev_<name> from snapshot + patch this worktree's .env (destructive: re-clones)
 *   ensure [name]           Idempotent create: clone from snapshot only if missing, else just patch .env (used by worktree setup)
 *   drop    [name]          Drop acme_dev_<name>
 *   promote [name] [--yes]  Replace BASE_DB + snapshot with this branch's DB (backs up base first)
 *   list                    List all acme_dev_* databases
 *
 * `name` defaults to the current git branch (slugified). Run from inside the
 * worktree you want to provision.
 *
 * Connection details (host/port/user/password) are read from DATABASE_URL in
 * this worktree's root .env. Postgres client tooling runs inside an ephemeral
 * `postgres:16` container talking to host.docker.internal, so no host-side
 * psql/pg_dump install is required and it works regardless of compose project.
 *
 * Env overrides:
 *   DATABASE_URL       connection to the local Postgres (preferred over the repo's .env)
 *   WORKTREE_REPO_DIR  git repo whose worktrees are managed (or pass --repo <dir>)
 *   BASE_DB            source DB for snapshot      (default: acme_development)
 *   PG_IMAGE           client image                 (default: postgres:16)
 *
 * Usage:
 *   pnpm --filter=@pg-worktrees/core worktree:db:create
 *   pnpm --filter=@pg-worktrees/core worktree:db:refresh
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { assessMigrationStatus, listOnDiskMigrations, migrationsBehind } from "./worktree-migrations";
import {
  BACKUP_INFIX,
  BASE_DB,
  backupDbName,
  DEV_DB_PREFIX,
  isBackupDbName,
  MAX_IDENTIFIER_LENGTH,
  SNAPSHOT_DB,
  slugifyBranch,
} from "./worktree-naming";

const PG_IMAGE = process.env.PG_IMAGE ?? "postgres:16";
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_]+$/;

/**
 * Database names are interpolated into SQL that psql executes as multiple
 * statements, so anything not matching a plain identifier is rejected up front.
 * Branch-derived names are already sanitized by slugifyBranch(); this guards the
 * env-provided BASE_DB override too.
 */
function assertSafeIdentifier(label: string, value: string): void {
  if (!IDENTIFIER_PATTERN.test(value) || value.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`invalid ${label}: "${value}" — only letters, digits, and underscores (max ${MAX_IDENTIFIER_LENGTH}) are allowed`);
  }
}

interface Connection {
  host: string;
  password: string;
  port: string;
  user: string;
}

/** `git -C <dir>` prefix for the managed repository (empty = the current directory). */
function repoDirArgs(repoDir?: string): string[] {
  return repoDir ? ["-C", repoDir] : [];
}

function getWorktreeRoot(repoDir?: string): string {
  return execFileSync("git", [...repoDirArgs(repoDir), "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
}

/**
 * Absolute path of the primary worktree (the first entry of `git worktree list`).
 * Promote safety must compare against the main checkout's migration files, which is
 * the primary worktree — not necessarily the directory this process runs in.
 */
function getMainWorktreeRoot(repoDir?: string): string {
  const out = execFileSync("git", [...repoDirArgs(repoDir), "worktree", "list", "--porcelain"], { encoding: "utf8" });
  const first = out.split("\n").find((line) => line.startsWith("worktree "));
  return first ? first.slice("worktree ".length).trim() : getWorktreeRoot(repoDir);
}

/** Current branch of an arbitrary worktree directory (works for worktrees stored anywhere). */
function getBranchForPath(worktreePath: string): string {
  return execFileSync("git", ["-C", worktreePath, "rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
  }).trim();
}

function readEnvLine(envPath: string): { content: string; line: string } {
  const content = readFileSync(envPath, "utf8");
  const line = content.split("\n").find((l) => /^\s*DATABASE_URL\s*=/.test(l));
  if (!line) {
    throw new Error(`DATABASE_URL not found in ${envPath}`);
  }
  return { content, line };
}

function parseDatabaseUrl(rawUrl: string): { url: URL; connection: Connection } {
  const url = new URL(rawUrl.replace(/^["']|["']$/g, ""));
  return {
    url,
    connection: {
      host: url.hostname,
      port: url.port || "5432",
      user: decodeURIComponent(url.username) || "postgres",
      password: decodeURIComponent(url.password),
    },
  };
}

function getConnection(envPath: string): Connection {
  const { line } = readEnvLine(envPath);
  const match = line.match(/^\s*DATABASE_URL\s*=\s*(\S+)/);
  if (!match) {
    throw new Error(`could not parse DATABASE_URL in ${envPath}`);
  }
  return parseDatabaseUrl(match[1]).connection;
}

/**
 * Prefer DATABASE_URL from the environment (loaded via dotenv by the package scripts),
 * falling back to reading the managed repo's .env. This decouples the connection from
 * the repo being managed, so the tool can point at a different checkout than its own.
 */
function resolveConnection(processRoot: string): Connection {
  const fromEnv = process.env.DATABASE_URL;
  if (fromEnv?.trim()) {
    return parseDatabaseUrl(fromEnv).connection;
  }
  return getConnection(join(processRoot, ".env"));
}

function patchEnvDatabaseUrl(envPath: string, dbName: string): void {
  const content = readFileSync(envPath, "utf8");
  const lines = content.split("\n");
  const index = lines.findIndex((l) => /^\s*DATABASE_URL\s*=/.test(l));
  if (index === -1) {
    throw new Error(`DATABASE_URL not found in ${envPath}`);
  }
  // Preserve a CRLF line ending if present; the regex below only handles the LF body.
  const hasCarriageReturn = lines[index].endsWith("\r");
  const body = hasCarriageReturn ? lines[index].slice(0, -1) : lines[index];
  const match = body.match(/^(\s*DATABASE_URL\s*=\s*)(\S+)(.*)$/);
  if (!match) {
    throw new Error(`could not parse DATABASE_URL in ${envPath}`);
  }
  const [, prefix, rawValue, rest] = match;
  const quote = rawValue.startsWith('"') ? '"' : rawValue.startsWith("'") ? "'" : "";
  const url = new URL(rawValue.replace(/^["']|["']$/g, ""));
  url.pathname = `/${dbName}`;
  // Splice the single line back in by index — avoids substring collisions and the
  // `$`-pattern interpretation of String.prototype.replace's string replacement.
  lines[index] = `${prefix}${quote}${url.toString()}${quote}${rest}${hasCarriageReturn ? "\r" : ""}`;
  writeFileSync(envPath, lines.join("\n"));
}

/** Build the `docker run` argv for an ephemeral Postgres client tool. */
function dockerPgArgs(connection: Connection, tool: string, args: string[], db: string, interactive = false): string[] {
  // From inside the ephemeral container, "localhost" is the container itself, so a
  // host-published Postgres must be reached via host.docker.internal instead.
  const isLocalhost = connection.host === "localhost" || connection.host === "127.0.0.1";
  const targetHost = isLocalhost ? "host.docker.internal" : connection.host;
  return [
    "run",
    "--rm",
    ...(interactive ? ["-i"] : []),
    "--add-host=host.docker.internal:host-gateway",
    "-e",
    `PGPASSWORD=${connection.password}`,
    PG_IMAGE,
    tool,
    "-h",
    targetHost,
    "-p",
    connection.port,
    "-U",
    connection.user,
    ...args,
    ...(db ? [db] : []),
  ];
}

/** Run a Postgres client tool inside an ephemeral container against the host DB. */
function runPgTool(connection: Connection, tool: string, args: string[], db: string): string {
  return execFileSync("docker", dockerPgArgs(connection, tool, args, db), { encoding: "utf8" });
}

/** Run a SQL statement against the maintenance `postgres` database. */
function runSql(connection: Connection, sql: string): string {
  return runPgTool(connection, "psql", ["-v", "ON_ERROR_STOP=1", "-tAc", sql], "postgres");
}

/** Stream `pg_dump` from one database into `pg_restore` of another without a shell. */
function streamDumpRestore(connection: Connection, fromDb: string, toDb: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const dump = spawn("docker", dockerPgArgs(connection, "pg_dump", ["-Fc"], fromDb), {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const restore = spawn("docker", dockerPgArgs(connection, "pg_restore", ["--no-owner", "--no-privileges", "-d", toDb], "", true), {
      stdio: ["pipe", "inherit", "inherit"],
    });
    let dumpFailed = false;
    dump.on("error", reject);
    restore.on("error", reject);
    dump.stdout.pipe(restore.stdin);
    // A failed/truncated dump must not be treated as success just because pg_restore
    // happened to exit 0 (e.g. on empty input) — gate on both exit codes.
    dump.on("close", (code) => {
      if (code !== 0) {
        dumpFailed = true;
        restore.kill();
        reject(new Error(`pg_dump exited with code ${code}`));
      }
    });
    restore.on("close", (code) => {
      if (dumpFailed) return;
      if (code === 0) resolve();
      else reject(new Error(`pg_restore exited with code ${code}`));
    });
  });
}

function databaseExists(connection: Connection, dbName: string): boolean {
  const out = runSql(connection, `SELECT 1 FROM pg_database WHERE datname = '${dbName}';`);
  return out.trim() === "1";
}

function listAppliedMigrations(connection: Connection, dbName: string): string[] {
  const out = runPgTool(
    connection,
    "psql",
    [
      "-v",
      "ON_ERROR_STOP=1",
      "-tAc",
      "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name;",
    ],
    dbName
  );
  return out
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

async function assertPromoteSafe(connection: Connection, source: string, worktreePath: string, mainWorktreePath: string): Promise<void> {
  let applied: string[];
  try {
    applied = listAppliedMigrations(connection, source);
  } catch {
    throw new Error(`could not read _prisma_migrations from "${source}" — apply migrations in this worktree first`);
  }

  const [mainOnDisk, worktreeOnDisk] = await Promise.all([listOnDiskMigrations(mainWorktreePath), listOnDiskMigrations(worktreePath)]);
  const assessment = assessMigrationStatus({
    applied,
    dbExists: true,
    mainOnDisk,
    worktreeOnDisk,
  });

  if (assessment.ahead.length > 0) {
    throw new Error(
      `refusing to promote: ${assessment.ahead.length} migration(s) applied in "${source}" but not on main checkout (${mainWorktreePath}). Merge first:\n${assessment.ahead.join("\n")}`
    );
  }
  if (assessment.behind.length > 0) {
    throw new Error(
      `refusing to promote: ${assessment.behind.length} migration(s) on main checkout (${mainWorktreePath}) but missing from "${source}" — promoting would regress the schema. Merge/rebase from main first:\n${assessment.behind.join("\n")}`
    );
  }
  if (assessment.pending.length > 0) {
    throw new Error(
      `refusing to promote: ${assessment.pending.length} pending migration(s) on disk but not applied in "${source}". Run db:migrate:apply first:\n${assessment.pending.join("\n")}`
    );
  }
}

function assertValidWorktreePath(worktreePath: string): void {
  if (!existsSync(worktreePath)) {
    throw new Error(`worktree path does not exist: ${worktreePath}`);
  }
  const inside = execFileSync("git", ["-C", worktreePath, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8" }).trim();
  if (inside !== "true") {
    throw new Error(`not a git worktree: ${worktreePath}`);
  }
}

function dropDatabase(connection: Connection, dbName: string): void {
  if (!databaseExists(connection, dbName)) return;
  // WITH (FORCE) (Postgres 13+) terminates remaining connections atomically,
  // avoiding a terminate -> drop race if a dev server reconnects in between.
  runSql(connection, `DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE);`);
}

/**
 * Store self-describing provenance as a JSON comment on the database. The
 * worktree-ui reads this via shobj_description() so it can show "cloned from
 * snapshot 2h ago" etc. without any external state store.
 */
function setDbComment(connection: Connection, dbName: string, meta: Record<string, string>): void {
  const json = JSON.stringify(meta).replace(/'/g, "''");
  runSql(connection, `COMMENT ON DATABASE "${dbName}" IS '${json}';`);
}

/** Replace `toDb` with a full (schema + data + migration history) copy of `fromDb` via dump/restore. */
async function cloneViaDump(connection: Connection, fromDb: string, toDb: string): Promise<void> {
  assertSafeIdentifier("target database", toDb);
  dropDatabase(connection, toDb);
  runSql(connection, `CREATE DATABASE "${toDb}";`);
  await streamDumpRestore(connection, fromDb, toDb);
}

async function refreshSnapshot(connection: Connection): Promise<void> {
  if (!databaseExists(connection, BASE_DB)) {
    throw new Error(`base database "${BASE_DB}" does not exist — start your stack and migrate it first`);
  }
  console.log(`refreshing ${SNAPSHOT_DB} from ${BASE_DB} (pg_dump | pg_restore)...`);
  await cloneViaDump(connection, BASE_DB, SNAPSHOT_DB);
  setDbComment(connection, SNAPSHOT_DB, { snapshotAt: new Date().toISOString() });
  console.log(`snapshot ready: ${SNAPSHOT_DB}`);
}

/** Full pg_dump | pg_restore copy of BASE_DB to a timestamped backup database. */
async function backupBase(connection: Connection): Promise<string> {
  if (!databaseExists(connection, BASE_DB)) {
    throw new Error(`base database "${BASE_DB}" does not exist — nothing to back up`);
  }
  const name = backupDbName(timestamp());
  console.log(`backing up ${BASE_DB} -> ${name}...`);
  await cloneViaDump(connection, BASE_DB, name);
  console.log(`backup ready: ${name}`);
  return name;
}

function dropBackupDb(connection: Connection, name: string): void {
  assertSafeIdentifier("database name", name);
  if (!isBackupDbName(name)) {
    throw new Error(`refusing to drop "${name}" — not a backup database (expected ${BASE_DB}${BACKUP_INFIX}<timestamp>)`);
  }
  if (name === BASE_DB || name === SNAPSHOT_DB) {
    throw new Error(`refusing to drop protected database "${name}"`);
  }
  dropDatabase(connection, name);
  console.log(`dropped backup ${name}`);
}

/**
 * Promote a worktree DB's contents into BASE_DB (and then SNAPSHOT_DB), so future
 * worktrees and the main worktree start from this branch's data. The current
 * BASE_DB is backed up first so the operation is reversible.
 *
 * Important: a full clone carries the `_prisma_migrations` table, so only promote
 * a branch whose migration files already exist in your main checkout (i.e. merged),
 * otherwise BASE_DB will record migrations that main doesn't have on disk.
 */
async function promoteWorktreeDb({
  connection,
  mainWorktreePath,
  skipConfirm,
  source,
  worktreePath,
}: {
  connection: Connection;
  mainWorktreePath: string;
  skipConfirm: boolean;
  source: string;
  worktreePath: string;
}): Promise<void> {
  if (!databaseExists(connection, source)) {
    throw new Error(`source database "${source}" does not exist — nothing to promote`);
  }
  if (source === BASE_DB || source === SNAPSHOT_DB) {
    throw new Error(`refusing to promote "${source}" onto itself`);
  }

  await assertPromoteSafe(connection, source, worktreePath, mainWorktreePath);

  if (!skipConfirm) {
    const confirmed = await confirmPromotion(source);
    if (!confirmed) {
      console.log("aborted.");
      return;
    }
  }

  let backup: string | null = null;
  if (databaseExists(connection, BASE_DB)) {
    backup = await backupBase(connection);
  } else {
    console.log(`${BASE_DB} does not exist yet — creating it from ${source} (no backup needed).`);
  }

  try {
    console.log(`replacing ${BASE_DB} with ${source}...`);
    await cloneViaDump(connection, source, BASE_DB);
    setDbComment(connection, BASE_DB, { promotedFrom: source, promotedAt: new Date().toISOString() });

    console.log(`refreshing ${SNAPSHOT_DB} from ${BASE_DB}...`);
    await cloneViaDump(connection, BASE_DB, SNAPSHOT_DB);
    setDbComment(connection, SNAPSHOT_DB, { snapshotAt: new Date().toISOString() });
  } catch (error) {
    if (backup) {
      console.error(
        `\npromote failed after backing up ${BASE_DB} to "${backup}". ${BASE_DB} may be missing or incomplete — restore manually, e.g.:\n  psql -c 'DROP DATABASE IF EXISTS "${BASE_DB}" WITH (FORCE);'\n  then re-run promote or clone "${backup}" back into ${BASE_DB}.`
      );
    }
    throw error;
  }

  console.log(`done. ${BASE_DB} and ${SNAPSHOT_DB} now reflect ${source}.`);
  if (backup) {
    console.log(`previous base preserved as "${backup}" — drop it once you're happy (e.g. psql -c 'DROP DATABASE "${backup}";').`);
  }
}

function timestamp(): string {
  return new Date()
    .toISOString()
    .replace(/[^0-9]/g, "")
    .slice(0, 14);
}

async function confirmPromotion(source: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new Error("refusing to promote without confirmation in a non-interactive shell — pass --yes");
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      `This OVERWRITES ${BASE_DB} and ${SNAPSHOT_DB} with ${source} (a backup is taken first). Continue? [y/N] `
    );
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/**
 * Ensure the snapshot DB matches base before we clone from it. Snapshot must
 * match base in BOTH directions: `behind` (base has migrations snapshot lacks)
 * and `ahead` (snapshot carries migrations base no longer has). Either way the
 * fix is a fresh refresh.
 */
async function syncSnapshotBeforeClone(connection: Connection): Promise<void> {
  if (!databaseExists(connection, SNAPSHOT_DB)) {
    console.log(`snapshot "${SNAPSHOT_DB}" missing — building it first`);
    await refreshSnapshot(connection);
    return;
  }
  if (!databaseExists(connection, BASE_DB)) {
    return;
  }
  try {
    const baseApplied = listAppliedMigrations(connection, BASE_DB);
    const snapshotApplied = listAppliedMigrations(connection, SNAPSHOT_DB);
    const behind = migrationsBehind(baseApplied, snapshotApplied);
    const ahead = migrationsBehind(snapshotApplied, baseApplied);
    if (behind.length > 0 || ahead.length > 0) {
      console.log(
        `snapshot drifted from base (${behind.length} behind, ${ahead.length} ahead) — refreshing before clone:\n${[...behind, ...ahead].join("\n")}`
      );
      await refreshSnapshot(connection);
    }
  } catch {
    console.warn("could not compare base/snapshot migrations — using snapshot as-is (run worktree:db:refresh if needed)");
  }
}

/** Point a worktree's .env DATABASE_URL at its dedicated database (if an .env exists). */
function patchWorktreeEnv(targetPath: string, dbName: string): void {
  // Worktrees created by cursor/t3 live outside the repo and have no .env to patch.
  const targetEnv = join(targetPath, ".env");
  if (existsSync(targetEnv)) {
    patchEnvDatabaseUrl(targetEnv, dbName);
    console.log(`${targetEnv} DATABASE_URL now points at ${dbName}`);
  } else {
    console.log(`no .env at ${targetEnv} — point your tools at ${dbName} with the connection string, or set DATABASE_URL manually.`);
  }
}

/** Drop any existing DB of this name and re-create it from snapshot, then patch the worktree .env. */
async function cloneFromSnapshot(connection: Connection, targetPath: string, dbName: string): Promise<void> {
  await syncSnapshotBeforeClone(connection);
  console.log(`creating ${dbName} from ${SNAPSHOT_DB} (TEMPLATE)...`);
  dropDatabase(connection, dbName);
  // Terminate + CREATE TEMPLATE in one psql invocation (not two separate Docker
  // spawns) so no new client can reconnect to SNAPSHOT_DB in the gap and make
  // Postgres refuse the clone with "source database is being accessed by other users".
  runSql(
    connection,
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${SNAPSHOT_DB}' AND pid <> pg_backend_pid(); CREATE DATABASE "${dbName}" TEMPLATE "${SNAPSHOT_DB}";`
  );
  setDbComment(connection, dbName, { clonedFrom: SNAPSHOT_DB, clonedAt: new Date().toISOString() });
  patchWorktreeEnv(targetPath, dbName);
  console.log("next: run `pnpm db:migrate:apply` in this worktree to layer this branch's migrations.");
}

/** Destructive: always drops and re-clones. Used by the UI's explicit Create / Re-clone actions. */
async function createWorktreeDb(connection: Connection, targetPath: string, dbName: string): Promise<void> {
  await cloneFromSnapshot(connection, targetPath, dbName);
}

/**
 * Idempotent provisioning for automated worktree setup: clone from snapshot only when
 * the database does not already exist. When it does, the branch's local data is left
 * untouched — we just (re)point the freshly-copied .env at it. Never destroys data.
 */
async function ensureWorktreeDb(connection: Connection, targetPath: string, dbName: string): Promise<void> {
  if (databaseExists(connection, dbName)) {
    console.log(`${dbName} already exists — skipping clone to preserve branch-local data`);
    patchWorktreeEnv(targetPath, dbName);
    return;
  }
  await cloneFromSnapshot(connection, targetPath, dbName);
}

function listWorktreeDbs(connection: Connection): void {
  // Escape backslashes first (the LIKE escape char), then LIKE wildcards so they match literally.
  const escapedPrefix = DEV_DB_PREFIX.replace(/\\/g, "\\\\").replace(/_/g, "\\_").replace(/%/g, "\\%");
  const out = runSql(connection, `SELECT datname FROM pg_database WHERE datname LIKE '${escapedPrefix}%' ESCAPE '\\' ORDER BY datname;`);
  const names = out.trim().split("\n").filter(Boolean);
  if (names.length === 0) {
    console.log("no per-worktree databases found.");
    return;
  }
  console.log(names.join("\n"));
}

function resolveName(arg: string | undefined, targetPath: string): string {
  const branch = arg ?? getBranchForPath(targetPath);
  // A detached worktree reports the literal ref "HEAD"; every one would collide on
  // acme_dev_head and silently overwrite each other. Require an explicit name.
  if (!arg && branch === "HEAD") {
    throw new Error(
      `worktree at ${targetPath} is in detached HEAD state — cannot derive a unique database name. Pass one explicitly, e.g. "worktree:db:create <name>".`
    );
  }
  if ((branch === "main" || branch === "master") && !arg) {
    console.warn(`warning: branch is "${branch}". The main worktree usually keeps using ${BASE_DB} directly.`);
  }
  const slug = slugifyBranch(branch);
  if (!slug) {
    throw new Error(`could not derive a database name from "${branch}" — pass one explicitly`);
  }
  const name = `${DEV_DB_PREFIX}${slug}`;
  assertSafeIdentifier("database name", name);
  return name;
}

interface ParsedArgs {
  nameArg: string | undefined;
  repo: string | undefined;
  skipConfirm: boolean;
  worktree: string | undefined;
}

function parseArgs(rest: string[]): ParsedArgs {
  let worktree: string | undefined;
  let repo: string | undefined;
  let skipConfirm = process.env.PROMOTE_YES === "1";
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token === "--worktree") {
      worktree = rest[++i];
    } else if (token === "--repo") {
      repo = rest[++i];
    } else if (token === "--yes") {
      skipConfirm = true;
    } else if (!token.startsWith("--")) {
      positionals.push(token);
    }
  }
  return { nameArg: positionals[0], repo, skipConfirm, worktree };
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { nameArg, repo, skipConfirm, worktree } = parseArgs(rest);

  assertSafeIdentifier("BASE_DB", BASE_DB);
  assertSafeIdentifier("SNAPSHOT_DB", SNAPSHOT_DB);

  // The managed repo may be a different checkout than the one this CLI lives in.
  // --repo (or WORKTREE_REPO_DIR) selects it; the connection comes from DATABASE_URL.
  // The target worktree may live anywhere (cursor/t3/sibling) and is addressed by path.
  const repoDir = repo ?? process.env.WORKTREE_REPO_DIR;
  const processRoot = getWorktreeRoot(repoDir);
  const mainWorktreePath = getMainWorktreeRoot(repoDir);
  const connection = resolveConnection(processRoot);
  const targetPath = worktree ?? processRoot;
  if (worktree) {
    assertValidWorktreePath(targetPath);
  }

  switch (command) {
    case "refresh":
      await refreshSnapshot(connection);
      break;
    case "backup":
      await backupBase(connection);
      break;
    case "drop-backup": {
      if (!nameArg) {
        throw new Error("backup database name required — usage: worktree-db drop-backup <name>");
      }
      dropBackupDb(connection, nameArg);
      break;
    }
    case "create":
      await createWorktreeDb(connection, targetPath, resolveName(nameArg, targetPath));
      break;
    case "ensure":
      await ensureWorktreeDb(connection, targetPath, resolveName(nameArg, targetPath));
      break;
    case "drop": {
      const name = resolveName(nameArg, targetPath);
      dropDatabase(connection, name);
      console.log(`dropped ${name} (if it existed)`);
      break;
    }
    case "promote":
      await promoteWorktreeDb({
        connection,
        mainWorktreePath,
        skipConfirm,
        source: resolveName(nameArg, targetPath),
        worktreePath: targetPath,
      });
      break;
    case "list":
      listWorktreeDbs(connection);
      break;
    default:
      console.log("usage: worktree-db <refresh|backup|drop-backup|create|ensure|drop|promote|list> [name] [--worktree <path>] [--yes]");
      process.exit(command ? 1 : 0);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
