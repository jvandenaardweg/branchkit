/**
 * `branchkit init` — the guided setup: work out the base database, env file and
 * variable, show them once, and save them for the repo (./settings). Every guess can
 * be changed before saving, missing pg tools are installed on the spot, and the first
 * snapshot is built so the first `new` is instant. Off a terminal (or with --json or
 * --yes) it takes the same values from flags and detection, and refuses what it can't use.
 */
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join, posix, resolve } from "node:path";
import { promisify } from "node:util";

import { detectInjectionTarget, envFileProblem } from "@branchkit/core/env-injection";
import { RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { defaultNamingForBase, dbNameFromConnectionString, isBackupDbName } from "@branchkit/core/worktree-naming";
import { type DbMeta, parseDbMeta, refreshSnapshot } from "@branchkit/core/worktree-ops";
import { getMainWorktreeRoot } from "@branchkit/node/git";
import { connectionStringForDb, createConnector, serverMajorVersion } from "@branchkit/node/pg-client";
import { pgConnectionParams } from "@branchkit/node/pg-connection-url";

import { type Globals, type Io, progress } from "./commands";
import { assertBaseUrl, buildContext, type ConnectionCandidate, connectionCandidates, detectMigration, isDerivedDb } from "./context";
import { familyOf, findEnvRefs } from "./env-refs";
import { type Choice, choiceLines, clip, inputLines, type Summary, summaryLines } from "./init-view";
import { isCancel, isEnter, processTerminal, runInstall, type Terminal } from "./interactive";
import { applyEvent, busyLines, editField, failureText, type Field, startActivity } from "./interactive-model";
import { localToolsIssue, majorOfTool, type ToolsIssue, toolDirsByMajor } from "./pg-tools";
import { type CliSettings, injectionFor, injectionProblem, readSettings, settingsPath, writeSettings } from "./settings";
import { installSkill, skillInstalled } from "./skill";
import { formatSize } from "./tree";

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

/** The databases that can be a base: not Postgres' own, nor any copy Branchkit made. */
export function baseChoices(databases: ServerDb[]): ServerDb[] {
  const namings = databases.map((db) => defaultNamingForBase(db.name));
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
    } else if (isDerivedDb(db.meta)) {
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
 * The first candidate, in precedence order. Only a branch database is passed over: that
 * is what a shell that loaded a worktree's env file leaves in $DATABASE_URL. Any other
 * problem is shown, because silently using the next source would hide it.
 */
async function findBase(candidates: ConnectionCandidate[], allowRemote: (source: Base["source"]) => boolean): Promise<Base | null> {
  let first: Base | null = null;
  for (const { source, url } of candidates) {
    const base = await checkBase(url, source, allowRemote(source));
    if (!base.derived || source === "flag") {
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

async function gitSucceeds(cwd: string, ...args: string[]): Promise<boolean> {
  try {
    await promisify(execFile)("git", ["-C", cwd, ...args]);
    return true;
  } catch {
    return false;
  }
}

/** The connection string carries a password, so a file git tracks is refused and one it would pick up is flagged. */
async function checkEnvFile(
  worktreePath: string,
  file: string
): Promise<{ ignored: boolean; note: string | null; problem: string | null }> {
  const problem = envFileProblem(worktreePath, file);
  if (problem !== null) {
    return { ignored: false, note: null, problem: `${problem}. Choose another file that git ignores.` };
  }
  const ignored = await gitSucceeds(worktreePath, "check-ignore", "-q", "--", file);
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
  const draw = (): void => screen.draw(busyLines([activity], Date.now()));
  const ticker = setInterval(draw, 100);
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

class Setup {
  readonly draft: Draft;
  readonly mainWorktreeRoot: string;
  /** Where the settings are saved. */
  readonly path: string;
  readonly worktreePath: string;
  private allowRemoteSaved = false;
  private readonly globals: Globals;

  constructor(globals: Globals, mainWorktreeRoot: string, path: string, draft: Draft) {
    this.draft = draft;
    this.globals = globals;
    this.mainWorktreeRoot = mainWorktreeRoot;
    this.path = path;
    this.worktreePath = resolve(globals.worktree ?? process.cwd());
  }

  static async open(globals: Globals, opts: InitOptions): Promise<Setup> {
    const worktreePath = resolve(globals.worktree ?? process.cwd());
    const path = await settingsPath(worktreePath);
    const mainWorktreeRoot = await getMainWorktreeRoot(worktreePath);
    let saved: CliSettings | null = null;
    try {
      saved = readSettings(path);
    } catch {
      // A broken file is what running init again is for: start over from detection.
    }
    const savedFile = saved && !saved.injection.autoDetect ? (saved.injection.targetFile ?? null) : null;
    const setup = new Setup(globals, mainWorktreeRoot, path, {
      base: null,
      envFile: opts.envPath ?? savedFile,
      envKey: opts.envKey ?? saved?.injection.key ?? "DATABASE_URL",
      pgBinDir: saved?.pgBinDir,
    });
    setup.allowRemoteSaved = Boolean(saved?.allowRemote);
    const candidates = connectionCandidates({ envKey: setup.draft.envKey, url: globals.url }, mainWorktreeRoot, saved);
    setup.draft.base = await findBase(candidates, (source) => setup.allowsRemote(source));
    return setup;
  }

  allowsRemote(source: Base["source"]): boolean {
    return Boolean(this.globals.allowRemote || (source === "saved" && this.allowRemoteSaved));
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

  toolsIssue(): ToolsIssue | null {
    return localToolsIssue(this.draft.base?.server?.major ?? null, this.draft.pgBinDir);
  }

  snapshotName(): string {
    return defaultNamingForBase(this.draft.base?.name ?? "").snapshotDbName;
  }

  hasSnapshot(): boolean {
    return Boolean(this.draft.base?.server?.databases.some((db) => db.name === this.snapshotName()));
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

  async summary(): Promise<Omit<Summary, "leave">> {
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
      migrations:
        migration.type === "none"
          ? null
          : { path: migration.migrationsPath ?? "", tool: migration.type === "prisma" ? "Prisma" : "Drizzle" },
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
      pgBinDir,
      url: base.url,
    });
  }

  async buildSnapshot(onEvent: OnEvent): Promise<void> {
    // Through the saved settings, like every later command — so this also proves they work.
    const context = await buildContext({ worktree: this.globals.worktree }, onEvent);
    try {
      await refreshSnapshot(context.ctx);
    } finally {
      await context.dispose();
    }
  }
}

function serverLabel(url: string): string {
  try {
    const { host, port } = pgConnectionParams(url);
    return `${decodeURIComponent(host)}:${port}`;
  } catch {
    return "not a postgres:// URL";
  }
}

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
        const facts = [
          db.sizeBytes === null ? null : formatSize(db.sizeBytes),
          db.tables === null ? null : `${db.tables} ${db.tables === 1 ? "table" : "tables"}`,
        ];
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
        setup.draft.base = await setup.check(connectionStringForDb(server.url, picked), source);
        return true;
      }
    }
    const answer = await askBaseUrl(setup, screen, typed);
    if (answer === null) {
      return false;
    }
    if (answer.base) {
      setup.draft.base = answer.base;
      return true;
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
    setup.draft.envFile === null ? 0 : files.indexOf(setup.draft.envFile) + 1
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

async function changeSomething(setup: Setup, screen: Screen): Promise<void> {
  let last = 0;
  for (;;) {
    const { base, envFile, envKey } = setup.draft;
    const steps = [chooseBase, chooseEnvFile, chooseEnvKey];
    const picked = await screen.choose<number>(
      "What do you want to change?",
      [],
      [
        { label: "Base database", note: base?.name ?? "not found", value: 0 },
        { label: "Env file", note: envFile ?? `detected, ${setup.envFileShown()} here`, value: 1 },
        { label: "Variable", note: envKey, value: 2 },
        { label: "Done", value: 3 },
      ],
      last
    );
    if (picked === null || picked === 3) {
      return;
    }
    // Changed: on to Done. Backed out: stay where they were.
    last = (await steps[picked](setup, screen)) ? 3 : picked;
  }
}

/** The summary, until it is accepted (`saved`: the caller does that) or left. */
async function confirmSummary(setup: Setup, terminal: Terminal, screen: Screen, firstRun: boolean): Promise<InitOutcome> {
  for (;;) {
    const summary = { ...(await setup.summary()), leave: firstRun ? "skip" : "cancel" };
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
        return "saved";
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

function toolsFolderProblem(dir: string, serverMajor: number): string | null {
  const found = toolsFolder(dir);
  if (found === undefined) {
    return "There is no working pg_dump and pg_restore in that folder.";
  }
  const issue = localToolsIssue(serverMajor, found);
  return issue === null ? null : `Those are version ${majorOfTool(join(found, "pg_dump"))}, and the server is ${serverMajor}.`;
}

/** Offer the agent skill, unless this version of it is installed. Returns the installed file. */
async function offerSkill(screen: Screen): Promise<string | null> {
  if (skillInstalled()) {
    return null;
  }
  const install = await screen.choose(
    "Do you use an AI coding agent?",
    ["The Branchkit skill tells it to ask you before its work touches the database:", "a branched database, or the shared one?"],
    [
      { label: "Install the skill", note: "for Claude Code, and Codex and OpenCode if you have them", value: true },
      { label: "Skip", note: "`branchkit skill install` does it later", value: false },
    ]
  );
  return install ? installSkill().path : null;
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
  const git = async (...args: string[]): Promise<string> =>
    (await promisify(execFile)("git", ["-C", setup.worktreePath, "rev-parse", ...args])).stdout.trim();
  const path = await git("--path-format=absolute", "--git-path", "info/exclude");
  // The file is relative to where the setup runs, a rule to the top of the checkout.
  const rule = `/${posix.normalize(`${await git("--show-prefix")}${file}`)}`;
  mkdirSync(dirname(path), { recursive: true });
  const rules = existsSync(path) ? readFileSync(path, "utf8") : "";
  appendFileSync(path, `${rules === "" || rules.endsWith("\n") ? "" : "\n"}${rule}\n`);
  return path;
}

/**
 * The guided setup; nothing is saved unless the outcome is `saved`.
 */
async function guidedInit(
  setup: Setup,
  opts: InitOptions,
  io: Io,
  terminal: Terminal
): Promise<{ built: boolean; ignoredIn: string | null; outcome: InitOutcome; skill: string | null }> {
  const screen = new Screen(terminal);
  let ignoredIn: string | null;
  let skill: string | null;
  let toolsReady: boolean;
  terminal.enter();
  try {
    const outcome = await confirmSummary(setup, terminal, screen, Boolean(opts.firstRun));
    if (outcome !== "saved") {
      screen.keep();
      io.err("nothing saved — run `branchkit init` to set this repo up");
      return { built: false, ignoredIn: null, outcome, skill: null };
    }
    setup.save();
    screen.keep();
    ignoredIn = await offerIgnore(setup, screen);
    skill = await offerSkill(screen);
    toolsReady = await fixTools(setup, terminal, screen);
    screen.draw([""]);
  } finally {
    terminal.leave();
  }
  const built = toolsReady && opts.snapshot !== false && !setup.hasSnapshot();
  if (built) {
    await withProgress(terminal, "build the first snapshot", (onEvent) => setup.buildSnapshot(onEvent)).catch(snapshotFailed);
  }
  return { built, ignoredIn, outcome: "saved", skill };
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
  let skill: string | null = null;
  if (io.interactive && !globals.json && !globals.yes) {
    const done = await guidedInit(setup, opts, io, injected ?? processTerminal(io, { inline: true }));
    if (done.outcome !== "saved") {
      return done.outcome;
    }
    ({ built, ignoredIn, skill } = done);
  } else {
    if (setup.draft.base === null) {
      throw new RefusalError("no base database found — pass --url postgres://user:password@localhost:5432/database");
    }
    const problem = setup.draft.base.problem ?? (await setup.envProblem());
    if (problem !== null) {
      throw new RefusalError(problem);
    }
    setup.save();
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
  io.out(
    globals.json
      ? JSON.stringify(result)
      : `Saved for this repo in ${setup.path}${built ? `\nBuilt the first snapshot, ${setup.snapshotName()}` : ""}${skill ? `\nInstalled the agent skill, ${skill}` : ""}${ignoredIn ? `\nGit now ignores ${setup.envFileShown()}, by a line in ${ignoredIn}` : ""}\nNext: run \`branchkit new\` in a worktree that needs its own database`
  );
  return "saved";
}

/** Whether bare `branchkit` should start with the setup: nothing is saved, and neither --url nor --yes asks it to just go on. */
export async function needsInit(globals: Globals): Promise<boolean> {
  return !(globals.url || globals.yes) && readSettings(await settingsPath(resolve(globals.worktree ?? process.cwd()))) === null;
}
