/**
 * `branchkit init` — the guided setup: work out the base database, env file and
 * variable, show them once, and save them for the repo (./settings). Every guess can
 * be changed before saving, missing pg tools are installed on the spot, and the first
 * snapshot is built so the first `new` is instant. Off a terminal (or with --json or
 * --yes) it takes the same values from flags and detection, and refuses what it can't use.
 */
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, posix, resolve } from "node:path";
import { promisify } from "node:util";

import { listCheckpoints, listManagedDbs, listStartCopies } from "@branchkit/core/db-catalog";
import { detectInjectionTarget } from "@branchkit/core/env-injection";
import { RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { dbNameFromConnectionString, defaultNamingForBase, isBackupDbName } from "@branchkit/core/worktree-naming";
import { type DbMeta, parseDbMeta, refreshSnapshot } from "@branchkit/core/worktree-ops";
import { connectionStringForDb, createConnector, databaseSizeBytes, serverMajorVersion } from "@branchkit/node/pg-client";
import { pgConnectionParams } from "@branchkit/node/pg-connection-url";

import { pointWorktreeAt } from "./actions/env-files";
import { allowCommands, commandsAllowed, noteTargets, SAFE_COMMANDS, writeNote } from "./agents";
import { type Globals, type Io, loadTree, progress } from "./commands";
import {
  assertBaseUrl,
  buildContext,
  type ConnectionCandidate,
  connectionCandidates,
  detectMigration,
  isBranchNameOf,
  isDerivedDb,
  locateRepo,
  migrationToolName,
  namingFor,
  serverAddress,
  withContext,
} from "./context";
import { envSpot, envSpotProblem, familyOf, findEnvRefs, isIgnored, isLeftover, normalHost, removeLeftover } from "./env-refs";
import {
  type Choice,
  choiceLines,
  clip,
  inputLines,
  leftBehindText,
  type MovedLine,
  movedText,
  type Summary,
  summaryLines,
} from "./init-view";
import { isCancel, isEnter, processTerminal, runInstall, type Terminal } from "./interactive";
import { applyEvent, busyLines, editField, failureText, type Field, startActivity } from "./interactive-model";
import { FRAME_MS } from "./loading";
import { installedToolMajors, localToolsIssue, majorOfTool, toolDirsByMajor, type ToolsIssue } from "./pg-tools";
import { type CliSettings, injectionFor, injectionProblem, readSettings, settingsPath, shownSettingsPath, writeSettings } from "./settings";
import { installSkill, skillInstalled } from "./skill";
import { painter } from "./text-width";
import { formatSize, plural, tilde } from "./tree";

/** `skipped`: left with q, nothing saved. `interrupted`: ctrl+c. */
export type InitOutcome = "interrupted" | "saved" | "skipped";

export interface InitOptions {
  /** commander's `--env-path`: the env file to write in each worktree. */
  envPath?: string;
  envKey?: string;
  /** Started by bare `branchkit`, which goes on without a setup when this one is skipped. */
  firstRun?: boolean;
  /** commander's `--no-snapshot`. */
  snapshot?: boolean;
}

interface ServerDb {
  meta: DbMeta;
  name: string;
  sizeBytes: number | null;
}

/** A server that was reached, and what is on it. */
interface Server {
  databases: ServerDb[];
  major: number | null;
}

async function readServer(url: string): Promise<Server> {
  const connector = createConnector(url, { queryTimeoutMs: 10_000 });
  const databases = await connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ comment: string | null; name: string; size: string | null }>(
      `SELECT datname AS name, shobj_description(oid, 'pg_database') AS comment,
              CASE WHEN has_database_privilege(oid, 'CONNECT') THEN pg_database_size(oid) END AS size
         FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname`
    );
    return rows.map((row) => ({ meta: parseDbMeta(row.comment), name: row.name, sizeBytes: row.size === null ? null : Number(row.size) }));
  });
  return { databases, major: await serverMajorVersion(connector) };
}

/** The databases to choose a base from: not Postgres' own, nor any copy Branchkit made. */
export function baseChoices(databases: ServerDb[]): ServerDb[] {
  const namings = databases.flatMap((db) => namingFor(db.name) ?? []);
  return databases.filter(
    (db) =>
      db.name !== "postgres" && !isDerivedDb(db.meta) && !db.meta.snapshotAt && !namings.some((naming) => isBackupDbName(db.name, naming))
  );
}

async function countTables(url: string, dbName: string): Promise<number | null> {
  try {
    return await createConnector(url, { queryTimeoutMs: 5000 }).withClient(dbName, async (client) => {
      const { rows } = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'`
      );
      return rows[0].count;
    });
  } catch {
    return null;
  }
}

type CountedDb = ServerDb & { tables: number | null };

/** What the picker lists, with table counts: the base choices, and `postgres` when an app keeps its tables there. */
async function listBases({ server, url }: FoundServer): Promise<CountedDb[]> {
  const choices = baseChoices(server.databases);
  const candidates = server.databases.filter((db) => db.name === "postgres" || choices.includes(db));
  const counted = await Promise.all(candidates.map(async (db) => ({ ...db, tables: await countTables(url, db.name) })));
  return counted.filter((db) => db.name !== "postgres" || (db.tables ?? 0) > 0);
}

/** A postgres:// URL that names no database, pointed at the server's own so its databases can be listed; null for any other string. */
function serverOnlyUrl(url: string): string | null {
  try {
    const probe = connectionStringForDb(url, "postgres");
    return dbNameFromConnectionString(url) === null && dbNameFromConnectionString(probe) !== null ? probe : null;
  } catch {
    return null;
  }
}

interface Base {
  /** True when the string points at one of Branchkit's own copies: another source may still have the real base. */
  derived: boolean;
  name: string;
  problem: string | null;
  server: Server | null;
  source: ConnectionCandidate["source"] | "picked";
  url: string;
}

