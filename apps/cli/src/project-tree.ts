/**
 * Everything there is of one project on the server: each database under the one it came from, the worktree it belongs to, and
 * how its migrations stand. `ls`, `status` and the interactive view show it; how it looks is in `output`.
 */
import { homedir } from "node:os";
import { basename } from "node:path";

import { branchNow, branchOfPrimary, type LocalBranches, wasDeleted } from "@branchkit/core/branch-id";
import { CodedError } from "@branchkit/core/errors";
import type { Doubt } from "@branchkit/core/orphans";
import type { MigrationStatus, SnapshotDrift } from "@branchkit/core/promote-presentation";
import { snapshotDataFreshness, type SnapshotDataFreshness } from "@branchkit/core/snapshot-freshness";
import { type DbWithMeta, SEVERAL_REPOS } from "@branchkit/core/worktree-link";
import {
  assessMigrationStatus,
  type MigrationAssessment,
  type MigrationReference,
  readMigrationStatus,
  snapshotDrift,
} from "@branchkit/core/worktree-migrations";
import { isBackupDbName, isWorktreeCloneDbName, type NamingConfig, parseBackupTimestamp } from "@branchkit/core/worktree-naming";
import { type CheckpointInfo, type DbMeta, kindOf, listCheckpoints, listStartCopies, parseDbMeta } from "@branchkit/core/worktree-ops";
import { type BranchWork, readBranchWork } from "@branchkit/node/branch-work";
import { type Checkout, type CheckoutCatalog, judgeCheckout, listHolders } from "@branchkit/node/checkout";
import { askingGitOnce } from "@branchkit/node/exec-git";
import { leftOverDbs } from "@branchkit/node/left-over";
import { resolveOriginMigrations } from "@branchkit/node/origin-migrations";
import { findOtherUse } from "@branchkit/node/other-clones";
import { databaseSizeBytes, listDatabases, serverMajorVersion } from "@branchkit/node/pg-client";
import { pgConnectionParams, serverAddressOf } from "@branchkit/node/pg-connection-url";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import { type About, nameRows, type RepoWork } from "./about";
import { type CliContext, mainBranch } from "./context";
import { escaped, otherUseText, tilde } from "./output/text";

/** A linked worktree, and the database it works on. */
interface WorktreeUse {
  branch: string | null;
  /** Its own database; null when it has none. */
  database: string | null;
  path: string;
  /** True once it chose the shared base (`use-base`); false while it has its own database, or nothing was chosen. */
  usesBase: boolean;
}

/** The name of a worktree's row: one no database can have, so nothing sends it to Postgres by mistake. */
export const worktreeRowName = (path: string): string => `worktree:${path}`;

/** What a row is called on screen: a checkpoint's label, a worktree's branch, else the database's name. */
export const rowLabel = (db: TreeDb): string => db.checkpoint ?? (db.role === "worktree" ? escaped(db.branch ?? "(detached)") : db.name);

