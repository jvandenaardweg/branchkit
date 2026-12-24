/**
 * Single source of truth for per-worktree database naming.
 *
 * Both the standalone CLI and the desktop app derive database names from
 * these constants and helpers. Keep all naming logic here so the app can never
 * predict a different name than the operations actually create.
 *
 * This module depends only on the equally dependency-free `./errors` and `./branch-id`, so it is safe
 * to import from the tsx CLI and from the app's renderer alike.
 *
 * Every naming helper takes the project's {@link NamingConfig} explicitly — there is
 * no silent fallback to {@link DEFAULT_NAMING}, so a caller can never derive another
 * project's (or the generic `app_development`) names by omission.
 */

import { branchById, branchOfPrimary, type LocalBranches } from "./branch-id";
import type { DbMeta } from "./db-meta";
import { RefusalError } from "./errors";

/** Per-project database naming contract. */
export interface NamingConfig {
  /** Infix between base name and timestamp for backup DBs (`<base><infix><ts>`). */
  backupInfix: string;
  /** Authoritative live dev DB (source of truth for data). */
  baseDbName: string;
  /** Prefix for per-worktree clone DBs (`<prefix><branch-slug>`). */
  devDbPrefix: string;
  /** Idle point-in-time copy of base; the clone template. */
  snapshotDbName: string;
}

// `process` is guarded so this module stays loadable in the app's sandboxed renderer.
export const BASE_DB = (typeof process === "undefined" ? undefined : process.env.BASE_DB) ?? "app_development";
export const SNAPSHOT_DB = "app_snapshot";
export const DEV_DB_PREFIX = "app_dev_";
export const BACKUP_INFIX = "_bak_";
export const MAX_IDENTIFIER_LENGTH = 63;
/** Fixed width of the `YYYYMMDDHHMMSS` stamp appended to a backup db name. */
export const BACKUP_TIMESTAMP_LENGTH = 14;
/** Max devDbPrefix length enforced by assertNamingSafe (worktree-ops). */
export const MAX_DEV_DB_PREFIX_LENGTH = 40;

/** The generic defaults used when no config is supplied. */
export const DEFAULT_NAMING: NamingConfig = {
  baseDbName: BASE_DB,
  snapshotDbName: SNAPSHOT_DB,
  devDbPrefix: DEV_DB_PREFIX,
  backupInfix: BACKUP_INFIX,
};

const IDENTIFIER_PATTERN = /^[A-Za-z0-9_]+$/;

/**
 * Reject any value that would be unsafe interpolated into SQL as a database
 * identifier (names are string-interpolated into psql/pg statements). Branch-derived
 * names are already sanitized by {@link slugifyBranch}; this guards config-provided
 * names (baseDbName, snapshotDbName, backup names) too.
 */
export function assertSafeIdentifier(label: string, value: string): void {
  if (!IDENTIFIER_PATTERN.test(value) || value.length > MAX_IDENTIFIER_LENGTH) {
    throw new RefusalError(
      `invalid ${label}: "${value}" — only letters, digits, and underscores (max ${MAX_IDENTIFIER_LENGTH}) are allowed`
    );
  }
}

/**
 * Validate every naming identifier up front. Each of these is interpolated into
 * SQL at some point (CREATE/DROP/COMMENT/TEMPLATE), so an unsafe value must never
 * reach a statement. Branch-derived names are already guarded by {@link slugifyBranch};
 * this guards the per-project config.
 *
 * Lives here (not in worktree-ops) so it depends only on this dependency-free module
 * and stays importable from the sandboxed renderer — worktree-ops re-exports it for
 * its existing callers, and the shared project schema imports it directly.
 */
