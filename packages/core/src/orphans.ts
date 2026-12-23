/**
 * Which branch databases may be dropped together, without anybody looking at each: the ones that can be
 * shown to be left over. Stricter than {@link findOrphanDbNames}, which says that no live worktree claims a
 * database: a listing may be wrong about that for a moment, a drop may not. Whatever is in doubt is skipped,
 * with the reason.
 *
 * Pure: the git side is `@branchkit/node/worktree-records`.
 */
import { assignWorktreeDbs, type DbWithMeta, type ListedWorktree } from "./worktree-link";
import { defaultNamingForBase, findOrphanDbNames, type NamingConfig } from "./worktree-naming";

/** A worktree git has a record of, whether or not its folder is there. */
export interface WorktreeRecord extends ListedWorktree {
  /** `gone`: git would prune the record. `absent`: the folder is not there, but git keeps the record (a locked worktree). */
  folder: "absent" | "gone" | "there";
}

export type SkipReason =
  /** Its worktree is locked, and its folder is not there now: on a disk that is not mounted, for one. */
  | "absent"
  /** It was made in another clone of the repo, whose worktrees git doesn't list here; or in a copy of this one. */
  | "clone"
  /** Something has it open. */
  | "in-use"
  /** Made by a version that did not record the clone yet. */
  | "older"
  | "pinned"
  /** It belongs to a project whose names start like this one's. */
  | "project"
  /** Its worktree's folder is gone, but git still has the record: deleted by hand, or moved. */
  | "unpruned"
  /** Nothing records which worktree it was made for, so nothing shows that one is gone. */
  | "unlinked"
  /** There is still something where its worktree was, and git can't read it. */
  | "unreadable";

export interface SkippedDb<D extends DbWithMeta> {
  db: D;
  /** The worktree's path, or (`project`) the other base; null when the reason says it all. */
  detail: string | null;
  reason: SkipReason;
}

export interface OrphanInput<D extends DbWithMeta> {
  /** Databases a client is connected to, or to something that is dropped along with them. */
  connected: ReadonlySet<string>;
  /** Every database with the project's dev prefix. */
  dbs: readonly D[];
  /** What is still in the folder a database's worktree had, by database; nothing for one whose folder is empty or reused. */
  folders: ReadonlyMap<string, "clone" | "unreadable">;
  naming: NamingConfig;
  /** The clone's id; null when it has none yet. */
  repo: string | null;
  /** Every worktree the clone has a record of. */
  worktrees: readonly WorktreeRecord[];
}

/** The databases none of `worktrees` claims, by its link or by the name it would get. */
function unclaimed(dbs: readonly DbWithMeta[], worktrees: readonly WorktreeRecord[], naming: NamingConfig): Set<string> {
  const assigned = assignWorktreeDbs(worktrees, dbs, naming);
  const orphans = findOrphanDbNames(
    dbs.map((db) => db.name),
    worktrees.flatMap((worktree) => (worktree.branch === null ? [] : [worktree.branch])),
    naming,
    {
      liveTokens: new Set(worktrees.flatMap((worktree) => (worktree.token === null ? [] : [worktree.token]))),
      metas: dbs.map((db) => [db.name, db.meta] as const),
    }
  );
  return new Set(orphans.filter((name) => !assigned.has(name)));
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
function otherProjectOf(db: DbWithMeta, dbs: readonly DbWithMeta[], naming: NamingConfig): string | null {
  if (db.meta.clonedFrom === naming.snapshotDbName) {
    return null;
  }
  for (const { meta, name } of dbs) {
    // A base was not cloned from anything; a snapshot names its base, also when that is gone.
    const base = meta.snapshotAt === undefined ? (meta.clonedFrom === undefined ? name : null) : (meta.clonedFrom ?? null);
    const prefix = base === null ? null : devPrefixOf(base);
    if (prefix !== null && prefix.length > naming.devDbPrefix.length && db.name.startsWith(prefix)) {
      return base;
    }
  }
  return null;
}

/** Split the databases that no worktree of the repo uses into the ones to drop and the ones to leave alone. */
export function judgeOrphans<D extends DbWithMeta>(input: OrphanInput<D>): { orphans: D[]; skipped: Array<SkippedDb<D>> } {
  const { connected, folders, naming, repo, worktrees } = input;
  // A shadow database goes with its parent.
  const dbs = input.dbs.filter((db) => db.meta.shadowOf === undefined);
  const unused = unclaimed(
    dbs,
    worktrees.filter((worktree) => worktree.folder === "there"),
    naming
  );
  const unrecorded = unclaimed(dbs, worktrees, naming);
  // Git still has a record of a worktree with this link, or on this branch.
  const holderOf = (db: D): WorktreeRecord | undefined =>
    worktrees.find((worktree) => worktree.token !== null && worktree.token === db.meta.worktreeToken) ??
    worktrees.find((worktree) => worktree.folder !== "there" && !unclaimed([db], [worktree], naming).has(db.name));

  const judge = (db: D): Omit<SkippedDb<D>, "db"> | null => {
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
      return { detail: worktreePath, reason: "clone" };
    }
    if (!unrecorded.has(db.name)) {
      const holder = holderOf(db);
      return { detail: holder?.path ?? worktreePath, reason: holder?.folder === "absent" ? "absent" : "unpruned" };
    }
    const folder = folders.get(db.name);
    if (folder !== undefined) {
      return { detail: worktreePath, reason: folder };
    }
    if (protectedAt !== undefined) {
      return { detail: null, reason: "pinned" };
    }
    return connected.has(db.name) ? { detail: null, reason: "in-use" } : null;
  };

  const orphans: D[] = [];
  const skipped: Array<SkippedDb<D>> = [];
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