/** Connect to a candidate and judge it by the rules every command applies. Never throws: what is wrong is `problem`. */
async function checkBase(url: string, source: Base["source"], allowRemote: boolean): Promise<Base> {
  const base: Base = { derived: false, name: dbNameFromConnectionString(url) ?? "(no database)", problem: null, server: null, source, url };
  try {
    base.name = assertBaseUrl(url, allowRemote);
    base.server = await readServer(url);
    const db = base.server.databases.find((candidate) => candidate.name === base.name);
    if (!db) {
      base.problem = `There is no database "${base.name}" on this server.`;
    } else if (isDerivedDb(db.meta) && !db.meta.snapshotAt) {
      base.derived = true;
      base.problem = `"${base.name}" is a Branchkit branch database, not your base.`;
    } else if (base.name === "postgres") {
      // The server's own database, unless an app keeps its tables there (Supabase's local setup does).
      if ((await countTables(url, base.name)) === 0) {
        base.problem = "\"postgres\" has no tables: it is the server's own database, not your app's.";
      }
    } else if (!baseChoices(base.server.databases).includes(db)) {
      base.problem = `"${base.name}" is a snapshot or backup that Branchkit made, not your base.`;
    }
  } catch (error) {
    base.problem = error instanceof Error && error.message ? error.message : String(error);
  }
  return base;
}

/**
 * The first candidate, in precedence order. Only a branch database, dropped or not, is passed over: that
 * is what a shell that loaded a worktree's env file leaves in $DATABASE_URL. Any other
 * problem is shown, because silently using the next source would hide it.
 */
async function findBase(candidates: ConnectionCandidate[], allowRemote: (source: Base["source"]) => boolean): Promise<Base | null> {
  let first: Base | null = null;
  for (const [index, { source, url }] of candidates.entries()) {
    const base = await checkBase(url, source, allowRemote(source));
    const next = candidates.at(index + 1);
    const dropped =
      source === "env" &&
      next !== undefined &&
      base.server?.databases.some((db) => db.name === base.name) === false &&
      isBranchNameOf(base.name, next.url);
    if (!(base.derived || dropped) || source === "flag") {
      return base;
    }
    first ??= base;
  }
  return first;
}

/** With no connection string anywhere: the usual local servers, as a place to pick a database from. */
async function findLocalServer(): Promise<{ server: Server; url: string } | null> {
  for (const user of [userInfo().username, "postgres"]) {
    const url = `postgres://${encodeURIComponent(user)}@localhost:5432/postgres`;
    try {
      return { server: await readServer(url), url };
    } catch {
      // Not running, or it wants a password: try the next, then ask for a URL.
    }
  }
  return null;
}

/** The connection string carries a password, so a file git tracks is refused and one it would pick up is flagged. */
async function checkEnvFile(
  worktreePath: string,
  file: string
): Promise<{ ignored: boolean; note: string | null; problem: string | null }> {
  const problem = envSpotProblem(worktreePath, file);
  if (problem !== null) {
    return { ignored: false, note: null, problem: `${problem}. Choose another file that git ignores.` };
  }
  const ignored = isIgnored(worktreePath, file);
  return { ignored, note: ignored ? "ignored by git" : "not in .gitignore yet", problem: null };
}

/** Draws below the shell prompt, each frame over the last one. */
class Screen {
  private drawn = 0;
  private readonly terminal: Terminal;

  constructor(terminal: Terminal) {
    this.terminal = terminal;
  }

  get color(): boolean {
    return this.terminal.color;
  }

  get width(): number {
    return this.terminal.columns();
  }

  draw(lines: string[]): void {
    const up = this.drawn > 1 ? `\u001B[${this.drawn - 1}A` : "";
    this.terminal.write(`\r${up}\u001B[J${lines.map((line) => clip(line, this.width - 1)).join("\r\n")}`);
    this.drawn = lines.length;
  }

  /** Leave the last frame where it is; the next one starts below it. */
  keep(): void {
    this.terminal.write("\r\n");
    this.drawn = 0;
  }

  async choose<T>(title: string, notes: string[], choices: Array<Choice<T>>, initial = 0): Promise<T | null> {
    let selected = Math.max(0, initial);
    for (;;) {
      this.draw(choiceLines(title, notes, choices, selected, this.color));
      const key = await this.terminal.readKey();
      if (isEnter(key)) {
        return choices[selected].value;
      }
      if (isCancel(key) || key.name === "q") {
        return null;
      }
      if (key.name === "up" || key.name === "k") {
        selected = Math.max(0, selected - 1);
      } else if (key.name === "down" || key.name === "j") {
        selected = Math.min(choices.length - 1, selected + 1);
      }
    }
  }

  /** Ask for text until `check` accepts it (returns null) or the user backs out. */
  async input(title: string, initial: string, check: (value: string) => Promise<string | null> | string | null): Promise<string | null> {
    let field: Field = { cursor: initial.length, value: initial };
    let problem: string | null = null;
    for (;;) {
      const { cursor, value } = field;
      this.draw(inputLines(title, value, problem, this.color, this.width, cursor));
      const key = await this.terminal.readKey();
      if (isCancel(key)) {
        return null;
      }
      if (isEnter(key)) {
        this.draw(inputLines(title, value, null, this.color, this.width, cursor).slice(0, 3));
        problem = value.trim() === "" ? "Type a value, or press Esc to go back." : await check(value.trim());
        if (problem === null) {
          return value.trim();
        }
      } else {
        field = editField(field, key);
      }
    }
  }
}

/** Ask one question below the shell prompt, with the setup's chooser; null when the user backed out. */
export async function chooseInline<T>(io: Io, title: string, notes: string[], choices: Array<Choice<T>>, initial = 0): Promise<T | null> {
  const terminal = processTerminal(io, { inline: true });
  const screen = new Screen(terminal);
  terminal.enter();
  try {
    const picked = await screen.choose(title, notes, choices, initial);
    screen.keep();
    return picked;
  } finally {
    terminal.leave();
  }
}