export interface TreeDb {
  /** What the branch is about; null when nothing says so, and for a row that is no branch's. */
  about: About | null;
  /** When it was created: cloned, saved, backed up, or (snapshot) last refreshed. Null for base. */
  at: string | null;
  branch: string | null;
  /** A checkpoint's label; null for every other role. */
  checkpoint: string | null;
  /** The database the worktree this command runs in works on. */
  current: boolean;
  /** A branch database no worktree here uses, but that may still be in use, by another clone for one. Null for any other. */
  doubt: Doubt | null;
  /** The snapshot only: whether base has data written since it was taken. Null for every other role. */
  freshness: SnapshotDataFreshness | null;
  /** What there is no more of a branch database that is left over, as text. Undefined for every other row. */
  gone?: string;
  /** The branch that a branch database was made for, by its name of now, also when that branch is gone. Undefined when that was not recorded. */
  hadBranch?: string;
  /** A row whose branch is not merged as a pull request, and has no commits that the main branch has not. */
  idle?: boolean;
  /** Provenance: the database it was copied from, even when that one is gone. */
  from: string | null;
  /** A branch database only: how many rows the last merge into the base left only there. Undefined when none. */
  leftBehind?: string;
  /** A branch database that a worktree here uses: who in another clone does too, as text. Null or not there when nobody does. */
  otherUse?: string | null;
  /** The snapshot only: migrations it lacks (behind) or has beyond (ahead) base; null when unknown or another role. */
  snapshotDrift: SnapshotDrift | null;
  /** Null when there is nothing to compare: no worktree, or no migration tool. The base only has it while the primary checkout is on the main branch. */
  migrations: MigrationStatus | null;
  name: string;
  /** A branch database whose worktree or branch is gone for certain, as `prune` judges it. */
  orphan: boolean;
  /** The database it is drawn under — always one in the tree, or null for base. */
  parent: string | null;
  /** The directory it is used in; null for a branch that is not checked out, too. */
  path: string | null;
  pinned: boolean;
  /** `worktree`: no database, but a linked worktree without one of its own, drawn under the base it works on. */
  role: "backup" | "base" | "branch" | "checkpoint" | "snapshot" | "worktree";
  sizeBytes: number | null;
  /** A worktree row only: whether it chose the shared base, or nothing yet. Null for a database. */
  usesBase: boolean | null;
}

/** A row as it is shown. The snapshot is not: nobody works with it, and `new` and `reset` bring it up to date. */
export type ListedRow = TreeDb & { role: Exclude<TreeDb["role"], "snapshot"> };
export const isListed = (db: TreeDb): db is ListedRow => db.role !== "snapshot";

type CheckpointRow = TreeDb & { checkpoint: string; from: string };
/** Whether a row is a checkpoint, which always has a name and the database it is of. */
export const isCheckpoint = (db: TreeDb): db is CheckpointRow => db.role === "checkpoint";

/** The row of the base, which every tree has. */
export const baseOf = (dbs: TreeDb[]): TreeDb => dbs.find((db) => db.role === "base") as TreeDb;

/** The directory a row is used in, for what can only be done there: never the one this command happens to run in. */
export function worktreeOf({ name, path }: TreeDb): string {
  if (path === null) {
    throw new CodedError(`no worktree uses ${name}`, { code: "NOT_CHECKED_OUT" });
  }

  return path;
}

/** `writes`: the database's cumulative row-write counter (pg_stat_database), when known. */
interface CatalogRow extends DbWithMeta {
  sizeBytes: number | null;
  writes?: string | null;
}

export interface TreeInput {
  catalog: CatalogRow[];
  checkpoints: Array<CheckpointInfo & { sizeBytes: number | null }>;
  /** The database the invoking worktree works on; null on a detached HEAD. */
  currentDb: string | null;
  /** Which worktree has which database (`listHolders`). */
  holders: ReadonlyMap<string, { branch: string | null; path: string }>;
  /** The invoking worktree's root, to mark its row when it has no database. */
  herePath?: string;
  /** The databases no worktree here uses: null for one that is left over for certain, else why that can't be said. */
  leftOver?: ReadonlyMap<string, Doubt | null>;
  /** The repo's local branches, so a branch switch is not mistaken for a rename; undefined: unknown. */
  localBranches?: LocalBranches;
  naming: NamingConfig;
  /** Paths of the worktrees that chose the shared base. */
  sharing?: ReadonlySet<string>;
  /** `token`: the worktree's link token (see core worktree-link), null when it has none yet. */
  worktrees: Array<{ branch: string | null; isMain: boolean; path: string; token?: string | null }>;
}

