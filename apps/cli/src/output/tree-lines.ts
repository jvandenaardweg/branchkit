/**
 * `branchkit tree` as text: the databases as a tree, each with its state.
 */
import { formatSize } from "@branchkit/core/format-size";
import {
  migrationPillLabel,
  type MigrationPillLabel,
  type MigrationStatus,
  snapshotDriftStatus,
  type StatusTone,
} from "@branchkit/core/promote-presentation";
import type { NamingConfig } from "@branchkit/core/worktree-naming";

import { rowLabel, type StartCopyRow, type TreeDb } from "../project-tree";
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
      db.orphan ? "no worktree" : db.doubt ? (db.doubt.reason === "switched" ? "branch deleted" : "no worktree here") : db.branch,
      db.orphan || db.doubt ? age && `created ${age}` : (path ?? (db.branch && "not checked out")),
      lost && `forked from ${db.from}`,
    ],
    checkpoint: ["checkpoint", lost && `of ${db.from} (dropped)`, age],
    snapshot: ["snapshot", age && `refreshed ${age}`],
    worktree: [db.usesBase ? "uses base" : "not chosen yet", path],
  };
  return escaped(parts[db.role].filter(Boolean).join(" · "));
}

const TONE_GLYPH: Record<StatusTone, string> = { amber: "▲", green: "✓", muted: "·", red: "✕" };

/** Core's label, in words that can't be about the rows, which `sync` brings over. */
export function migrationLabel(migrations: MigrationStatus): MigrationPillLabel {
  const label = migrationPillLabel(migrations);
  return migrations.state === "in_sync" ? { ...label, text: "same migrations" } : label;
}

/**
 * Whether the snapshot matches base: core's verdict (schema drift first, then rows
 * written to base since the snapshot). Data that is current counts as up to date even
 * when the schema cannot be compared (no migration tool). Null when nothing is known.
 */
export function snapshotSync(db: TreeDb): { summary: string; text: string; tone: StatusTone } | null {
  const verdict = snapshotDriftStatus(db.snapshotDrift, db.freshness);
  if (verdict.inSync || (!verdict.known && db.freshness?.state === "fresh")) {
    return { summary: "up to date with base", text: "✓ up to date", tone: "green" };
  }
  if (!verdict.known) {
    return null;
  }
  const short =
    verdict.short === "base has newer data" && db.freshness?.changedRows
      ? `base has newer data (~${db.freshness.changedRows} rows)`
      : verdict.short;
  return { summary: verdict.summary, text: `${TONE_GLYPH[verdict.tone]} ${short}`, tone: verdict.tone };
}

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
  if (db.role === "snapshot") {
    const sync = snapshotSync(db);
    return sync && { style: TONE_STYLE[sync.tone], text: sync.text };
  }
  if (db.migrations === null) {
    return null;
  }
  const label = migrationLabel(db.migrations);
  return { style: TONE_STYLE[label.tone], text: `${label.glyph} ${label.text}` };
}

/** Every database in display order, with the branch-drawing prefix that places it under its parent. */
export function treeLines(dbs: TreeDb[]): Array<{ db: TreeDb; prefix: string }> {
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
export function headerFacts(dbs: TreeDb[], options: RenderOptions): string[] {
  const checkpoints = dbs.filter((db) => db.role === "checkpoint").length;
  const worktrees = dbs.filter((db) => db.role === "worktree").length;
  return [
    escaped(options.project),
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
    name: `${rowLabel(db)}${lock(db.pinned)}`,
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
  const kept = options.startCopies.map(({ name, sizeBytes, usedBy }) => {
    // The base goes by what the last promoted branch began with, to undo that.
    const branches = usedBy.filter((user) => !dbs.some((db) => db.name === user && db.role === "base"));
    const isForUndo = branches.length === 0 && usedBy.length > 0;
    const what = isForUndo ? "to undo the last promote with" : `the data ${branches.join(", ") || "no branch"} began with`;
    return `Kept snapshot: ${name}${sizeBytes === null ? "" : ` (${formatSize(sizeBytes)})`}, ${what}`;
  });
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