/** Run `work` with its steps and progress on one redrawn line. Keys are not read meanwhile, so ctrl+c interrupts it. */
async function withProgress(terminal: Terminal, title: string, work: (onEvent: OnEvent) => Promise<void>): Promise<void> {
  const activity = startActivity(title, Date.now());
  const screen = new Screen(terminal);
  const draw = (): void => screen.draw(busyLines([activity], Date.now()).map((line) => painter(terminal.color)("cyan", line)));
  const ticker = setInterval(draw, FRAME_MS);
  draw();
  try {
    await work((event) => {
      // One step, named by `title`: core's longer step label would push the progress off a narrow terminal.
      if (event.type !== "step:start") {
        applyEvent(activity, event);
      }
    });
  } catch (error) {
    throw new Error(failureText(error, activity).replace(/^error: /, ""), { cause: error });
  } finally {
    clearInterval(ticker);
    screen.draw([""]);
  }
}

/** The values being set up. */
interface Draft {
  base: Base | null;
  /** Null: whichever env file each worktree has. */
  envFile: string | null;
  envKey: string;
  pgBinDir?: string;
}

/** A worktree that still has its connection string where the setup wrote it before a switch of env file or variable. */
interface OldLine extends MovedLine {
  /** The database the worktree works on. */
  database: string;
  path: string;
}

/** The env file a saved setup names; null when each worktree's own is detected. */
const savedEnvFile = (saved: CliSettings | null): string | null =>
  saved && !saved.injection.autoDetect ? (saved.injection.targetFile ?? null) : null;

class Setup {
  readonly draft: Draft;
  readonly mainWorktreeRoot: string;
  /** Where the settings are saved. */
  readonly path: string;
  readonly worktreePath: string;
  /** True once the change menu changed something: the summary then no longer shows the saved setup. */
  changed = false;
  /** The base whose switch the user already said yes to in this run, as familyKey gives it. */
  switchAccepted: string | null = null;
  /** The setup as saved before this run; null when nothing was. */
  private saved: CliSettings | null = null;
  private inPrimary = true;
  /** What the change menu answered about remote hosts; null while it was not asked. */
  private allowRemoteChosen: boolean | null = null;
  private readonly globals: Globals;

  constructor(globals: Globals, worktreePath: string, mainWorktreeRoot: string, path: string, draft: Draft) {
    this.draft = draft;
    this.globals = globals;
    this.mainWorktreeRoot = mainWorktreeRoot;
    this.path = path;
    this.worktreePath = worktreePath;
  }

  /** Whether a setup was saved for this repo before this run. */
  get hasSaved(): boolean {
    return this.saved !== null;
  }

  /** The base's connection string as saved before this run; null when nothing was. */
  get savedUrl(): string | null {
    return this.saved?.url ?? null;
  }

  static async open(globals: Globals, opts: InitOptions): Promise<Setup> {
    const dir = resolve(globals.worktree ?? process.cwd());
    const { inPrimary, mainWorktreeRoot, settingsFile: path, worktreePath } = await locateRepo(dir);
    let saved: CliSettings | null = null;
    try {
      saved = readSettings(path);
    } catch {
      // A broken file is what running init again is for: start over from detection.
    }
    const setup = new Setup(globals, worktreePath, mainWorktreeRoot, path, {
      base: null,
      envFile: opts.envPath ?? savedEnvFile(saved),
      envKey: opts.envKey ?? saved?.injection.key ?? "DATABASE_URL",
      pgBinDir: saved?.pgBinDir,
    });
    setup.saved = saved;
    setup.inPrimary = inPrimary;
    const candidates = connectionCandidates({ envKey: setup.draft.envKey, url: globals.url }, mainWorktreeRoot, saved);
    setup.draft.base = await findBase(candidates, (source) => setup.allowsRemote(source));
    return setup;
  }

  /** The saved yes counts for the saved connection string only; one given in this run counts for whatever it then saves. */
  allowsRemote(source: Base["source"]): boolean {
    return Boolean(this.globals.allowRemote || (this.allowRemoteChosen ?? (source === "saved" && this.saved?.allowRemote)));
  }

  async chooseRemote(allow: boolean): Promise<void> {
    this.allowRemoteChosen = allow;
    const { base } = this.draft;
    this.draft.base = base && (await this.check(base.url, base.source));
  }

