/**
 * Which branch databases may be dropped together, without anybody looking at each: the ones that can be
 * shown to be left over. Stricter than {@link findOrphanDbNames}, which says that no live worktree claims a
 * database: a listing may be wrong about that for a moment, a drop may not. Whatever is in doubt is skipped,
 * with the reason.
 *
 * Pure: the git side is `@branchkit/node/worktree-records`.
 */
import type { LocalBranches } from "./branch-id";
import { kindOf } from "./db-meta";
import { assignWorktreeDbs, type DbWithMeta, type ListedWorktree, type SeenDb, SEVERAL_REPOS } from "./worktree-link";
import { defaultNamingForBase, findOrphanDbNames, isBackupDbName, type NamingConfig, stagingDbNames } from "./worktree-naming";

/** A worktree git has a record of, whether or not its folder is there. */
export interface WorktreeRecord extends ListedWorktree {
  /** `gone`: git would prune the record. `absent`: the folder is not there, but git keeps the record (a locked worktree). */
  folder: "absent" | "gone" | "there";
}

export type SkipReason =
  /** Its worktree is locked, and its folder is not there now: on a disk that is not mounted, for one. */
  | "absent"
  /** It was made or used in another clone of the repo, or a copy of this one, whose worktrees git doesn't list here. */
  | "clone"
  /** Something has it open. */
  | "in-use"
  /** The clone it was made in is not recorded: a version before that made it. */
  | "older"
  | "pinned"
  /** The primary checkout is on its branch: whoever moved the work there may still want its data. */
  | "primary"
  /** It belongs to a project whose names start like this one's. */
  | "project"
  /** Its branch was deleted, but its worktree is there, on another one: an app in it can still work on the database. */
  | "switched"
  /** Its worktree's folder is gone, but git still has the record: deleted by hand, or moved. */
  | "unpruned"
  /** Nothing records which worktree it was made for, so nothing shows that one is gone. */
  | "unlinked"
  /** There is still something where its worktree was, and git can't read it. */
  | "unreadable";

export interface SkippedDb {
  db: DbWithMeta;
  /** The worktree's path, or (`project`) the other base; null when the reason says it all, or nothing more is known. */
  detail: string | null;
  reason: SkipReason;
}

/** Why nobody can say that a database is left over, though no worktree here uses it; `unknown`: git can't list the worktrees. */
export interface Doubt {
  message: string;
  reason: SkipReason | "unknown";
}

/** Why a database is left alone, and what to do about it where there is something. `where`: its `detail`, as a person reads it. */
export function skipMessage(reason: Exclude<SkipReason, "in-use">, where: string | null): string {
  return {
    absent: `its worktree ${where} is locked, and its folder is not there now`,
    clone: where === null ? "another clone of the repo may use it too" : `made for a worktree of another clone: ${where}`,
    older: "nothing records which clone it was made in, as with an older Branchkit",
    pinned: "protected",
    primary: `the main checkout is on its branch: ${where}`,
    project: `belongs to another project, whose base is ${where}`,
    switched: `its branch was deleted, but its worktree is still there, on another branch: ${where}`,
    unlinked: "nothing records which worktree it was made for",
    unpruned: `the folder of its worktree is gone, but git still lists it: ${where}. If you deleted it, run \`git worktree prune\` first`,
    unreadable: `git can't read what is in the folder of its worktree: ${where}`,
  }[reason];
}

export interface OrphanInput {
  /** Databases a client is connected to, or to something that is dropped along with them. */
  connected: ReadonlySet<string>;
  /** Every database with the project's dev prefix. */
  dbs: readonly SeenDb[];
  /** What is still in the folder a database's worktree had, by database; nothing for one whose folder is empty or reused. */
  folders: ReadonlyMap<string, "clone" | "unreadable">;
  /** The clone's branches: a worktree on a renamed one claims the database it had before. */
  localBranches: LocalBranches;
  naming: NamingConfig;
  /** The clone, as a database's `worktreeRepo` has it; null when it has no id yet. */
  repo: string | null;
  /** Every worktree the clone has a record of. */
  worktrees: readonly WorktreeRecord[];
}

/** The databases none of `worktrees` claims, by its link, by its branch's id or by the name it would get. */
function unclaimed(
  dbs: readonly SeenDb[],
  worktrees: readonly WorktreeRecord[],
  { localBranches, naming }: Pick<OrphanInput, "localBranches" | "naming">
): Set<string> {
  const assigned = assignWorktreeDbs(worktrees, dbs, naming);

  // What a deleted branch left is no other branch's, also not of the one its worktree is on now, or of one that makes the same name.
  const isLeftOver = ({ branchDeleted, meta }: SeenDb): boolean =>
    branchDeleted && !worktrees.some(({ branch, token }) => branch === null && token !== null && token === meta.worktreeToken);

  const orphans = findOrphanDbNames(
    dbs.map((db) => db.name),
    worktrees.flatMap((worktree) => (worktree.branch === null ? [] : [worktree.branch])),
    naming,
    {
      liveTokens: new Set(worktrees.flatMap((worktree) => (worktree.token === null ? [] : [worktree.token]))),
      localBranches,
      metas: dbs.map((db) => [db.name, db.meta] as const),
    }
  );

  // Of these only a branch with the very same name can go on with it.
  const branches = new Set<string | null | undefined>([...localBranches.keys(), ...worktrees.map(({ branch }) => branch)]);
  const isForeign = ({ madeElsewhere, meta }: SeenDb): boolean => madeElsewhere && !branches.has(meta.worktreeBranch);

  // Neither is one that another clone uses, whatever name a branch here makes.
  const others = dbs.filter((db) => db.usedElsewhere || isLeftOver(db) || isForeign(db)).map(({ name }) => name);

  return new Set([...orphans, ...others].filter((name) => !assigned.has(name)));
}