/** Every linked worktree with the database `assigned` gives it; `sharing`: the ones that chose the base. */
export function worktreeUses(
  worktrees: ReadonlyArray<{ branch: string | null; isMain: boolean; path: string }>,
  assigned: ReadonlyMap<string, { path: string }>,
  sharing: ReadonlySet<string> = new Set()
): WorktreeUse[] {
  const dbByPath = new Map([...assigned].map(([dbName, worktree]) => [worktree.path, dbName] as const));

  return worktrees
    .filter((worktree) => !worktree.isMain)
    .map(({ branch, path }) => {
      const database = dbByPath.get(path) ?? null;

      return { branch, database, path, usesBase: database === null && sharing.has(path) };
    });
}

/**
 * Point every branch database at a parent that leads to `root`. Provenance alone
 * cannot: the source may have been dropped, and `rm` + `new --from` can leave two
 * databases each naming the other as its source. Either way the database hangs under
 * the root, so nothing on the server is ever missing from the tree.
 */
function resolveParents(branches: TreeDb[], root: string): void {
  const byName = new Map(branches.map((db) => [db.name, db]));

  for (const db of branches) {
    db.parent = db.from !== null && db.from !== db.name && byName.has(db.from) ? db.from : root;
  }

  for (const db of branches) {
    const seen = new Set([db.name]);
    let parent = byName.get(String(db.parent));

    while (parent && !seen.has(parent.name)) {
      seen.add(parent.name);
      parent = byName.get(String(parent.parent));
    }

    if (parent?.name === db.name) {
      db.parent = root;
    }
  }
}

export function buildTree({
  catalog,
  checkpoints,
  currentDb,
  herePath,
  holders,
  leftOver,
  localBranches,
  naming,
  sharing,
  worktrees,
}: TreeInput): TreeDb[] {
  const row = (name: string, role: TreeDb["role"], fields: Partial<TreeDb>): TreeDb => ({
    about: null,
    at: null,
    branch: null,
    checkpoint: null,
    current: name === currentDb,
    doubt: null,
    freshness: null,
    snapshotDrift: null,
    from: null,
    migrations: null,
    name,
    orphan: false,
    parent: null,
    path: null,
    pinned: false,
    role,
    sizeBytes: null,
    usesBase: null,
    ...fields,
  });

  // While the primary checkout is on a branch with a database of its own, none has the base.
  const primary = worktrees.find((w) => w.isMain && (w.token ?? null) === null);

  const base = row(naming.baseDbName, "base", {
    branch: primary?.branch ?? null,
    path: primary?.path ?? null,
    sizeBytes: catalog.find((db) => db.name === naming.baseDbName)?.sizeBytes ?? null,
  });

  const backups = catalog
    .filter((db) => isBackupDbName(db.name, naming))
    .map((db) => row(db.name, "backup", { at: parseBackupTimestamp(db.name, naming), parent: base.name, sizeBytes: db.sizeBytes }));

  const snapshots = catalog
    .filter((db) => db.name === naming.snapshotDbName)
    .map((db) =>
      row(db.name, "snapshot", {
        at: db.meta.snapshotAt ?? null,
        freshness: snapshotDataFreshness(db.meta, catalog.find((c) => c.name === naming.baseDbName)?.writes ?? null),
        parent: base.name,
        sizeBytes: db.sizeBytes,
      })
    );

  const root = snapshots[0]?.name ?? base.name;

  const branches = catalog
    .filter((db) => isWorktreeCloneDbName(db.name, naming) && isBranchDb(db))
    .map((db) => {
      const holder = holders.get(db.name);
      const isUsed = holder !== undefined || branchOfPrimary(db.name, db.meta, localBranches) !== undefined;
      const orphan = !isUsed && leftOver?.get(db.name) === null;
      const doubt = isUsed ? null : (leftOver?.get(db.name) ?? null);
      const gone = orphan || doubt?.reason === "switched" ? goneOf(db.meta, localBranches) : undefined;
      const branch = orphan || doubt !== null ? undefined : branchNow(db.meta, localBranches);

      return row(db.name, "branch", {
        about: db.meta.about === undefined ? null : { number: null, source: "description", text: db.meta.about },
        at: db.meta.clonedAt ?? null,
        // Also when it is not checked out, as long as it is there.
        branch: branch !== undefined && localBranches?.has(branch) ? branch : null,
        doubt,
        from: db.meta.clonedFrom ?? null,
        leftBehind: db.meta.leftBehind,
        orphan,
        gone,
        hadBranch: branchNow(db.meta, localBranches),
        pinned: Boolean(db.meta.protectedAt),
        sizeBytes: db.sizeBytes,
        ...(holder && { branch: holder.branch, path: holder.path }),
      });
    })
    .sort((a, b) => Number(a.orphan) - Number(b.orphan) || a.name.localeCompare(b.name));

  resolveParents(branches, root);

  const branchNames = new Set(branches.map((db) => db.name));

  const saved = checkpoints
    .map((c) =>
      row(c.dbName, "checkpoint", {
        at: c.savedAt,
        checkpoint: c.name,
        from: c.of,
        parent: branchNames.has(c.of) ? c.of : root,
        sizeBytes: c.sizeBytes,
      })
    )
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));

  const shown = new Set(branches.map((db) => db.path));

  const without = worktreeUses(worktrees, holders, sharing)
    .filter((use) => !shown.has(use.path))
    .map((use) =>
      row(worktreeRowName(use.path), "worktree", {
        branch: use.branch,
        current: use.path === herePath,
        parent: base.name,
        path: use.path,
        usesBase: use.usesBase,
      })
    );

  return [base, ...without, ...backups, ...snapshots, ...saved, ...branches];
}