  /** What a switch to `next` leaves on the saved base's server; null when it is no switch, or nothing is left. */
  async leftBy(next: Base): Promise<string | null> {
    const from = this.savedUrl;
    if (from === null || next.problem !== null || [familyKey(from), this.switchAccepted].includes(familyKey(next.url))) {
      return null;
    }
    try {
      const naming = defaultNamingForBase(assertBaseUrl(from, this.allowsRemote("saved")));
      if (serverKey(from) === serverKey(next.url) && defaultNamingForBase(next.name).devDbPrefix === naming.devDbPrefix) {
        // `shop` and `shop_development` derive the same names: every branch stays listed.
        return null;
      }
      const connector = createConnector(from, { queryTimeoutMs: 5000 });
      const [managed, checkpoints, startCopies] = await Promise.all([
        listManagedDbs(connector, naming),
        listCheckpoints(connector, naming),
        listStartCopies(connector, naming),
      ]);
      const names = [...managed.map((db) => db.name), ...checkpoints.map((checkpoint) => checkpoint.dbName)];
      const sizes = await Promise.all(names.map((name) => databaseSizeBytes(connector, name).catch(() => null)));
      const backups = managed.filter((db) => isBackupDbName(db.name, naming)).length;
      const snapshot = managed.some((db) => db.name === naming.snapshotDbName);
      return leftBehindText({
        backups,
        // Everything else under the prefix: the snapshot's staging copy is counted with the branches it would serve.
        branches: managed.length - backups - startCopies.length - (snapshot ? 1 : 0),
        bytes: sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0),
        checkpoints: checkpoints.length,
        snapshot: snapshot ? naming.snapshotDbName : null,
        startCopies: startCopies.length,
      });
    } catch {
      // The old server is gone or refuses: nothing to count, and the switch is still theirs to make.
      return null;
    }
  }

  check(url: string, source: Base["source"]): Promise<Base> {
    return checkBase(url, source, this.allowsRemote(source));
  }

  envFileShown(): string {
    return this.draft.envFile ?? detectInjectionTarget(this.worktreePath).targetFile;
  }

  async envProblem(): Promise<string | null> {
    return injectionProblem(this.draft.envFile, this.draft.envKey) ?? (await checkEnvFile(this.worktreePath, this.envFileShown())).problem;
  }

  /** The settings file, while the summary shows what it holds; undefined once something differs. */
  currentIn(): string | undefined {
    const { base, envFile, envKey, pgBinDir } = this.draft;
    const { saved } = this;
    // Against what the file holds: --env-path or --env-key makes the summary differ from it.
    const same =
      saved !== null &&
      !this.changed &&
      base?.source === "saved" &&
      envFile === savedEnvFile(saved) &&
      envKey === (saved.injection.key ?? "DATABASE_URL") &&
      pgBinDir === saved.pgBinDir;
    return same ? this.shownPath() : undefined;
  }

  shownPath(): string {
    return tilde(shownSettingsPath(this.path, this.mainWorktreeRoot, this.inPrimary), homedir());
  }

  toolsIssue(): ToolsIssue | null {
    return localToolsIssue(this.draft.base?.server?.major ?? null, this.draft.pgBinDir);
  }

  snapshotName(): string {
    return defaultNamingForBase(this.draft.base?.name ?? "").snapshotDbName;
  }

  /** Whether the snapshot is there, and of this base: another one can derive the same name (`shop`, `shop_development`). */
  hasSnapshot(): boolean {
    const { base } = this.draft;
    const snapshot = base?.server?.databases.find((db) => db.name === this.snapshotName());
    if (!(base && snapshot)) {
      return false;
    }
    // One from before snapshots recorded their base was taken of the base saved then.
    const saved = this.savedUrl === null ? null : dbNameFromConnectionString(this.savedUrl);
    const savedShares = saved !== null && namingFor(saved)?.snapshotDbName === snapshot.name;
    return (snapshot.meta.clonedFrom ?? (savedShares ? saved : base.name)) === base.name;
  }

  /** The primary checkout's other settings that lead to the base, which `new` redirects as well. */
  alsoRedirected(): Summary["alsoRedirected"] {
    const { base, envKey } = this.draft;
    if (base === null || base.problem !== null) {
      return null;
    }
    const refs = findEnvRefs(this.mainWorktreeRoot, familyOf(base.url, defaultNamingForBase(base.name))).filter(
      (ref) => ref.key !== envKey
    );
    return refs.length === 0 ? null : { files: [...new Set(refs.map((ref) => ref.file))], keys: [...new Set(refs.map((ref) => ref.key))] };
  }

  async summary(): Promise<Omit<Summary, "firstTime" | "leave">> {
    const { base, envFile, envKey } = this.draft;
    const migration = await detectMigration(this.mainWorktreeRoot);
    const file = this.envFileShown();
    const invalid = injectionProblem(envFile, envKey);
    const checked = invalid === null ? await checkEnvFile(this.worktreePath, file) : { note: null, problem: invalid };
    return {
      base: base && {
        name: base.name,
        problem: base.problem,
        server: serverLabel(base.url),
        serverMajor: base.server?.major ?? null,
        sizeBytes: base.server?.databases.find((db) => db.name === base.name)?.sizeBytes ?? null,
        source: base.source,
      },
      branchPattern: base && base.problem === null ? `${defaultNamingForBase(base.name).devDbPrefix}<branch>` : null,
      alsoRedirected: this.alsoRedirected(),
      envFile: file,
      envFileAuto: envFile === null,
      envFileNote: checked.note,
      envFileProblem: checked.problem,
      envKey,
      migrations: migration.type === "none" ? null : { path: migration.migrationsPath ?? "", tool: migrationToolName(migration) },
      project: basename(this.mainWorktreeRoot),
      toolsIssue: base?.problem === null ? this.toolsIssue() : null,
    };
  }

  save(): void {
    const { base, envFile, envKey, pgBinDir } = this.draft;
    if (!base || base.problem !== null) {
      throw new RefusalError(base?.problem ?? "no base database chosen");
    }
    writeSettings(this.path, {
      allowRemote: this.allowsRemote(base.source) || undefined,
      injection: injectionFor(envFile, envKey),
      merge: this.saved?.merge,
      pgBinDir,
      url: base.url,
    });
  }

  /**
   * After a save that moved the env file or the variable: the worktrees whose connection string is still
   * where it was written before, and can go. Best effort, like leftBy: without an answer nothing is offered.
   */
  async oldEnvLines(): Promise<OldLine[]> {
    const before = this.saved?.injection ?? null;
    const now = injectionFor(this.draft.envFile, this.draft.envKey);
    if (before === null || (before.autoDetect === now.autoDetect && before.targetFile === now.targetFile && before.key === now.key)) {
      return [];
    }
    try {
      const context = await buildContext({ worktree: this.globals.worktree }, () => undefined);
      try {
        const { baseDbName } = context.naming;
        const family = familyOf(context.connectionStringForDb(baseDbName), context.naming);
        const { mainWorktreeRoot } = context;
        return (await loadTree(context)).worktrees.flatMap(({ database, path, usesBase }) => {
          const worksOn = database ?? (usesBase ? baseDbName : null);
          const line = { from: envSpot(path, before), to: envSpot(path, now) };
          // A worktree that has not chosen was never written to: a line there is its user's.
          return worksOn !== null && isLeftover({ ...line, family, mainWorktreeRoot, root: path })
            ? [{ ...line, database: worksOn, path }]
            : [];
        });
      } finally {
        await context.dispose();
      }
    } catch {
      return [];
    }
  }

  /**
   * Write each worktree's connection string where the setup now puts it, then take the old line out.
   * A worktree whose new line can't be written keeps the old one. Returns how many moved.
   */
  async moveEnvLines(lines: OldLine[]): Promise<number> {
    const context = await buildContext({ worktree: this.globals.worktree }, () => undefined);
    try {
      const family = familyOf(context.connectionStringForDb(context.naming.baseDbName), context.naming);
      let moved = 0;
      for (const { database, from, path, to } of lines) {
        try {
          await pointWorktreeAt(context, database, path);
          moved += removeLeftover(path, from, to, family) ? 1 : 0;
        } catch {
          // Refused, e.g. git tracks the new file in this worktree: the old line stays, and is counted as not moved.
        }
      }
      return moved;
    } finally {
      await context.dispose();
    }
  }

  async buildSnapshot(onEvent: OnEvent): Promise<void> {
    // Through the saved settings, like every later command — so this also proves they work.
    await withContext({ worktree: this.globals.worktree }, onEvent, (context) => refreshSnapshot(context.ctx));
  }
}

