/**
 * `branchkit ls` as text: the databases as a tree, each with its state.
 */
import { formatSize } from "@branchkit/core/format-size";
import { migrationPillLabel, type MigrationPillLabel, type MigrationStatus, type StatusTone } from "@branchkit/core/promote-presentation";
import type { NamingConfig } from "@branchkit/core/worktree-naming";

import { isListed, type ListedRow, rowLabel, type StartCopyRow, type TreeDb } from "../project-tree";
import { escaped, formatAge, lock, plural, shorten, tilde } from "./text";
import { type Paint, painter, textWidth } from "./text-width";

type Style = Parameters<Paint>[0];

export const TONE_STYLE: Record<StatusTone, Style> = { amber: "yellow", green: "green", muted: "dim", red: "red" };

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

export function glyph(db: TreeDb): { char: string; style: Style } {
  switch (db.role) {
    case "base":
      return { char: "●", style: "blue" };
    case "backup":
      return { char: "◇", style: "dim" };
    case "checkpoint":
      return { char: "◆", style: "magenta" };
    case "worktree":
      return { char: "○", style: db.usesBase ? "yellow" : "dim" };
    default:
      return db.orphan || db.doubt ? { char: "○", style: "dim" } : { char: "●", style: "green" };
  }
}

function detail(db: ListedRow, { home, naming, now }: RenderOptions): string {
  const path = db.path && tilde(db.path, home);
  const age = db.at === null ? null : formatAge(db.at, now);
  // A copy of a branch database that is drawn elsewhere: its source was dropped (or recreated since).
  const lost = db.from !== null && db.from !== db.parent && db.from !== naming.snapshotDbName;
  const parts: Record<ListedRow["role"], Array<string | false | null>> = {
    backup: ["backup", age],
    base: [db.branch ?? "base", path, db.sizeBytes === null && "database not found"],
    branch: [
      db.gone ?? (db.doubt ? "no worktree here" : db.branch),
      db.orphan || db.doubt ? age && `created ${age}` : (path ?? (db.branch && "not checked out")),
      lost && `forked from ${db.from}`,
    ],
    checkpoint: ["checkpoint", lost && `of ${db.from} (dropped)`, age],
    worktree: [db.usesBase ? `uses ${naming.baseDbName}` : "not chosen yet", path],
  };
  return escaped(parts[db.role].filter(Boolean).join(" · "));
}

/** Core's label, in words that can't be about the rows, which `sync` brings over. */
function migrationLabel(migrations: MigrationStatus): MigrationPillLabel {
  const label = migrationPillLabel(migrations);
  return migrations.state === "in_sync" ? { ...label, text: "same migrations" } : label;
}

/** What to say of the migrations of `db`. The base is what the others are compared with, so it says only what is wrong with it. */
export const migrationsOf = ({ migrations, role }: Pick<TreeDb, "migrations" | "role">): MigrationPillLabel | null =>
  migrations === null || (role === "base" && migrations.state === "in_sync") ? null : migrationLabel(migrations);

export function status(db: TreeDb): { style: Style; text: string } | null {
  if (db.role === "worktree") {
    return db.usesBase ? { style: "yellow", text: "uses base" } : { style: "dim", text: "not chosen yet" };
  }
  if (db.orphan) {
    return { style: "magenta", text: "orphan" };
  }
  if (db.doubt) {
    return { style: "dim", text: db.doubt.reason === "clone" ? "other clone" : db.doubt.reason === "switched" ? "left over" : "unclear" };
  }
  const label = migrationsOf(db);
  return label && { style: TONE_STYLE[label.tone], text: `${label.glyph} ${label.text}` };
}

/** What is under the base, in this order. Its checkpoints are of branches that were dropped. */
const UNDER_BASE: ListedRow["role"][] = ["branch", "worktree", "checkpoint", "backup"];
const UNDER_BRANCH: ListedRow["role"][] = ["checkpoint", "branch"];

/**
 * Every listed row in display order, with the branch-drawing prefix that places it under its parent. What was copied from the
 * snapshot is as good as copied from the base, so it is under that.
 */
export function treeLines(dbs: TreeDb[]): Array<{ db: ListedRow; prefix: string }> {
  const lines: Array<{ db: ListedRow; prefix: string }> = [];
  const listed = dbs.filter(isListed);
  const snapshot = dbs.find((db) => db.role === "snapshot");
  const walk = (db: ListedRow, prefix: string, childPrefix: string): void => {
    lines.push({ db, prefix });
    const isBase = db.role === "base";
    // The snapshot has no row, so what is under it is under the base.
    const children = (isBase ? UNDER_BASE : UNDER_BRANCH).flatMap((role) =>
      listed.filter((child) => child.role === role && (child.parent === db.name || (isBase && child.parent === snapshot?.name)))
    );
    for (const [index, child] of children.entries()) {
      const last = index === children.length - 1;
      walk(child, `${childPrefix}${last ? "└─ " : "├─ "}`, `${childPrefix}${last ? "   " : "│  "}`);
    }
  };
  for (const db of listed.filter((candidate) => candidate.parent === null)) {
    walk(db, "", "");
  }
  return lines;
}

const sizeOf = (rows: Array<{ sizeBytes: number | null }>): string =>
  formatSize(rows.reduce((total, { sizeBytes }) => total + (sizeBytes ?? 0), 0));

/** What the header says, one fact each and unstyled, for a caller that has to fit it to a width. */
export function headerFacts(dbs: TreeDb[], options: RenderOptions): string[] {
  const checkpoints = dbs.filter((db) => db.role === "checkpoint").length;
  const worktrees = dbs.filter((db) => db.role === "worktree").length;
  return [
    escaped(options.project),
    // The server line can carry the Postgres version as a fact of its own.
    ...options.server.split("  ·  "),
    `${plural(dbs.length - checkpoints - worktrees + options.startCopies.length, "database")}${checkpoints > 0 ? `, ${plural(checkpoints, "checkpoint")}` : ""}`,
    sizeOf([...dbs, ...options.startCopies]),
  ];
}

export function renderList(dbs: TreeDb[], options: RenderOptions): string {
  const paint = painter(options.color);

  const lines = treeLines(dbs);

  const rows = lines.map(({ db, prefix }) => ({
    db,
    detail: detail(db, options),
    name: `${rowLabel(db)}${lock(db.pinned)}`,
    prefix,
    size: db.sizeBytes === null ? "-" : formatSize(db.sizeBytes),
    // These two say it in their detail.
    status: db.role === "worktree" || db.orphan ? null : status(db),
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
  // They take space, so they are named, below the list they are no part of.
  const hidden = [...dbs.filter((db) => !isListed(db)), ...options.startCopies];
  const copies = hidden.length > 1 ? ` and ${plural(hidden.length - 1, "more copy", "more copies")}` : "";
  return [
    headerLine(headerFacts(dbs, options), paint),
    "",
    ...rows.map(drawRow),
    ...(hidden.length === 0
      ? []
      : [
          "",
          paint("dim", `Not listed: ${hidden[0].name}${copies} (${sizeOf(hidden)}), which Branchkit needs for new databases and merges`),
        ]),
  ].join("\n");
}

/** The header's facts as one line: the project in bold, the rest dim. */
export function headerLine(facts: string[], paint: (style: "bold" | "dim", text: string) => string, separator = "  ·  "): string {
  const [project = "", ...rest] = facts;
  return `${paint("bold", project)}${paint("dim", rest.map((fact) => `${separator}${fact}`).join(""))}`;
}