/** What there is no more of a branch database that is left over: its branch, or only the worktree that had it. */
function goneOf(meta: DbMeta, branches: LocalBranches | undefined): string {
  const branch = branchNow(meta, branches);

  if (branch === undefined || branches === undefined) {
    return "its worktree is gone";
  }

  if (branches.has(branch)) {
    return `the worktree of ${branch} is gone`;
  }

  return `${branch} ${wasDeleted(meta, branches) ? "is gone" : "was deleted or renamed"}`;
}

/** Whether a database with a branch's name is one: not a shadow, nor a copy of another project whose base's name begins the same. */
const isBranchDb = ({ meta }: DbWithMeta): boolean => ["branch", undefined].includes(kindOf(meta));

/** A snapshot kept because a branch began with its data (see core's listStartCopies). No row of its own: there is nothing to do with it. */
export interface StartCopyRow {
  name: string;
  sizeBytes: number | null;
  usedBy: string[];
}

/** What this checkout uses, for a listing: null when it can't be told. */
async function listedCheckout(worktreePath: string, catalog: CheckoutCatalog): Promise<Checkout | null> {
  try {
    // Read again: in the interactive view the checkout can be on another branch by now.
    return judgeCheckout(await readWorktreeIdentity(worktreePath), catalog);
  } catch {
    return null;
  }
}

/**
 * What the base lacks of the main branch's migrations, or has beyond them. Null while the primary checkout is on another branch:
 * its files are not main's then, and Drizzle and Prisma 8 need those to tell which migration a database has run.
 */
async function assessBase(
  context: CliContext,
  { branch }: TreeDb,
  { mainOnDisk = [], originMigrations }: MigrationReference
): Promise<MigrationAssessment | null> {
  if (branch === null || branch !== (await mainBranch(context))) {
    return null;
  }

  const { ctx, mainWorktreeRoot, naming } = context;
  const applied = await ctx.migrations.listAppliedMigrations(ctx.connector, naming.baseDbName, [mainWorktreeRoot]);

  // For the base, those of a package are never one too many, and neither is one that main deleted.
  const beside = applied && ctx.migrations.withoutFile?.(applied, mainOnDisk);

  return assessMigrationStatus({
    applied,
    mainOnDisk: [...mainOnDisk, ...new Set(beside?.packages), ...new Set(beside?.deleted)],
    // One that only origin has is for after a pull, unless a branch ran it here already.
    originMigrations: originMigrations?.filter((name) => applied?.includes(name)),
    worktreeOnDisk: mainOnDisk,
  });
}