/** The server of a connection string, however this machine is called in it. */
function serverKey(url: string): string {
  try {
    const { host, port } = pgConnectionParams(url);
    return `${normalHost(decodeURIComponent(host))}:${port}`;
  } catch {
    return url;
  }
}

/** Server and database of a connection string: two that share it name the same family of databases. */
const familyKey = (url: string): string => `${serverKey(url)}/${dbNameFromConnectionString(url)}`;

/** Make `next` the base, after saying what the saved one's databases become. False when the user kept the old one. */
async function switchBase(setup: Setup, screen: Screen, next: Base): Promise<boolean> {
  const left = await setup.leftBy(next);
  if (left !== null) {
    const old = dbNameFromConnectionString(setup.savedUrl ?? "");
    const go = await screen.choose(
      `This leaves the databases of ${old} behind`,
      [left, "They stay on the server, but Branchkit no longer lists them.", `To come back to them, choose ${old} as the base again.`],
      [
        { label: "Switch and keep them", value: true },
        { label: "Cancel", note: `stay on ${old}`, value: false },
      ]
    );
    if (!go) {
      return false;
    }
    setup.switchAccepted = familyKey(next.url);
  }
  setup.draft.base = next;
  return true;
}

const serverLabel = (url: string): string => serverAddress(url) ?? "not a postgres:// URL";

/** Pick a database from the server in use (a local one when nothing was found), or type a URL. False when the user backed out. */
async function chooseBase(setup: Setup, screen: Screen): Promise<boolean> {
  const { base } = setup.draft;
  // A URL that can't connect is one to correct, not a reason to offer some other server.
  let found: FoundServer | null = base === null ? await findLocalServer() : base.server && { server: base.server, url: base.url };
  let typed = base?.url ?? (found ? connectionStringForDb(found.url, "") : "postgres://localhost:5432/");
  // Whether the list is of a server the user typed: a database there is their pick, even one named like the base.
  let typedServer = false;
  for (;;) {
    const server = found;
    const databases = server ? await listBases(server) : [];
    if (server && databases.length > 0) {
      const choices: Array<Choice<string | null>> = databases.map((db) => {
        const facts = [db.sizeBytes === null ? null : formatSize(db.sizeBytes), db.tables === null ? null : plural(db.tables, "table")];
        return { label: db.name, note: facts.filter(Boolean).join(", ") || undefined, value: db.name };
      });
      const picked = await screen.choose<string | null | undefined>(
        "Which database do your branches start from?",
        [`${server.server.major === null ? "Postgres" : `PostgreSQL ${server.server.major}`} on ${serverLabel(server.url)}`],
        [...choices, { label: "Another server, enter a URL", value: undefined }],
        databases.findIndex((db) => db.name === base?.name)
      );
      if (picked === null) {
        return false;
      }
      if (picked !== undefined) {
        const source = picked === base?.name && !typedServer ? base.source : "picked";
        if (await switchBase(setup, screen, await setup.check(connectionStringForDb(server.url, picked), source))) {
          return true;
        }
        continue;
      }
    }
    const answer = await askBaseUrl(setup, screen, typed);
    if (answer === null) {
      return false;
    }
    if (answer.base) {
      if (await switchBase(setup, screen, answer.base)) {
        return true;
      }
      continue;
    }
    found = answer.server;
    typed = answer.typed;
    typedServer = true;
  }
}

interface FoundServer {
  server: Server;
  url: string;
}

/**
 * Ask for the base's URL. One that names no database, or only the server's own empty one, answers with
 * the server instead, to pick a database from. Null when the user backed out.
 */
async function askBaseUrl(
  setup: Setup,
  screen: Screen,
  initial: string
): Promise<{ base: Base; server?: undefined } | { base?: undefined; server: FoundServer; typed: string } | null> {
  let base: Base | null = null;
  let server: FoundServer | null = null;
  const typed = await screen.input("Base database URL", initial, async (value) => {
    base = null;
    server = null;
    const probe = serverOnlyUrl(value);
    let listed: FoundServer;
    if (probe === null) {
      const checked = await setup.check(value, "picked");
      if (checked.problem === null || checked.name !== "postgres" || checked.server === null) {
        base = checked;
        return checked.problem;
      }
      listed = { server: checked.server, url: value };
    } else {
      try {
        assertBaseUrl(probe, setup.allowsRemote("picked"));
        listed = { server: await readServer(probe), url: probe };
      } catch (error) {
        return error instanceof Error && error.message ? error.message : String(error);
      }
    }
    if ((await listBases(listed)).length === 0) {
      return "No database on this server can be a base yet. Create your app's database first, then name it in the URL.";
    }
    server = listed;
    return null;
  });
  if (typed === null) {
    return null;
  }
  return server === null ? base && { base } : { server, typed };
}

async function chooseEnvFile(setup: Setup, screen: Screen): Promise<boolean> {
  const detected = detectInjectionTarget(setup.worktreePath).targetFile;
  const files = [".env.local", ".env.development.local", ".envrc"];
  const notes = await Promise.all(
    files.map(async (file) => {
      const { note, problem } = await checkEnvFile(setup.worktreePath, file);
      return problem === null ? note : "tracked by git or a link, can't be used";
    })
  );
  const { envFile } = setup.draft;
  // A file that is not in the list starts on "Another file": Enter must not drop it.
  const initial = envFile === null ? 0 : (files.includes(envFile) ? files.indexOf(envFile) : files.length) + 1;
  const picked = await screen.choose<string | null | undefined>(
    "Where should each worktree get its database URL?",
    [],
    [
      { label: "Detect it in each worktree", note: `${detected} here`, value: "" },
      ...files.map((file, index) => ({
        label: file,
        note: file === ".envrc" ? `for direnv, ${notes[index]}` : (notes[index] ?? undefined),
        value: file,
      })),
      { label: "Another file", value: undefined },
    ],
    initial
  );
  if (picked === null) {
    return false;
  }
  const file =
    picked ??
    (await screen.input(
      "Env file, relative to the worktree",
      setup.draft.envFile ?? "",
      async (value) => injectionProblem(value, setup.draft.envKey) ?? (await checkEnvFile(setup.worktreePath, value)).problem
    ));
  if (file !== null) {
    setup.draft.envFile = file === "" ? null : file;
  }
  return file !== null;
}

