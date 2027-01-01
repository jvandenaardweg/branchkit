/**
 * The setup as `init` has it so far: what was found, what was changed, and what is saved in the end.
 */
import { homedir } from "node:os";
import { basename, posix } from "node:path";

import { listManagedDbs } from "@branchkit/core/db-catalog";
import { isIgnored } from "@branchkit/core/env-injection";
import { RefusalError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";
import { defaultNamingForBase, isBackupDbName } from "@branchkit/core/worktree-naming";
import { listCheckpoints, listStartCopies, refreshSnapshot } from "@branchkit/core/worktree-ops";
import { createConnector, databaseSizeBytes } from "@branchkit/node/pg-client";

import { familyAt, pointWorktreeAt } from "../../actions/env-files";
import { type CloneSettings, loadSettings } from "../../checkout-settings";
import {
  assertBaseUrl,
  candidatePlace,
  type CliContext,
  type ConnectionCandidate,
  connectionCandidates,
  detectMigration,
  familyKey,
  isDerivedDb,
  locateRepo,
  mainBranch,
  migrationToolName,
  namedCandidates,
  namingFor,
  type RepoPlace,
  savedBaseName,
  serverKey,
  withContext,
} from "../../context";
import {
  detectEnvFile,
  envSpot,
  envSpotProblem,
  familyOf,
  findEnvRefs,
  isLeftover,
  lookForEnvFiles,
  onlyForTests,
  removeLeftover,
} from "../../env-refs";
import { folderOf, type Globals, silent } from "../../io";
import { escaped, tilde } from "../../output/text";
import { localToolsIssue, type ToolsFor, type ToolsIssue } from "../../pg-tools";
import { placeTree } from "../../project-tree";
import {
  DEFAULT_ENV_KEY,
  injectionProblem,
  isConnectionKey,
  readSettings,
  type SavedSettings,
  SETTINGS_FILENAME,
  shownSettingsPath,
  writeSettings,
} from "../../settings";
import type { InitOptions } from "./init";
import { leftBehindText, type MovedLine, type Summary } from "./init-view";
import { type Base, type BaseSource, checkBase, findBase, type Server, serverLabel } from "./server";

/** The connection string carries a password, so a file git tracks is refused and one it would pick up is flagged. */
export async function checkEnvFile(
  worktreePath: string,
  file: string
): Promise<{ ignored: boolean; note: string; problem: null } | { ignored: false; note: null; problem: string }> {
  const problem = envSpotProblem(worktreePath, file);

  if (problem !== null) {
    return { ignored: false, note: null, problem: `${problem}. Choose another file that git ignores.` };
  }

  const ignored = isIgnored(worktreePath, file);

  return { ignored, note: ignored ? "ignored by git" : "not ignored by git yet: this setup does that", problem: null };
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

export class Setup {
  readonly draft: Draft;
  readonly mainWorktreeRoot: string;
  /** Where the settings are saved. */
  readonly path: string;
  readonly worktreePath: string;
  /** True once the change menu changed something: the summary then no longer shows the saved setup. */
  changed = false;
  /** The base whose switch the user already said yes to in this run, as familyKey gives it. */
  switchAccepted: string | null = null;
  /** Whether nobody chose the variable: then it is the one that the base's URL was found in. */
  private envKeyOpen = false;
  /** What the change menu answered about remote hosts; null while it was not asked. */
  private allowRemoteChosen: boolean | null = null;
  private readonly globals: Globals;
  private readonly identity: RepoPlace["identity"];
  private readonly inPrimary: boolean;
  /** As they were before this run. */
  private readonly settings: CloneSettings;

  constructor(
    globals: Globals,
    { identity, inPrimary, mainWorktreeRoot, settingsFile, worktreePath }: RepoPlace,
    settings: CloneSettings,
    draft: Draft
  ) {
    this.draft = draft;
    this.globals = globals;
    this.identity = identity;
    this.inPrimary = inPrimary;
    this.mainWorktreeRoot = mainWorktreeRoot;
    this.path = settingsFile;
    this.settings = settings;
    this.worktreePath = worktreePath;
  }

  /** The setup as saved before this run; null when nothing was. */
  private get saved(): SavedSettings | null {
    return this.settings.saved;
  }

  /** What the project's file says, for everyone: that is not chosen here. */
  get fromProject(): Summary["fromProject"] {
    const { envFile, envKey } = this.settings.at(this.worktreePath);

    return {
      envFile: envFile.source === "project",
      envKey: envKey.source === "project",
      migrations: this.settings.main.migrations ?? null,
    };
  }

  /** Whether a setup was saved for this repo before this run. */
  get hasSaved(): boolean {
    return this.saved !== null;
  }

  /** The name of the base as saved before this run; null when nothing was. */
  get savedBase(): string | null {
    return this.saved && savedBaseName(this.saved.url);
  }

  /** The name of the base that is chosen: what is done with it is done once there is one. */
  get baseName(): string {
    return (this.draft.base as Base).name;
  }

  /** `text`, and then where the base is from, for one that was found where only `init` looks: nobody named that variable. */
  found(text: string): string[] {
    const base = this.draft.base as Base;

    return base.named ? [escaped(`${text} ${candidatePlace(base)}`)] : [];
  }

  /** The server of that base, reached while it was checked. */
  private get server(): Server {
    return (this.draft.base as Base).server as Server;
  }

  static async open(globals: Globals, opts: InitOptions): Promise<Setup> {
    const dir = folderOf(globals);
    const place = await locateRepo(dir);
    let saved: SavedSettings | null = null;

    try {
      saved = readSettings(place.settingsFile);
    } catch {
      // A broken file is what running init again is for: start over from detection.
    }

    const settings = await loadSettings(place, saved);
    const { envFile, envKey } = settings.at(place.worktreePath);

    const flags = [
      { flag: opts.envPath && posix.normalize(opts.envPath), name: "envFile", setting: envFile },
      { flag: opts.envKey, name: "envKey", setting: envKey },
    ];

    for (const { flag, name, setting } of flags) {
      if (setting.source === "project" && flag !== undefined && flag !== setting.value) {
        throw new RefusalError(`${name} is ${setting.value} in the project's ${SETTINGS_FILENAME}. Change it there, for everyone`, {
          code: "SET_BY_PROJECT",
        });
      }
    }

    const { problem } = envFile.source === "project" ? await checkEnvFile(place.worktreePath, String(envFile.value)) : { problem: null };

    if (problem !== null) {
      throw new RefusalError(`envFile in the project's ${SETTINGS_FILENAME} can't be used: ${problem}`, { code: "BAD_PROJECT_FILE" });
    }

    const setup = new Setup(globals, place, settings, {
      base: null,
      envFile: opts.envPath ?? envFile.value,
      envKey: opts.envKey ?? envKey.value,
      pgBinDir: saved?.pgBinDir,
    });

    const candidates = await connectionCandidates(
      { elsewhere: true, envKey: opts.envKey, url: globals.url },
      place.mainWorktreeRoot,
      settings
    );

    setup.envKeyOpen = opts.envKey === undefined && envKey.source === "default";
    setup.take(await findBase(candidates, (source) => setup.allowsRemote(source)));

    return setup;
  }

  /**
   * Make `base` the one of this setup. Its URL goes back where it was found: an app reads that variable, whatever its name.
   * Nobody here chose that name, so it is one that a connection string belongs in, as for the project's file.
   */
  take(base: Base | null): void {
    this.draft.base = base;

    if (this.envKeyOpen) {
      this.draft.envKey = base?.named?.isUrl && isConnectionKey(base.named.key) ? base.named.key : DEFAULT_ENV_KEY;
    }
  }

  /** Make `key` the variable, as somebody here chose it: it stays, whatever base is taken after this. */
  chooseEnvKey(key: string): void {
    this.draft.envKey = key;
    this.envKeyOpen = false;
  }

  /** The saved yes counts for the saved connection string only; one given in this run counts for whatever it then saves. */
  allowsRemote(source: Base["source"]): boolean {
    return Boolean(this.globals.allowRemote || (this.allowRemoteChosen ?? (source === "saved" && this.saved?.allowRemote)));
  }

  async chooseRemote(allow: boolean): Promise<void> {
    this.allowRemoteChosen = allow;
    const { base } = this.draft;

    this.draft.base = base && (await this.check(base));
  }

  /** What a switch to `next` leaves on the saved base's server; null when it is no switch, or nothing is left. */
  async leftBy(next: Base): Promise<string | null> {
    const from = this.saved?.url ?? null;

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
      const sizes = await Promise.all(names.map((name) => databaseSizeBytes(connector, name)));
      const backups = managed.filter((db) => isBackupDbName(db.name, naming)).length;
      const snapshot = managed.some((db) => db.name === naming.snapshotDbName);

      return leftBehindText({
        backups,
        // Everything else under the prefix: the snapshot's staging copy is counted with the branches it would serve.
        branches: managed.length - backups - startCopies.length - (snapshot ? 1 : 0),
        bytes: sizes.reduce<number>((sum, size) => sum + Number(size), 0),
        checkpoints: checkpoints.length,
        snapshot: snapshot ? naming.snapshotDbName : null,
        startCopies: startCopies.length,
      });
    } catch {
      // The old server is gone or refuses: nothing to count, and the switch is still theirs to make.
      return null;
    }
  }

  check(base: BaseSource): Promise<Base> {
    return checkBase(base, this.allowsRemote(base.source));
  }

  /** The databases that the project's env files name. With one it is found already, with more they are to choose from. */
  named(): Promise<ConnectionCandidate[]> {
    return namedCandidates(this.mainWorktreeRoot, this.draft.envKey, true);
  }

  envFileShown(): string {
    return this.draft.envFile ?? this.envFileFound();
  }

  /** The env file that a worktree gets when none is chosen. */
  envFileFound(): string {
    return detectEnvFile(this.worktreePath, this.mainWorktreeRoot, this.draft.envKey, undefined, this.draft.base?.name);
  }

  async envProblem(): Promise<string | null> {
    return injectionProblem(this.draft.envFile, this.draft.envKey) ?? (await checkEnvFile(this.worktreePath, this.envFileShown())).problem;
  }

  /** The settings file, while the summary shows what it holds; undefined once something differs. */
  private currentIn(): string | undefined {
    const { base, envFile, envKey, pgBinDir } = this.draft;
    const { saved } = this;
    const before = this.settings.at(this.worktreePath);

    // Against what the file holds: --env-path or --env-key makes the summary differ from it.
    const same =
      saved !== null &&
      !this.changed &&
      base?.source === "saved" &&
      envFile === before.envFile.value &&
      envKey === before.envKey.value &&
      pgBinDir === saved.pgBinDir;

    return same ? this.shownPath() : undefined;
  }

  shownPath(): string {
    return tilde(shownSettingsPath(this.path, this.mainWorktreeRoot, this.inPrimary), homedir());
  }

  /** With the tools in `dir`, for the base as it is now. */
  toolsFrom(dir?: string): ToolsFor {
    const { base } = this.draft;

    return { dir, serverMajor: base?.server?.major ?? null, url: base?.server ? base.url : null };
  }

  toolsIssue(): ToolsIssue | null {
    return localToolsIssue(this.toolsFrom(this.draft.pgBinDir));
  }

  /** What `branchkit new` would give a database here; null on the main branch, and on one that has its own already. */
  async newTarget(): Promise<string | null> {
    const { branch, branchDb } = this.identity;

    if (!this.inPrimary) {
      return "this worktree";
    }

    return branch === null || branchDb !== null || branch === (await mainBranch(this)) ? null : branch;
  }

  snapshotName(): string {
    return defaultNamingForBase(this.baseName).snapshotDbName;
  }

  /** Whether the snapshot is there, and of this base: another one can derive the same name (`shop`, `shop_development`). */
  hasSnapshot(): boolean {
    const snapshot = this.server.databases.find((db) => db.name === this.snapshotName());

    if (snapshot === undefined) {
      return false;
    }

    // One from before snapshots recorded their base was taken of the base saved then.
    const saved = this.savedBase;
    const savedShares = saved !== null && namingFor(saved)?.snapshotDbName === snapshot.name;

    return (snapshot.meta.clonedFrom ?? (savedShares ? saved : this.baseName)) === this.baseName;
  }

  /** The primary checkout's other settings that lead to the base, which `new` redirects as well. */
  async alsoRedirected(): Promise<Summary["alsoRedirected"]> {
    const { base, envKey } = this.draft;

    if (base === null || base.problem !== null) {
      return null;
    }

    // As othersOf tells them, from what was read of the server already: nothing is saved yet to open a context with.
    const onServer = new Set(this.server.databases.map(({ name }) => name));
    const own = this.server.databases.filter(({ meta, name }) => name !== base.name && !isDerivedDb(meta));

    const family = {
      ...familyOf(base.url, defaultNamingForBase(base.name)),
      files: await lookForEnvFiles(this.mainWorktreeRoot),
      others: new Set(own.map(({ name }) => name)),
    };

    const found = findEnvRefs(this.mainWorktreeRoot, family);
    const tests = onlyForTests(found, { file: this.envFileShown(), key: envKey });
    const refs = found.filter(({ database, key }) => key !== envKey && (onServer.has(database) || !tests.has(database)));

    return refs.length === 0 ? null : { files: [...new Set(refs.map((ref) => ref.file))], keys: [...new Set(refs.map((ref) => ref.key))] };
  }

  async summary(): Promise<Omit<Summary, "leave">> {
    const { base, envFile, envKey } = this.draft;
    const { fromProject } = this;
    const migration = await detectMigration(this.mainWorktreeRoot, fromProject.migrations ?? undefined);
    const file = this.envFileShown();
    const invalid = injectionProblem(envFile, envKey);
    const checked = invalid === null ? await checkEnvFile(this.worktreePath, file) : { note: null, problem: invalid };

    return {
      base: base && {
        file: base.named ? candidatePlace(base) : base.file,
        name: base.name,
        problem: base.problem,
        server: serverLabel(base.url),
        serverMajor: base.server?.major ?? null,
        sizeBytes: base.server?.databases.find((db) => db.name === base.name)?.sizeBytes ?? null,
        source: base.source,
      },
      branchPattern: base && base.problem === null ? `${defaultNamingForBase(base.name).devDbPrefix}<branch>` : null,
      alsoRedirected: await this.alsoRedirected(),
      currentIn: this.currentIn(),
      envFile: file,
      envFileAuto: envFile === null,
      envFileNote: checked.note,
      envFileProblem: checked.problem,
      envKey,
      firstTime: !this.hasSaved,
      fromProject,
      migrations: migration.type === "none" ? null : { path: migration.migrationsPath, tool: migrationToolName(migration) },
      project: basename(this.mainWorktreeRoot),
      toolsIssue: base?.problem === null ? this.toolsIssue() : null,
    };
  }

  save(): void {
    const { base, envFile, envKey, pgBinDir } = this.draft;
    const { fromProject, saved } = this;

    if (!base || base.problem !== null) {
      throw new RefusalError(base?.problem ?? "no base database chosen", { code: base?.code ?? "NO_CONNECTION_STRING" });
    }

    writeSettings(this.path, {
      allowRemote: this.allowsRemote(base.source) || undefined,
      autoPrune: saved?.autoPrune,
      // A copy of what the project says would stay behind when that changes.
      envFile: fromProject.envFile ? saved?.envFile : (envFile ?? undefined),
      envKey: fromProject.envKey ? (saved?.envKey ?? DEFAULT_ENV_KEY) : envKey,
      merge: saved?.merge,
      pgBinDir,
      sharedIds: saved?.sharedIds,
      url: base.url,
    });
  }

  /**
   * After a save that moved the env file or the variable: the worktrees whose connection string is still
   * where it was written before, and can go. Best effort, like leftBy: without an answer nothing is offered.
   */
  async oldEnvLines(): Promise<OldLine[]> {
    const { envFile, envKey } = this.settings.at(this.worktreePath);

    if (!this.hasSaved || (envFile.value === this.draft.envFile && envKey.value === this.draft.envKey)) {
      return [];
    }

    try {
      return await this.withSaved(async (context) => {
        const { baseDbName } = context.naming;
        const { mainWorktreeRoot } = context;
        const old: OldLine[] = [];

        for (const { database, path, usesBase } of (await placeTree(context)).worktrees) {
          const worksOn = database ?? (usesBase ? baseDbName : null);
          const line = { from: envSpot(path, this.settings.at(path).injection), to: envSpot(path, context.settings.at(path).injection) };

          // A worktree that has not chosen was never written to: a line there is its user's.
          if (worksOn !== null) {
            const family = await familyAt(context, worksOn, path);

            if (isLeftover({ ...line, family, mainWorktreeRoot, root: path })) {
              old.push({ ...line, database: worksOn, path });
            }
          }
        }

        return old;
      });
    } catch {
      // oxlint-disable-next-line branchkit/no-error-as-empty -- best effort, as above
      return [];
    }
  }

  /**
   * Write each worktree's connection string where the setup now puts it, then take the old line out.
   * A worktree whose new line can't be written keeps the old one. Returns how many moved.
   */
  moveEnvLines(lines: OldLine[]): Promise<number> {
    return this.withSaved(async (context) => {
      let moved = 0;

      for (const { database, from, path, to } of lines) {
        try {
          await pointWorktreeAt(context, database, path);
          moved += removeLeftover(path, from, to, await familyAt(context, database, path)) ? 1 : 0;
        } catch {
          // Refused, e.g. git tracks the new file in this worktree: the old line stays, and is counted as not moved.
        }
      }

      return moved;
    });
  }

  async buildSnapshot(onEvent: OnEvent): Promise<void> {
    await this.withSaved((context) => refreshSnapshot(context.ctx), onEvent);
  }

  /** Through the saved settings, like every later command — so this also proves they work. */
  private withSaved<T>(fn: (context: CliContext) => Promise<T>, onEvent: OnEvent = silent): Promise<T> {
    return withContext({ worktree: this.globals.worktree }, onEvent, fn);
  }
}