/** Fill in the migration state of each worktree database, judged exactly as a promote judges it, and of the base. */
export async function assessMigrations(context: CliContext, dbs: TreeDb[]): Promise<void> {
  const { ctx, mainWorktreeRoot } = context;

  if (!ctx.migrations.guardsPromote) {
    return;
  }

  const [mainOnDisk, { mainBranch: main, migrations: originMigrations }] = await Promise.all([
    ctx.migrations.listOnDiskMigrations(mainWorktreeRoot),
    resolveOriginMigrations(ctx.migrations, mainWorktreeRoot),
  ]);

  const reference: MigrationReference = { mainBranch: main, mainOnDisk, mainWorktreePath: mainWorktreeRoot, originMigrations };

  await Promise.all(
    dbs.map(async (db) => {
      if (db.role !== "base" && (db.role !== "branch" || db.path === null)) {
        return;
      }

      const assessment = await (db.role === "base"
        ? assessBase(context, db, reference)
        : readMigrationStatus(ctx, db.name, worktreeOf(db), reference));

      // Unreadable history: say nothing rather than guess.
      if (assessment !== null && assessment.state !== "unknown") {
        db.migrations = { ...assessment, guarded: true };
      }
    })
  );
}

/** Say what the rows are about. After {@link assessMigrations}: a migration can be what says it. */
export const nameBranches = (
  { ctx, naming }: CliContext,
  rows: TreeDb[],
  known: { dbs: readonly DbWithMeta[]; work: RepoWork }
): Map<string, BranchWork> => nameRows(rows, { ...known, naming, randomNames: ctx.migrations.randomNames === true });

/** Compare the snapshot's applied migrations with base's, as the desktop app does. */
async function assessSnapshot(context: CliContext, dbs: TreeDb[]): Promise<void> {
  const { connector, migrations } = context.ctx;
  const snapshot = dbs.find((db) => db.role === "snapshot");

  if (!(snapshot && migrations.guardsPromote)) {
    return;
  }

  const journal = [context.mainWorktreeRoot];

  const [base, applied] = await Promise.all([
    migrations.listAppliedMigrations(connector, context.naming.baseDbName, journal),
    migrations.listAppliedMigrations(connector, snapshot.name, journal),
  ]);

  if (base !== null && applied !== null) {
    snapshot.snapshotDrift = snapshotDrift(base, applied);
  }
}

export interface LoadedTree {
  /** The branch of this checkout, when that is the primary one, works on the base, and can have a database: not the main branch. */
  branchWithoutDb: string | null;
  /** The database the invoking worktree works on (the base while the primary checkout works on that); null when none can be told. */
  currentDb: string | null;
  /** Every row of the tree: the databases, and a row for each worktree that has none of its own. */
  databases: TreeDb[];
  project: string;
  /** e.g. `localhost:5432  ·  PostgreSQL 18`. */
  server: string;
  /** The databases without a row: old snapshots that branches began with. */
  startCopies: StartCopyRow[];
  /** What git knows of the branch of each row, by the name of the row, for a search. */
  works: ReadonlyMap<string, BranchWork>;
  /** Every linked worktree, with the database it works on. */
  worktrees: WorktreeUse[];
}

/** The project's databases, each in its place: `ls` without what takes a look at each of them. `checkout`: null when it can't be told. */
export async function placeTree(
  context: CliContext
): Promise<
  Pick<LoadedTree, "branchWithoutDb" | "currentDb" | "databases" | "worktrees"> & { checkout: Checkout | null; dbs: DbWithMeta[] }