export function assertNamingSafe(naming: NamingConfig): void {
  assertSafeIdentifier("baseDbName", naming.baseDbName);
  assertSafeIdentifier("snapshotDbName", naming.snapshotDbName);
  if (!IDENTIFIER_PATTERN.test(naming.devDbPrefix) || naming.devDbPrefix.length > MAX_DEV_DB_PREFIX_LENGTH) {
    throw new RefusalError(
      `invalid devDbPrefix: "${naming.devDbPrefix}" — only letters, digits, and underscores (max ${MAX_DEV_DB_PREFIX_LENGTH}) are allowed`
    );
  }
  if (!IDENTIFIER_PATTERN.test(naming.backupInfix)) {
    throw new RefusalError(`invalid backupInfix: "${naming.backupInfix}" — only letters, digits, and underscores are allowed`);
  }
  // The dev-prefix namespace must not contain base/snapshot: if it did, some branch
  // slug would derive their exact name and a create/drop would clobber the source of
  // truth. Reject the overlap at config time so it can never reach a destructive op.
  if (naming.baseDbName.startsWith(naming.devDbPrefix) || naming.snapshotDbName.startsWith(naming.devDbPrefix)) {
    throw new RefusalError(
      `invalid devDbPrefix: "${naming.devDbPrefix}" is a prefix of the base or snapshot database name — a worktree clone could then collide with and overwrite them`
    );
  }
}

/**
 * Database name embedded in a postgres:// connection string, or null when the
 * URL is unparseable, non-postgres, or has no database in its path. The base DB
 * name is always this value — it is derived, never configured independently.
 */
