/**
 * The `tree` overview: every database of a project, placed under the one it came
 * from. Pure — {@link buildTree} turns catalog rows and git worktrees into flat rows
 * with a `parent`, {@link renderTree} draws them. All I/O stays in commands.ts.
 */
import { branchOfPrimary, type LocalBranches } from "@branchkit/core/branch-id";
import type { SkipReason } from "@branchkit/core/orphans";
import {
  type MigrationStatus,
  migrationPillLabel,
  type SnapshotDrift,
  snapshotDriftStatus,
  type StatusTone,
} from "@branchkit/core/promote-presentation";
import { type SnapshotDataFreshness, snapshotDataFreshness } from "@branchkit/core/snapshot-freshness";
import { assignWorktreeDbs } from "@branchkit/core/worktree-link";
import { isBackupDbName, isWorktreeCloneDbName, type NamingConfig, parseBackupTimestamp } from "@branchkit/core/worktree-naming";
import type { CheckpointInfo, DbMeta } from "@branchkit/core/worktree-ops";

import { cut, type Paint, painter, takeEnd, takeStart, textWidth } from "./text-width";

/** A linked worktree, and the database it works on. */
export interface WorktreeUse {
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
export const rowLabel = (db: TreeDb): string => db.checkpoint ?? (db.role === "worktree" ? (db.branch ?? "(detached)") : db.name);

/** Why nobody can say that a database is left over, though no worktree here uses it; `unknown`: git can't list the worktrees. */
export interface Doubt {
  message: string;
  reason: SkipReason | "unknown";
}

export interface TreeDb {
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
  /** Provenance: the database it was copied from, even when that one is gone. */
  from: string | null;
  /** The snapshot only: migrations it lacks (behind) or has beyond (ahead) base; null when unknown or another role. */
  snapshotDrift: SnapshotDrift | null;
  /** Null when there is nothing to compare: no worktree, or no migration tool. */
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

export interface TreeInput {
  /** `writes`: the database's cumulative row-write counter (pg_stat_database), when known. */
  catalog: Array<{ meta: DbMeta; name: string; sizeBytes: number; writes?: string | null }>;
  checkpoints: Array<CheckpointInfo & { sizeBytes: number | null }>;
  /** The database the invoking worktree works on; null on a detached HEAD. */
  currentDb: string | null;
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
    let parent = byName.get(db.parent ?? root);
    while (parent && !seen.has(parent.name)) {
      seen.add(parent.name);
      parent = byName.get(parent.parent ?? root);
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
  leftOver,
  localBranches,
  naming,
  sharing,
  worktrees,
}: TreeInput): TreeDb[] {
  const listed = worktrees.map((w) => ({ ...w, token: w.token ?? null }));
  const worktreeByDb = new Map(
    [...assignWorktreeDbs(listed, catalog, naming, localBranches)].map(([dbName, { branch, path }]) => [dbName, { branch, path }] as const)
  );
  const row = (name: string, role: TreeDb["role"], fields: Partial<TreeDb>): TreeDb => ({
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
  const primary = listed.find((w) => w.isMain && w.token === null);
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
    .filter((db) => isWorktreeCloneDbName(db.name, naming) && !db.meta.shadowOf)
    .map((db) => {
      const branch = branchOfPrimary(db.name, db.meta, localBranches) ?? null;
      const worktree = worktreeByDb.get(db.name);
      const isUsed = worktree !== undefined || branch !== null;
      return row(db.name, "branch", {
        at: db.meta.clonedAt ?? null,
        branch,
        doubt: isUsed ? null : (leftOver?.get(db.name) ?? null),
        from: db.meta.clonedFrom ?? null,
        orphan: !isUsed && leftOver?.get(db.name) === null,
        pinned: Boolean(db.meta.protectedAt),
        sizeBytes: db.sizeBytes,
        ...worktree,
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
  const without = worktreeUses(worktrees, worktreeByDb, sharing)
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

/** A path under the home directory, as a person writes it. */
export const tilde = (path: string, home: string): string =>
  path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatSize(bytes: number): string {
  const exponent = bytes > 0 ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), UNITS.length - 1) : 0;
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 100 || exponent === 0 ? 0 : 1)} ${UNITS[exponent]}`;
}

export function formatAge(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (Number.isNaN(minutes)) {
    return "at an unknown time";
  }
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / (24 * 60))}d ago`;
}

type Style = Parameters<Paint>[0];

export const TONE_STYLE: Record<StatusTone, Style> = { amber: "yellow", green: "green", muted: "dim", red: "red" };

/** A snapshot kept because a branch began with its data (see core's listStartCopies). No row of its own: there is nothing to do with it. */
export interface StartCopyRow {
  name: string;
  sizeBytes: number | null;
  usedBy: string[];
}

export interface RenderOptions {
  color: boolean;
  /** Terminal width to fit into; undefined (piped) never shortens a line. */
  columns?: number;
  home: string;
  naming: NamingConfig;
  now: number;
  project: string;
  /** e.g. `localhost:5432 · PostgreSQL 18`. */
  server: string;
  startCopies: StartCopyRow[];
}

function glyph(db: TreeDb): { char: string; style: Style } {
  switch (db.role) {
    case "base":
      return { char: "●", style: "blue" };
    case "backup":
      return { char: "◇", style: "dim" };
    case "snapshot":
      return { char: "◌", style: "dim" };
    case "checkpoint":
      return { char: "◆", style: "magenta" };
    case "worktree":
      return { char: "○", style: db.usesBase ? "yellow" : "dim" };
    default:
      return db.orphan || db.doubt ? { char: "○", style: "dim" } : { char: "●", style: "green" };
  }
}

function detail(db: TreeDb, { home, naming, now }: RenderOptions): string {
  const path = db.path && tilde(db.path, home);
  const age = db.at === null ? null : formatAge(db.at, now);
  // A copy of a branch database that is drawn elsewhere: its source was dropped (or recreated since).
  const lost = db.from !== null && db.from !== db.parent && db.from !== naming.snapshotDbName;
  const parts: Record<TreeDb["role"], Array<string | false | null>> = {
    backup: ["backup", age],
    base: ["base", db.branch, path, db.sizeBytes === null && "database not found"],
    branch: [
      db.orphan ? "no worktree" : db.doubt ? "no worktree here" : db.branch,
      db.orphan || db.doubt ? age && `created ${age}` : (path ?? (db.branch && "not checked out")),
      lost && `forked from ${db.from}`,
      db.pinned && "pinned",
    ],
    checkpoint: ["checkpoint", lost && `of ${db.from} (dropped)`, age],
    snapshot: ["snapshot", age && `refreshed ${age}`],
    worktree: [db.usesBase ? "uses base" : "not chosen yet", path],
  };
  return parts[db.role].filter(Boolean).join(" · ");
}

const TONE_GLYPH: Record<StatusTone, string> = { amber: "▲", green: "✓", muted: "·", red: "✕" };

/**
 * Whether the snapshot matches base: core's verdict (schema drift first, then rows
 * written to base since the snapshot). Data that is current counts as in sync even
 * when the schema cannot be compared (no migration tool). Null when nothing is known.
 */
export function snapshotSync(db: TreeDb): { summary: string; text: string; tone: StatusTone } | null {
  const verdict = snapshotDriftStatus(db.snapshotDrift, db.freshness);
  if (!verdict.known) {
    return db.freshness?.state === "fresh" ? { summary: "in sync with base", text: "✓ in sync", tone: "green" } : null;
  }
  const short =
    verdict.short === "base has newer data" && db.freshness?.changedRows
      ? `base has newer data (~${db.freshness.changedRows} rows)`
      : verdict.short;
  return { summary: verdict.summary, text: `${TONE_GLYPH[verdict.tone]} ${short}`, tone: verdict.tone };
}

function status(db: TreeDb): { style: Style; text: string } | null {
  if (db.role === "worktree") {
    return db.usesBase ? { style: "yellow", text: "uses base" } : { style: "dim", text: "not chosen yet" };
  }
  if (db.orphan) {
    return { style: "magenta", text: "orphan" };
  }
  if (db.doubt) {
    return { style: "dim", text: db.doubt.reason === "clone" ? "other clone" : "unclear" };
  }
  if (db.role === "snapshot") {
    const sync = snapshotSync(db);
    return sync && { style: TONE_STYLE[sync.tone], text: sync.text };
  }
  if (db.migrations === null) {
    return null;
  }
  const label = migrationPillLabel(db.migrations);
  return { style: TONE_STYLE[label.tone], text: `${label.glyph} ${label.text}` };
}

/** Cut from the middle: a row starts with its branch and ends with the directory's own name. */
export function shorten(text: string, width: number): string {
  if (textWidth(text) <= width) {
    return text;
  }
  const tail = Math.ceil((width - 1) / 2);
  return `${takeStart(text, width - 1 - tail)}…${takeEnd(text, tail)}`;
}

export const plural = (count: number, noun: string, many = `${noun}s`): string => `${count} ${count === 1 ? noun : many}`;

/** Every database in display order, with the branch-drawing prefix that places it under its parent. */
function treeLines(dbs: TreeDb[]): Array<{ db: TreeDb; prefix: string }> {
  const lines: Array<{ db: TreeDb; prefix: string }> = [];
  const walk = (db: TreeDb, prefix: string, childPrefix: string): void => {
    lines.push({ db, prefix });
    const children = dbs.filter((child) => child.parent === db.name);
    for (const [index, child] of children.entries()) {
      const last = index === children.length - 1;
      walk(child, `${childPrefix}${last ? "└─ " : "├─ "}`, `${childPrefix}${last ? "   " : "│  "}`);
    }
  };
  for (const db of dbs.filter((candidate) => candidate.parent === null)) {
    walk(db, "", "");
  }
  return lines;
}

/** What the header says, one fact each and unstyled, for a caller that has to fit it to a width. */
function headerFacts(dbs: TreeDb[], options: RenderOptions): string[] {
  const checkpoints = dbs.filter((db) => db.role === "checkpoint").length;
  const worktrees = dbs.filter((db) => db.role === "worktree").length;
  return [
    options.project,
    // The server line can carry the Postgres version as a fact of its own.
    ...options.server.split("  ·  "),
    `${plural(dbs.length - checkpoints - worktrees + options.startCopies.length, "database")}${checkpoints > 0 ? `, ${plural(checkpoints, "checkpoint")}` : ""}`,
    formatSize([...dbs, ...options.startCopies].reduce((total, db) => total + (db.sizeBytes ?? 0), 0)),
  ];
}

export function renderTree(dbs: TreeDb[], options: RenderOptions): string {
  const paint = painter(options.color);

  const lines = treeLines(dbs);

  const rows = lines.map(({ db, prefix }) => ({
    db,
    detail: detail(db, options),
    name: rowLabel(db),
    prefix,
    size: db.sizeBytes === null ? "-" : formatSize(db.sizeBytes),
    // A worktree's row says what it uses in its detail, where a database says its role.
    status: db.role === "worktree" ? null : status(db),
  }));
  const nameWidth = Math.max(...rows.map((r) => r.prefix.length + 2 + textWidth(r.name)));
  const sizeWidth = Math.max(...rows.map((r) => r.size.length));
  const here = "  ← here";
  const tailWidth = Math.max(...rows.map((r) => (r.status ? r.status.text.length + 2 : 0) + (r.db.current ? here.length : 0)));
  const room = options.columns === undefined ? Number.POSITIVE_INFINITY : options.columns - nameWidth - sizeWidth - 4 - tailWidth;
  const detailWidth = Math.min(Math.max(...rows.map((r) => textWidth(r.detail))), Math.max(room, 16));

  const drawRow = (r: (typeof rows)[number]): string => {
    const { char, style } = glyph(r.db);
    const shortened = shorten(r.detail, detailWidth);
    const namePad = " ".repeat(nameWidth - r.prefix.length - 2 - textWidth(r.name));
    const tail = `${r.status ? `  ${paint(r.status.style, r.status.text)}` : ""}${r.db.current ? paint("green", here) : ""}`;
    return [
      `${paint("dim", r.prefix)}${paint(style, char)} ${r.db.current ? paint("bold", r.name) : r.name}${namePad}`,
      paint("dim", r.size.padStart(sizeWidth)),
      `${paint("dim", shortened)}${tail === "" ? "" : " ".repeat(detailWidth - textWidth(shortened))}${tail}`,
    ].join("  ");
  };
  // They take space, so what they are for is said, below the tree they are no part of.
  const kept = options.startCopies.map(
    ({ name, sizeBytes, usedBy }) =>
      `Kept snapshot: ${name}${sizeBytes === null ? "" : ` (${formatSize(sizeBytes)})`}, the data ${usedBy.join(", ") || "no branch"} began with`
  );
  return [
    headerLine(headerFacts(dbs, options), paint),
    "",
    ...rows.map(drawRow),
    ...(kept.length > 0 ? ["", ...kept.map((line) => paint("dim", line))] : []),
  ].join("\n");
}

/** The header's facts as one line: the project in bold, the rest dim. */
export function headerLine(facts: string[], paint: (style: "bold" | "dim", text: string) => string, separator = "  ·  "): string {
  const [project = "", ...rest] = facts;
  return `${paint("bold", project)}${paint("dim", rest.map((fact) => `${separator}${fact}`).join(""))}`;
}

/** The interactive view's tree: fixed columns under a header row, the worktree path last so it is the one cut short. */
export interface TableView {
  /** The column titles, aligned with the rows. */
  columns: string;
  /** The header's facts, unstyled: the project first. */
  facts: string[];
  rows: Array<{ db: TreeDb; text: string }>;
}

/** `14m ago` → `14m`: the AGE column's compact form. */
const shortAge = (iso: string, now: number): string => formatAge(iso, now).replace(/ ago$/, "").replace("just now", "now");

export function tableView(dbs: TreeDb[], options: RenderOptions): TableView {
  const paint = painter(options.color);
  const cells = treeLines(dbs).map(({ db, prefix }) => {
    const pill = status(db);
    // Where you are is the interactive view's gutter marker (⌂), not a status.
    const marks = db.pinned ? "pinned" : "";
    return {
      age: db.at === null ? "–" : shortAge(db.at, options.now),
      db,
      name: rowLabel(db),
      pill,
      prefix,
      size: db.sizeBytes === null ? "–" : formatSize(db.sizeBytes),
      status: [pill?.text, marks].filter(Boolean).join("  "),
      worktree: db.path === null ? "–" : tilde(db.path, options.home),
    };
  });
  const width = options.columns ?? Number.POSITIVE_INFINITY;
  const sizeWidth = Math.max(4, ...cells.map((c) => c.size.length));
  const ageWidth = Math.max(3, ...cells.map((c) => c.age.length));
  const statusWidth = Math.max(6, ...cells.map((c) => c.status.length));
  // A name column never takes more than ~45% of the width, so the status always fits.
  const naturalName = Math.max(8, ...cells.map((c) => c.prefix.length + 2 + textWidth(c.name)));
  // Nor less than the deepest row's branch lines, its glyph and one character of the name.
  const deepest = Math.max(...cells.map((c) => c.prefix.length + 3));
  const nameWidth = Math.min(naturalName, Math.max(24, deepest, Math.floor(width * 0.45)));
  const worktreeWidth = Math.max(8, width - nameWidth - sizeWidth - ageWidth - statusWidth - 8);

  const columns = paint(
    "dim",
    ["DATABASE".padEnd(nameWidth), "SIZE".padStart(sizeWidth), "AGE".padStart(ageWidth), "STATUS".padEnd(statusWidth), "WORKTREE"].join(
      "  "
    )
  );
  const rows = cells.map((c) => {
    const { char, style } = glyph(c.db);
    const name = cut(c.name, nameWidth - c.prefix.length - 2);
    const pad = " ".repeat(nameWidth - c.prefix.length - 2 - textWidth(name));
    const pillText = c.pill?.text ?? "";
    const statusText = `${c.pill ? paint(c.pill.style, pillText) : ""}${c.status.slice(pillText.length)}`;
    const worktree = shorten(c.worktree, worktreeWidth);
    return {
      db: c.db,
      text: [
        `${paint("dim", c.prefix)}${paint(style, char)} ${c.db.current ? paint("bold", name) : name}${pad}`,
        paint("dim", c.size.padStart(sizeWidth)),
        paint("dim", c.age.padStart(ageWidth)),
        `${statusText}${" ".repeat(statusWidth - c.status.length)}`,
        paint("dim", worktree),
      ].join("  "),
    };
  });
  return { columns, facts: headerFacts(dbs, options), rows };
}
