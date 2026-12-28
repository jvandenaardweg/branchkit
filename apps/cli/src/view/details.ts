/**
 * The panel of the interactive view with everything about the selected row.
 */
import { formatSize } from "@branchkit/core/format-size";

import type { About } from "../about";
import type { EnvState } from "../env-state";
import { escaped, formatAge, tilde } from "../output/text";
import { migrationLabel } from "../output/tree-lines";
import { baseOf, checkpointsOf, isListed, type ListedRow, rowLabel, type TreeDb } from "../project-tree";

/** Rows whose connection string is offered: base and branch databases. The others are copies nobody should connect to. */
export const hasUrl = (db: TreeDb): boolean => db.role === "base" || db.role === "branch";

export interface DetailInput {
  /** The env-file check for a row with a worktree and a database it works on; null otherwise. */
  env: EnvState | null;
  home: string;
  now: number;
  /** The connection string of the database the row works on, shown in full (local dev databases); ignored for rows without one. */
  url: string;
}

/** The panel's labels: every row shows all of them, in this order, so nothing moves as the selection does. */
export const DETAIL_LABELS = ["About", "URL", "Worktree", "Env file", "Origin", "Size", "Migrations", "Checkpoints"] as const;

/** Rows the detail panel always takes (a title, then one line per label), so the tree above it never jumps. */
export const DETAIL_HEIGHT = 1 + DETAIL_LABELS.length;

/** What a field shows when the selected row has nothing for it. */
export const NO_VALUE = "—";

/** What a row is about, over its details and over what can be done with it. */
export function titleOf(db: ListedRow): string {
  const role =
    db.role === "worktree"
      ? db.usesBase
        ? "worktree on the shared base"
        : "worktree without a database"
      : db.orphan
        ? "orphan branch"
        : db.role;
  return `${db.checkpoint ? `checkpoint "${db.checkpoint}"` : rowLabel(db)}  ·  ${role}${db.pinned ? "  ·  🔒 protected" : ""}`;
}

/** Where what is said of a branch comes from, when nobody said it. */
const SOURCE: Record<About["source"], string> = {
  commit: "  (its first commit)",
  description: "",
  migration: "  (its newest migration)",
  pull_request: "  (merged as ",
};

function aboutText({ about, idle }: TreeDb): string | false | undefined {
  return about === null
    ? idle && "no unmerged commits, and no description"
    : `${about.text}${SOURCE[about.source]}${about.number === null ? "" : `${about.number})`}`;
}

/** The detail panel for the selected row: a title, then every label of DETAIL_LABELS with its value or NO_VALUE. */
export function detailLines(db: ListedRow, dbs: TreeDb[], input: DetailInput): Array<{ label: string; value: string }> {
  const age = db.at === null ? null : formatAge(db.at, input.now);
  const migrations = db.migrations && migrationLabel(db.migrations);
  const pointsAt = db.role === "worktree" ? "points to the base" : "points here";
  const fields: Record<(typeof DETAIL_LABELS)[number], string | false | null | undefined> = {
    About: aboutText(db),
    Checkpoints:
      db.role === "branch" &&
      (checkpointsOf(dbs, db.name)
        .map((other) => other.checkpoint)
        .join(", ") ||
        "none"),
    "Env file":
      input.env &&
      {
        elsewhere: `${input.env.file}  ✗ points at another database (\`write env file\` fixes that)`,
        here: `${input.env.file}  ✓ ${pointsAt}`,
        unset: `${input.env.file}  ✗ no ${input.env.key} yet (\`write env file\` adds it)`,
      }[input.env.state],
    Migrations: migrations && `${migrations.glyph} ${migrations.text}`,
    Origin: {
      backup: `copy of base${age ? ` · taken ${age}` : ""}`,
      base: "your dev database: the source of every clone",
      branch: `${db.from ? `copied from ${dbs.some((other) => other.name === db.from && !isListed(other)) ? "the base" : db.from}` : "unknown"}${age ? ` · ${age}` : ""}`,
      checkpoint: `saved from ${db.parent === db.from ? db.from : `${db.from} (dropped)`}${age ? ` · ${age}` : ""}`,
      worktree: db.usesBase
        ? `works on ${baseOf(dbs).name}, shared with the main checkout`
        : "not chosen yet: a database of its own, or the base",
    }[db.role],
    Size: db.role !== "worktree" && (db.sizeBytes === null ? "not found" : formatSize(db.sizeBytes)),
    URL: (db.usesBase || hasUrl(db)) && input.url,
    Worktree: db.orphan
      ? "none: its worktree is gone (orphan)"
      : db.doubt
        ? `none here: ${db.doubt.message}`
        : db.path === null
          ? db.role === "branch" && db.branch && `none: ${db.branch} is not checked out`
          : `${tilde(db.path, input.home)}${db.branch ? `  (${db.branch})` : ""}`,
  };
  return [{ label: "", value: titleOf(db) }, ...DETAIL_LABELS.map((label) => ({ label, value: escaped(fields[label] || NO_VALUE) }))];
}