/** The dev prefix of the project whose base is `baseDbName`; null for a name that can't be a base. */
function devPrefixOf(baseDbName: string): string | null {
  try {
    return defaultNamingForBase(baseDbName).devDbPrefix;
  } catch {
    return null;
  }
}

/**
 * The base of another project that `db` belongs to: with `shop` and `shop_dev_tools` on one server, the branch
 * databases of the second (`shop_dev_tools_dev_…`) start with the first one's prefix too. Null when it is this project's.
 */
export function otherProjectOf(db: DbWithMeta, dbs: readonly DbWithMeta[], naming: NamingConfig): string | null {
  if (db.meta.clonedFrom === naming.snapshotDbName) {
    return null;
  }

  for (const { meta, name } of dbs) {
    // A base was not cloned from anything; a snapshot names its base, also when that is gone.
    const ownName = meta.clonedFrom === undefined ? name : null;
    const base = meta.snapshotAt === undefined ? ownName : (meta.clonedFrom ?? null);
    const prefix = base === null ? null : devPrefixOf(base);

    if (prefix !== null && prefix.length > naming.devDbPrefix.length && db.name.startsWith(prefix)) {
      return base;
    }
  }

  return null;
}

/**
 * Another base on the server of which the databases have the very same names: `shop`, `shop_dev` and `shop_development` all make
 * `shop_dev_…` and `shop_snapshot`. A snapshot tells of one that is gone. What is made next to a base with a long name can look
 * like one, as the prefix is cut.
 */
export function sameNamedBase(dbs: readonly DbWithMeta[], naming: NamingConfig): string | null {
  const { baseDbName, devDbPrefix, snapshotDbName } = naming;
  const own = new Set([baseDbName, snapshotDbName, ...Object.values(stagingDbNames(naming))]);
  const bases = dbs.map(({ meta, name }) => (kindOf(meta) === "snapshot" ? (meta.clonedFrom ?? name) : name));

  return bases.find((base) => !(own.has(base) || isBackupDbName(base, naming)) && devPrefixOf(base) === devDbPrefix) ?? null;
}

/** Split the databases that no worktree of the repo uses into the ones to drop and the ones to leave alone. */
export function judgeOrphans(input: OrphanInput): { orphans: DbWithMeta[]; skipped: SkippedDb[] } {
  const { connected, folders, naming, repo, worktrees } = input;
  // A shadow database goes with its parent.
  const dbs = input.dbs.filter((db) => db.meta.shadowOf === undefined);

  const unused = unclaimed(
    dbs,
    // Without a token the primary checkout works on the base, whatever its branch.
    worktrees.filter((worktree) => worktree.folder === "there" && !(worktree.isMain && worktree.token === null)),
    input
  );

  // Git still has a record of a worktree with this link, or on this branch.
  const holderOf = (db: SeenDb): WorktreeRecord | undefined =>
    worktrees.find(({ folder, token }) => token !== null && token === db.meta.worktreeToken && !(db.branchDeleted && folder === "there")) ??
    worktrees.find((worktree) => (worktree.isMain || worktree.folder !== "there") && !unclaimed([db], [worktree], input).has(db.name));

  const judge = (db: SeenDb): Omit<SkippedDb, "db"> | null => {
    const { protectedAt, worktreePath, worktreeRepo, worktreeToken } = db.meta;
    const project = otherProjectOf(db, dbs, naming);

    if (project !== null) {
      return { detail: project, reason: "project" };
    }

    if (worktreePath === undefined || worktreeToken === undefined) {
      return { detail: null, reason: "unlinked" };
    }

    if (worktreeRepo === undefined) {
      return { detail: null, reason: "older" };
    }

    if (worktreeRepo !== repo) {
      return { detail: worktreeRepo === SEVERAL_REPOS ? null : worktreePath, reason: "clone" };
    }

    const holder = holderOf(db);

    if (holder !== undefined) {
      const linked = holder.folder === "absent" ? "absent" : "unpruned";

      return { detail: holder.path, reason: holder.isMain ? "primary" : linked };
    }

    const folder = folders.get(db.name);

    if (folder !== undefined) {
      return { detail: worktreePath, reason: folder };
    }

    if (protectedAt !== undefined) {
      return { detail: null, reason: "pinned" };
    }

    if (connected.has(db.name)) {
      return { detail: null, reason: "in-use" };
    }

    const there = worktrees.find(({ token }) => token === worktreeToken);

    return there === undefined ? null : { detail: there.path, reason: "switched" };
  };

  const orphans: DbWithMeta[] = [];
  const skipped: SkippedDb[] = [];

  for (const db of dbs) {
    if (unused.has(db.name)) {
      const verdict = judge(db);

      if (verdict === null) {
        orphans.push(db);
      } else {
        skipped.push({ db, ...verdict });
      }
    }
  }

  return { orphans, skipped };
}