async function chooseEnvKey(setup: Setup, screen: Screen): Promise<boolean> {
  const key = await screen.input("Variable name", setup.draft.envKey, (value) => injectionProblem(null, value));
  setup.draft.envKey = key ?? setup.draft.envKey;
  return key !== null;
}

/** Which pg_dump/pg_restore: the ones found, or a folder of the user's. False when the user backed out. */
async function chooseTools(setup: Setup, screen: Screen): Promise<boolean> {
  const serverMajor = setup.draft.base?.server?.major ?? null;
  const found = installedToolMajors();
  const picked = await screen.choose<"folder" | "found">(
    "Which pg_dump and pg_restore?",
    serverMajor === null ? [] : [`Snapshots need version ${serverMajor}, the server's.`],
    [
      { label: "The ones on this machine", note: found.length > 0 ? `version ${found.join(", ")}` : "none found", value: "found" },
      { label: "Tools from another folder", note: setup.draft.pgBinDir, value: "folder" },
    ],
    setup.draft.pgBinDir ? 1 : 0
  );
  if (picked === "found") {
    setup.draft.pgBinDir = undefined;
    return true;
  }
  const dir =
    picked &&
    (await screen.input("Folder with pg_dump and pg_restore", setup.draft.pgBinDir ?? "", (value) =>
      toolsFolderProblem(value, serverMajor)
    ));
  if (!dir) {
    return false;
  }
  setup.draft.pgBinDir = toolsFolder(dir);
  return true;
}

/** Whether the base may be on another machine. False when the user backed out. */
async function chooseRemote(setup: Setup, screen: Screen): Promise<boolean> {
  const allow = await screen.choose(
    "May the base database be on another machine?",
    ["Branchkit creates, replaces and drops databases on the base's server.", "Allow it only for a server whose data you can lose."],
    [
      { label: "No, refuse remote hosts", note: "the default", value: false },
      { label: "Yes, allow a remote host for this repo", value: true },
    ],
    setup.allowsRemote(setup.draft.base?.source ?? "picked") ? 1 : 0
  );
  if (allow === null) {
    return false;
  }
  await setup.chooseRemote(allow);
  return true;
}

async function changeSomething(setup: Setup, screen: Screen): Promise<void> {
  let last = 0;
  for (;;) {
    const { base, envFile, envKey, pgBinDir } = setup.draft;
    const steps = [chooseBase, chooseEnvFile, chooseEnvKey, chooseTools, chooseRemote];
    const found = installedToolMajors(pgBinDir);
    const tools = process.env.BRANCHKIT_PG_DIR
      ? "from $BRANCHKIT_PG_DIR"
      : `${found.length > 0 ? `version ${found.join(", ")}` : "none found"}${pgBinDir ? `, with ${tilde(pgBinDir, homedir())}` : ""}`;
    const picked = await screen.choose<number>(
      "What do you want to change?",
      [],
      [
        { label: "Base database", note: base?.name ?? "not found", value: 0 },
        { label: "Env file", note: envFile ?? `detected, ${setup.envFileShown()} here`, value: 1 },
        { label: "Variable", note: envKey, value: 2 },
        { label: "pg tools", note: tools, value: 3 },
        { label: "Remote hosts", note: setup.allowsRemote(base?.source ?? "picked") ? "allowed" : "refused", value: 4 },
        { label: "Done", value: steps.length },
      ],
      last
    );
    if (picked === null || picked === steps.length) {
      return;
    }
    // Changed: on to Done. Backed out: stay where they were.
    const changed = await steps[picked](setup, screen);
    setup.changed ||= changed;
    last = changed ? steps.length : picked;
  }
}

/** The summary, until it is accepted (`saved`: the caller does that) or left. */
async function confirmSummary(setup: Setup, terminal: Terminal, screen: Screen, firstRun: boolean): Promise<InitOutcome> {
  for (;;) {
    const summary = {
      ...(await setup.summary()),
      currentIn: setup.currentIn(),
      firstTime: !setup.hasSaved,
      leave: firstRun ? "skip" : "cancel",
    };
    screen.draw(summaryLines(summary, screen.color, screen.width));
    const key = await terminal.readKey();
    // Not Esc: it means "back" in the menus above this, and one too many must not drop the changes.
    if (key.name === "q" || (key.ctrl && key.name === "c")) {
      return key.ctrl ? "interrupted" : "skipped";
    }
    if (key.name === "e") {
      await changeSomething(setup, screen);
    } else if (isEnter(key)) {
      const { base } = setup.draft;
      if (base === null) {
        await chooseBase(setup, screen);
      } else if (base.problem !== null) {
        setup.draft.base = await setup.check(base.url, base.source);
      } else if (summary.envFileProblem === null) {
        // A base that --url switched to has not been through the change menu: say what it leaves, once.
        if (await switchBase(setup, screen, base)) {
          return "saved";
        }
      } else {
        await chooseEnvFile(setup, screen);
      }
    }
  }
}