export function dbNameFromConnectionString(connectionString: string): string | null {
  try {
    const url = new URL(connectionString);
    if (!url.protocol.startsWith("postgres")) {
      return null;
    }
    const dbName = decodeURIComponent(url.pathname.replace(/^\//, ""));
    return dbName || null;
  } catch {
    return null;
  }
}

/**
 * Default naming for a project whose base DB is `baseDbName`: strip a trailing
 * `_development` (else `_dev`) to get the stem, then append `_snapshot` /
 * `_dev_`. Safe by construction — the result always passes worktree-ops'
 * assertNamingSafe. Throws if `baseDbName` is not a safe identifier.
 */
export function defaultNamingForBase(baseDbName: string): NamingConfig {
  assertSafeIdentifier("baseDbName", baseDbName);
  const stripped = baseDbName.endsWith("_development")
    ? baseDbName.slice(0, -"_development".length)
    : baseDbName.endsWith("_dev")
      ? baseDbName.slice(0, -"_dev".length)
      : baseDbName;
  const stem = stripped || baseDbName;
  const snapshotDbName = `${stem.slice(0, MAX_IDENTIFIER_LENGTH - "_snapshot".length)}_snapshot`;
  // Truncating the stem can land exactly before an interior `_dev_`, making the
  // candidate a prefix of base/snapshot — which assertNamingSafe rejects because a
  // branch slug could then derive their exact name. Shrink until clear (≤1 step),
  // with a fallback so the function is total.
  let prefixStem = stem.slice(0, MAX_DEV_DB_PREFIX_LENGTH - "_dev_".length);
  let devDbPrefix = `${prefixStem}_dev_`;
  while (prefixStem.length > 0 && (baseDbName.startsWith(devDbPrefix) || snapshotDbName.startsWith(devDbPrefix))) {
    prefixStem = prefixStem.slice(0, -1);
    devDbPrefix = `${prefixStem}_dev_`;
  }
  if (baseDbName.startsWith(devDbPrefix) || snapshotDbName.startsWith(devDbPrefix)) {
    devDbPrefix = "wt_dev_";
  }
  return { backupInfix: BACKUP_INFIX, baseDbName, devDbPrefix, snapshotDbName };
}

export function slugifyBranch(branch: string, devDbPrefix: string = DEV_DB_PREFIX): string {
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.slice(0, MAX_IDENTIFIER_LENGTH - devDbPrefix.length);
}

export function devDbNameForBranch(branch: string, cfg: NamingConfig): string {
  return `${cfg.devDbPrefix}${slugifyBranch(branch, cfg.devDbPrefix)}`;
}

export const SHADOW_DB_SUFFIX = "_shadow";

/**
 * Name of a worktree DB's Prisma shadow database. Derived from the PARENT name
 * (not the branch) so existing worktree names never change: the parent keeps the
 * full 63-char budget and only the shadow truncates further to fit the suffix.
 * Parents longer than 56 chars therefore share a shadow-name collision risk —
 * accepted, mirroring the existing slug-collision story.
 */
export function shadowDbNameFor(dbName: string): string {
  return `${dbName.slice(0, MAX_IDENTIFIER_LENGTH - SHADOW_DB_SUFFIX.length)}${SHADOW_DB_SUFFIX}`;
}

/**
 * Where copies are finished before they are renamed into place, so that a database is only
 * replaced once its copy is complete: `snapshot` for a refresh, that and `base` for a promote or
 * restore. `backup` is for a backup, so that half a copy is never taken for one.
 * Callers refuse a name that collides with the project's other database names.
 */
export function stagingDbNames(naming: NamingConfig): { snapshot: string; base: string; backup: string } {
  const named = (suffix: string): string => `${naming.snapshotDbName.slice(0, MAX_IDENTIFIER_LENGTH - suffix.length)}${suffix}`;
  return { snapshot: named("_next"), base: named("_next_base"), backup: named("_next_bak") };
}

/**
 * Prefix of every checkpoint database. Deliberately OUTSIDE the dev prefix: a
 * dev-prefixed name is listed as a worktree clone, reported as an orphan and swept,
 * so a checkpoint must match none of the catalog patterns (dev prefix, snapshot,
 * backup prefix). Provenance (`checkpointOf`) — not the name — says whose it is.
 */
export const CHECKPOINT_DB_PREFIX = "ckpt_";
export const MAX_CHECKPOINT_NAME_LENGTH = 24;

/** Normalize a user-typed checkpoint label to an identifier-safe slug ("" when nothing usable is left). */
export function slugifyCheckpointName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Database name of checkpoint `slug` (from {@link slugifyCheckpointName}) of the
 * worktree DB `dbName`. The parent part truncates to keep the whole name within
 * MAX_IDENTIFIER_LENGTH, so two long parents can derive the same name — the ops
 * detect that through provenance instead of overwriting (as with slug collisions).
 */
export function checkpointDbName(dbName: string, slug: string): string {
  const parentBudget = MAX_IDENTIFIER_LENGTH - CHECKPOINT_DB_PREFIX.length - 1 - slug.length;
  return `${CHECKPOINT_DB_PREFIX}${dbName.slice(0, parentBudget)}_${slug}`;
}

/**
 * Database name of the starting copy `startId` of `baseDbName`: a snapshot kept because a branch
 * began with its data. Outside the catalog patterns, like {@link CHECKPOINT_DB_PREFIX}.
 */
export function startDbName(baseDbName: string, startId: string): string {
  const prefix = "start_";
  return `${prefix}${baseDbName.slice(0, MAX_IDENTIFIER_LENGTH - prefix.length - 1 - startId.length)}_${startId}`;
}

/**
 * Prefix shared by every backup database name (`<base><infix>`), with the base
 * component truncated so that `<prefix><14-digit stamp>` always fits within
 * MAX_IDENTIFIER_LENGTH — otherwise a project with a long base DB name would emit
 * a >63-char backup name that assertSafeIdentifier then rejects, breaking
 * backup/promote/restore. For the default 23-char base this is a no-op (the base
 * fits with room to spare), so existing names are unaffected. Producers
 * ({@link backupDbName}) and consumers ({@link parseBackupTimestamp}, LIKE-pattern
 * discovery) all derive the prefix here so the name still round-trips and lists.
 */
export function backupDbPrefix(cfg: NamingConfig): string {
  const maxBase = Math.max(0, MAX_IDENTIFIER_LENGTH - cfg.backupInfix.length - BACKUP_TIMESTAMP_LENGTH);
  return `${cfg.baseDbName.slice(0, maxBase)}${cfg.backupInfix}`;
}

/** Name of a timestamped backup database created before a promote. */
export function backupDbName(timestamp: string, cfg: NamingConfig): string {
  return `${backupDbPrefix(cfg)}${timestamp}`;
}

/** Parse the trailing 14-digit stamp from a backup db name (<base>_bak_YYYYMMDDHHMMSS) to ISO. */
export function parseBackupTimestamp(name: string, cfg: NamingConfig): string | null {
  const prefix = backupDbPrefix(cfg);
  if (!name.startsWith(prefix)) {
    return null;
  }
  const stamp = name.slice(prefix.length);
  // Exactly the 14-digit stamp: this is the sole gate for backup drop/restore, so a
  // longer name that merely starts with a stamp must not pass as a backup.
  if (!/^\d{14}$/.test(stamp)) {
    return null;
  }
  const [y, mo, d, h, mi, s] = [
    stamp.slice(0, 4),
    stamp.slice(4, 6),
    stamp.slice(6, 8),
    stamp.slice(8, 10),
    stamp.slice(10, 12),
    stamp.slice(12, 14),
  ];
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Whether `name` matches the timestamped backup naming convention. */
export function isBackupDbName(name: string, cfg: NamingConfig): boolean {
  return parseBackupTimestamp(name, cfg) !== null;
}

/**
 * Whether `name` is a worktree-clone database (incl. shadows): dev-prefixed and not
 * base, snapshot or a promote backup — the prefix alone is not enough, since base/
 * snapshot/backups can share it.
 */
export function isWorktreeCloneDbName(name: string, cfg: NamingConfig): boolean {
  return name.startsWith(cfg.devDbPrefix) && name !== cfg.baseDbName && name !== cfg.snapshotDbName && !isBackupDbName(name, cfg);
}

/**
 * Dev-prefixed databases not claimed by any live worktree (and not
 * base/snapshot/backup) — the databases whose worktree is gone. A database is
 * claimed when it is linked to a live worktree, is what an existing branch has in the primary checkout, or belongs to
 * a live branch by its id (`links`), or when ANY live
 * branch derives its name (so slug collisions keep it alive as long as one of the colliding branches exists). Branches whose slug
 * is empty derive the bare prefix and claim nothing. Each live branch also
 * claims its shadow database name, so an opt-in shadow DB is never reported as
 * an orphan while its worktree lives — but IS orphaned (and swept) with it.
 */
export function findOrphanDbNames(dbNames: string[], liveBranches: string[], cfg: NamingConfig, links?: OrphanLinkInfo): string[] {
  const claimed = new Set(
    liveBranches
      .filter((branch) => slugifyBranch(branch, cfg.devDbPrefix).length > 0)
      .flatMap((branch) => {
        const dbName = devDbNameForBranch(branch, cfg);
        return [dbName, shadowDbNameFor(dbName)];
      })
  );
  // A database linked to a live worktree is claimed by that link whatever its name —
  // the worktree's branch may have been renamed since (see worktree-link.ts).
  for (const [dbName, meta] of links?.metas ?? []) {
    const branch = branchById(meta, links?.localBranches);
    if (
      (meta.worktreeToken !== undefined && links?.liveTokens.has(meta.worktreeToken)) ||
      (branch !== undefined && liveBranches.includes(branch)) ||
      branchOfPrimary(dbName, meta, links?.localBranches) !== undefined
    ) {
      claimed.add(dbName);
      claimed.add(shadowDbNameFor(dbName));
    }
  }
  return dbNames.filter((name) => isWorktreeCloneDbName(name, cfg) && !claimed.has(name)).sort();
}

/** Link provenance for {@link findOrphanDbNames}: each database's meta and the tokens of live worktrees. */
export interface OrphanLinkInfo {
  liveTokens: ReadonlySet<string>;
  /** With their ids, so that a live branch claims the database it had under an earlier name. */
  localBranches?: LocalBranches;
  metas: Iterable<readonly [string, DbMeta]>;
}

/** Branches that slugify to the same dev database name (collision risk). */
export function findSlugCollisions(branches: string[], cfg: NamingConfig): Map<string, string[]> {
  const byDb = new Map<string, string[]>();
  for (const branch of branches) {
    const dbName = devDbNameForBranch(branch, cfg);
    const group = byDb.get(dbName) ?? [];
    group.push(branch);
    byDb.set(dbName, group);
  }
  return new Map([...byDb.entries()].filter(([, group]) => group.length > 1));
}