> {
  const { connector } = context.ctx;
  const { mainWorktreeRoot, naming, worktreePath } = context;

  const catalog = listDatabases(connector, naming, { sizes: false }).then((dbs) =>
    dbs.map(({ comment, name, writes }) => ({ meta: parseDbMeta(comment), name, sizeBytes: null, writes }))
  );

  const [listing, checkpoints] = await Promise.all([listHolders(mainWorktreeRoot, naming, catalog), listCheckpoints(connector, naming)]);
  const { dbs, holders, worktrees } = listing;
  const sharing = new Set(worktrees.filter(({ choseBase }) => choseBase).map(({ path }) => path));

  const [checkout, main, leftOver] = await Promise.all([
    listedCheckout(worktreePath, listing),
    mainBranch(context),
    leftOverDbs(mainWorktreeRoot, naming, dbs, (path) => tilde(path, homedir())),
  ]);

  const currentDb = checkout && (checkout.dbName ?? naming.baseDbName);
  const branch = checkout?.state === "primary" ? checkout.identity.branch : null;

  const databases = buildTree({
    catalog: dbs,
    checkpoints: checkpoints.map((c) => ({ ...c, sizeBytes: null })),
    currentDb,
    herePath: worktreePath,
    holders,
    leftOver,
    localBranches: listing.links.localBranches,
    naming,
    sharing,
    worktrees,
  });

  return {
    branchWithoutDb: branch === main ? null : branch,
    checkout,
    currentDb,
    databases,
    dbs,
    worktrees: worktreeUses(worktrees, holders, sharing),
  };
}

/** Everything `ls` shows: the project's databases, placed and assessed. Shared with the interactive view. */
export const loadTree = askingGitOnce(async (context: CliContext): Promise<LoadedTree> => {
  const { connector } = context.ctx;

  const [{ checkout: _, dbs, ...placed }, work, starts, major, measured] = await Promise.all([
    placeTree(context),
    readBranchWork(context.mainWorktreeRoot),
    listStartCopies(connector, context.naming),
    serverMajorVersion(connector),
    // Last, as there is one connection: Postgres adds a size up from all of a database's files, and git is asked meanwhile.
    listDatabases(connector, context.naming),
  ]);

  const { databases } = placed;
  const sizes = new Map(measured.map(({ name, sizeBytes }) => [name, sizeBytes]));

  for (const db of databases) {
    db.sizeBytes = sizes.get(db.name) ?? null;
  }

  const measure = async (db: TreeDb): Promise<void> => {
    db.sizeBytes = await databaseSizeBytes(connector, db.name);
  };

  const shared = new Set(dbs.filter(({ meta }) => meta.worktreeRepo === SEVERAL_REPOS).map(({ name }) => name));

  const findUse = async (db: TreeDb): Promise<void> => {
    db.otherUse = otherUseText(db.name, await findOtherUse(context.mainWorktreeRoot, context.naming, dbs, db.name), homedir());
  };

  await Promise.all([
    ...databases.filter((db) => db.role === "checkpoint").map(measure),
    ...databases.filter((db) => db.role === "branch" && shared.has(db.name)).map(findUse),
    assessMigrations(context, databases),
    assessSnapshot(context, databases),
  ]);

  const works = nameBranches(context, databases, { dbs, work });
  const address = serverAddressOf(pgConnectionParams(context.connectionStringForDb("postgres")));

  return {
    ...placed,
    project: basename(context.mainWorktreeRoot),
    startCopies: await Promise.all(
      starts.map(async ({ dbName, usedBy }) => ({ name: dbName, sizeBytes: await databaseSizeBytes(connector, dbName), usedBy }))
    ),
    works,
    server: `${address}${major === null ? "" : `  ·  PostgreSQL ${major}`}`,
  };
});

export const checkpointsOf = (dbs: TreeDb[], name: string): TreeDb[] => dbs.filter((db) => db.role === "checkpoint" && db.from === name);