/** Offer a fix while the installed pg tools can't serve the server. False when the user skipped it. */
async function fixTools(setup: Setup, terminal: Terminal, screen: Screen): Promise<boolean> {
  let failed: string | null = null;
  for (let issue = setup.toolsIssue(); issue !== null; issue = setup.toolsIssue()) {
    const { install, installed, serverMajor } = issue;
    const found = installed.length > 0 ? `Only version ${installed.join(", ")} found` : "None found";
    const picked: "folder" | "install" | "skip" | null = await screen.choose<"folder" | "install" | "skip">(
      `Snapshots need pg_dump and pg_restore ${serverMajor}`,
      [`${found}, the server is ${serverMajor}.`, ...(failed === null ? [] : [failed])],
      [
        ...(install ? [{ label: "Install it now", note: install, value: "install" as const }] : []),
        { label: "Use tools from another folder", value: "folder" },
        { label: "Skip, set up without a snapshot", value: "skip" },
      ]
    );
    if (picked === "install" && install) {
      screen.draw([""]);
      terminal.leave();
      try {
        await withProgress(terminal, install, (onEvent) => runInstall(install, onEvent));
        failed = null;
      } catch (error) {
        failed = error instanceof Error ? error.message : String(error);
      } finally {
        terminal.enter();
      }
    } else if (picked === "folder") {
      const dir = await screen.input("Folder with pg_dump and pg_restore", "", (value) => toolsFolderProblem(value, serverMajor));
      if (dir !== null) {
        setup.draft.pgBinDir = toolsFolder(dir);
        setup.save();
      }
    } else {
      return false;
    }
  }
  return true;
}

/** The directory that holds the tools: the one given, or its `bin`. */
const toolsFolder = (dir: string): string | undefined =>
  [...toolDirsByMajor([resolve(dir), join(resolve(dir), "bin")], majorOfTool).values()].at(0);

function toolsFolderProblem(dir: string, serverMajor: number | null): string | null {
  const found = toolsFolder(dir);
  if (found === undefined) {
    return "There is no working pg_dump and pg_restore in that folder.";
  }
  const issue = localToolsIssue(serverMajor, found);
  return issue === null ? null : `Those are version ${majorOfTool(join(found, "pg_dump"))}, and the server is ${serverMajor}.`;
}

/** What was set up for coding agents. */
interface AgentSetup {
  allowedIn: string | null;
  noteIn: string[];
  skill: string | null;
}

/**
 * Offer the agent skill, with the commands agents may run without asking, unless both are in place;
 * then the note in the project's agent instructions, unless it is there.
 */
async function offerAgentSetup(setup: Setup, screen: Screen): Promise<AgentSetup> {
  const done: AgentSetup = { allowedIn: null, noteIn: [], skill: null };
  if (!(skillInstalled() && commandsAllowed())) {
    const picked = await screen.choose<"all" | "skill" | "skip">(
      "Do you use an AI coding agent?",
      ["The Branchkit skill tells it to ask you before its work touches the database:", "a branched database, or the shared one?"],
      [
        {
          label: "Install the skill and allow its safe commands",
          note: `in every repo, Claude Code may run ${SAFE_COMMANDS.join(", ")} without asking`,
          value: "all",
        },
        {
          label: "Install the skill only",
          note: "for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot",
          value: "skill",
        },
        { label: "Skip", note: "`branchkit skill install` does it later", value: "skip" },
      ]
    );
    if (picked === "all" || picked === "skill") {
      done.skill = installSkill().path;
    }
    if (picked === "all") {
      try {
        done.allowedIn = allowCommands();
      } catch {
        // Settings it can't read are left as they are; the commands just ask.
      }
    }
    if (picked !== "all" && picked !== "skill") {
      return done;
    }
  }
  const targets = noteTargets(setup.worktreePath);
  if (targets.length > 0) {
    const files = targets.map((target) => target.file).join(" and ");
    const add = await screen.choose(
      `Add a note to ${files}?`,
      [
        "Agents read it in every session, so they ask about the database even without the skill.",
        "It is a file you commit, so your team gets it too.",
      ],
      [
        {
          label: "Yes, add it",
          note: targets.some((target) => target.create) ? `creates ${files}` : "seven lines at the end",
          value: true,
        },
        { label: "No", value: false },
      ]
    );
    if (add) {
      done.noteIn = writeNote(setup.worktreePath);
    }
  }
  return done;
}

/**
 * Offer to keep an env file that git would pick up out of it: the file gets a connection string. The rule goes
 * into the repo's own exclude file, which its worktrees share and no commit carries. Returns that file.
 */
async function offerIgnore(setup: Setup, screen: Screen): Promise<string | null> {
  const file = setup.envFileShown();
  const { ignored, problem } = await checkEnvFile(setup.worktreePath, file);
  if (ignored || problem !== null) {
    return null;
  }
  const add = await screen.choose(
    `Keep ${file} out of git?`,
    ["It will hold your database URL, and git does not ignore it yet."],
    [
      { label: "Yes, ignore it in this repo", note: "one line in .git/info/exclude, nothing to commit", value: true },
      { label: "No, leave it", note: "add it to .gitignore yourself", value: false },
    ]
  );
  if (!add) {
    return null;
  }
  const git = ["-C", setup.worktreePath, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"];
  const path = (await promisify(execFile)("git", git)).stdout.trim();
  const rule = `/${posix.normalize(file)}`;
  mkdirSync(dirname(path), { recursive: true });
  const rules = existsSync(path) ? readFileSync(path, "utf8") : "";
  appendFileSync(path, `${rules === "" || rules.endsWith("\n") ? "" : "\n"}${rule}\n`);
  return path;
}

/**
 * After a switch of env file or variable: offer to move each worktree's connection string along, so the old
 * line does not stay behind. Asked every time; no is the answer that changes nothing.
 */
async function offerMove(setup: Setup, screen: Screen): Promise<Moved | null> {
  const lines = await setup.oldEnvLines();
  if (lines.length === 0) {
    return null;
  }
  const { from, to } = movedText(lines);
  const go = await screen.choose(
    `Remove the old ${from.replace(" in ", " line from ")}?`,
    [
      `${plural(lines.length, "worktree")} still ${lines.length === 1 ? "has" : "have"} it, from before this change.`,
      `${lines.length === 1 ? "It gets" : "Each gets"} ${to} first, so its app stays on its database.`,
    ],
    [
      { label: "Yes, move it", note: "write the new line, then remove the old one, and a file it leaves empty", value: true },
      { label: "No, leave it", note: "nothing in the worktrees changes", value: false },
    ]
  );
  const moved = go ? await setup.moveEnvLines(lines) : 0;
  return { kept: go ? lines.length - moved : 0, moved, to };
}

/** What the offer to move the old lines came to: how many moved, and how many a yes could not move. */
interface Moved {
  kept: number;
  moved: number;
  to: string;
}

/**
 * The guided setup; nothing is saved unless the outcome is `saved`.
 */
async function guidedInit(
  setup: Setup,
  opts: InitOptions,
  io: Io,
  terminal: Terminal
): Promise<{ agents: AgentSetup | null; built: boolean; ignoredIn: string | null; moved: Moved | null; outcome: InitOutcome }> {
  const screen = new Screen(terminal);
  let ignoredIn: string | null;
  let moved: Moved | null;
  let agents: AgentSetup;
  let toolsReady: boolean;
  terminal.enter();
  try {
    const outcome = await confirmSummary(setup, terminal, screen, Boolean(opts.firstRun));
    if (outcome !== "saved") {
      screen.keep();
      io.err(setup.hasSaved ? "nothing changed" : "nothing saved — run `branchkit init` to set this repo up");
      return { agents: null, built: false, ignoredIn: null, moved: null, outcome };
    }
    // The summary stays on screen with its answer, and where that went, in place of the question.
    const accepted = {
      ...(await setup.summary()),
      currentIn: setup.currentIn(),
      firstTime: !setup.hasSaved,
      leave: "",
      savedIn: setup.shownPath(),
    };
    setup.save();
    screen.draw(summaryLines(accepted, screen.color, screen.width));
    screen.keep();
    ignoredIn = await offerIgnore(setup, screen);
    moved = await offerMove(setup, screen);
    agents = await offerAgentSetup(setup, screen);
    toolsReady = await fixTools(setup, terminal, screen);
    screen.draw([""]);
  } finally {
    terminal.leave();
  }
  const built = toolsReady && opts.snapshot !== false && !setup.hasSnapshot();
  if (built) {
    await withProgress(terminal, "build the first snapshot", (onEvent) => setup.buildSnapshot(onEvent)).catch(snapshotFailed);
  }
  return { agents, built, ignoredIn, moved, outcome: "saved" };
}

function snapshotFailed(error: unknown): never {
  const reason = error instanceof Error ? error.message : String(error);
  throw new Error(`the setup is saved, but building the first snapshot failed: ${reason} — \`branchkit new\` tries it again`, {
    cause: error,
  });
}

/** `init` — set this repo up: guided on a terminal, from flags and detection otherwise. Tests inject the terminal. */
export async function runInit(globals: Globals, io: Io, opts: InitOptions = {}, injected?: Terminal): Promise<InitOutcome> {
  const setup = await Setup.open(globals, opts);
  let built = false;
  let ignoredIn: string | null = null;
  let agents: AgentSetup | null = null;
  let left: string | null = null;
  let moved: Moved | null = null;
  const guided = Boolean(io.interactive && !globals.json && !globals.yes);
  if (guided) {
    const done = await guidedInit(setup, opts, io, injected ?? processTerminal(io, { inline: true }));
    if (done.outcome !== "saved") {
      return done.outcome;
    }
    ({ agents, built, ignoredIn, moved } = done);
  } else {
    if (setup.draft.base === null) {
      throw new RefusalError("no base database found — pass --url postgres://user:password@localhost:5432/database");
    }
    const problem = setup.draft.base.problem ?? (await setup.envProblem());
    if (problem !== null) {
      throw new RefusalError(problem);
    }
    left = await setup.leftBy(setup.draft.base);
    setup.save();
    // Nobody to ask: the worktrees' files stay as they are, and this says so. A later run has no switch to offer the move for.
    const old = await setup.oldEnvLines();
    if (old.length > 0) {
      const { from, to } = movedText(old);
      io.err(
        `note: ${plural(old.length, "worktree")} still ${old.length === 1 ? "has its" : "have their"} database URL as ${from} — \`branchkit new\` there writes ${to}, and the old line is yours to remove`
      );
    }
    if (opts.snapshot !== false && !setup.hasSnapshot()) {
      const issue = setup.toolsIssue();
      if (issue) {
        io.err(`warning: no snapshot built — ${issue.message}`);
      } else {
        await setup.buildSnapshot(progress(io)).catch(snapshotFailed);
        built = true;
      }
    }
  }
  const result = {
    base: setup.draft.base?.name,
    envFile: setup.draft.envFile,
    envKey: setup.draft.envKey,
    settings: setup.path,
    snapshotBuilt: built,
  };
  const lines = [
    // The guided setup has drawn where it was saved.
    ...(guided ? [] : [`Saved for this repo in ${setup.path}`]),
    ...(built ? [`Built the first snapshot, ${setup.snapshotName()}`] : []),
    ...(left
      ? [
          `Left behind, of ${dbNameFromConnectionString(setup.savedUrl ?? "")}: ${left}. They stay on the server, but Branchkit no longer lists them.`,
        ]
      : []),
    ...(agents?.skill ? [`Installed the agent skill, ${agents.skill}`] : []),
    ...(agents?.allowedIn ? [`Claude Code may run the safe branchkit commands without asking, by rules in ${agents.allowedIn}`] : []),
    ...(agents?.noteIn.length ? [`Added the database note to ${agents.noteIn.join(" and ")} — commit it to share it with your team`] : []),
    ...(ignoredIn ? [`Git now ignores ${setup.envFileShown()}, by a line in ${ignoredIn}`] : []),
    ...(moved && moved.moved > 0 ? [`Moved the database URL of ${plural(moved.moved, "worktree")} to ${moved.to}`] : []),
    ...(moved && moved.kept > 0 ? [`${plural(moved.kept, "worktree")} kept the old line: the new one could not be written there`] : []),
    "Next: run `branchkit new` in a worktree that needs its own database",
  ];
  io.out(globals.json ? JSON.stringify(result) : lines.join("\n"));
  return "saved";
}

/** Whether bare `branchkit` should start with the setup: nothing is saved, and neither --url nor --yes asks it to just go on. */
export async function needsInit(globals: Globals): Promise<boolean> {
  return !(globals.url || globals.yes) && readSettings(await settingsPath(resolve(globals.worktree ?? process.cwd()))) === null;
}
