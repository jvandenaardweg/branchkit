/**
 * What each branch of the tree is about, so that a person knows it again: what was said of it, else what its work says. And the
 * search through all of that.
 */
import { basename } from "node:path";

import { type DbWithMeta, dbNameOfBranch } from "@branchkit/core/worktree-link";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { type BranchWork, readMergedCommits } from "@branchkit/node/branch-work";

import type { TreeDb } from "./project-tree";

/** The work of each branch, by its name; null when git can't say. */
export type RepoWork = ReadonlyMap<string, BranchWork> | null;

export interface About {
  /** The number of the pull request, as its host writes it: `#12`. Null for any other source. */
  number: string | null;
  source: "commit" | "description" | "migration" | "pull_request";
  text: string;
}

/** What is said of a branch without work of its own. */
export const NO_WORK = "no unmerged commits";

/** What {@link nameRows} goes by, next to the rows. */
interface Known {
  /** Every database there is, with its record. */
  dbs: readonly DbWithMeta[];
  naming: NamingConfig;
  /** Whether the migration tool makes up the names of migrations, so that these say less than a commit does. */
  randomNames: boolean;
  work: RepoWork;
}

/** The work of each row that is on a branch, or was, by the name of the row. */
function worksOf(rows: TreeDb[], { dbs, naming, work }: Known): Map<string, BranchWork> {
  const branches = [...(work?.keys() ?? [])];
  /** For a database from before its branch was recorded. */
  const byName = (dbName: string): string | undefined => branches.find((branch) => dbNameOfBranch(branch, dbs, naming) === dbName);

  return new Map(
    rows
      .filter(({ role }) => role === "branch" || role === "worktree")
      .flatMap((db) => {
        const found = work?.get(db.branch ?? db.hadBranch ?? byName(db.name) ?? "");

        if (found === undefined) {
          return [];
        }

        const { merged } = found;
        // A branch can have the name of an old one: its database is from after the merge then, and a worktree without one is new.
        const isNew = db.at === null ? db.role === "worktree" : merged !== null && Date.parse(db.at) > Date.parse(merged.at);

        return [[db.name, merged?.isSame === false && isNew ? { ...found, merged: null } : found] as const];
      })
  );
}

/**
 * `20261201093000_add_price_to_products` as words. Prisma 8 has a time after the day: `20261201T0930_add_price`. Alembic has 12 digits of a
 * random number, and some projects put the day before that: `2026_12_01-27594b0185f6_add_price`. Django has its app first: `shop.0002_add_price`.
 */
const migrationText = (name: string): string =>
  name
    .replace(/ \(.*\)$/, "")
    .replace(/^(?:\w+\.(?=\d{4}_))?(?:(?:\d+[_-]+)*[\da-f]{12}|\d+(?:T\d+)?)[_-]+/, "")
    .replaceAll(/[_-]+/g, " ");

/** What stands for a migration whose name isn't known: a hash of what is in it, or of what it leads to, or the number that Alembic gave it. */
const isHash = (name: string): boolean => /^(?:(?:sha256:)?[\da-f]{32,}|[\da-f]{12})$/i.test(name);

/** A title without the tags that a team puts before it: `[WIP] Add a sale`. */
const titleText = (title: string): string => title.replace(/^(?:\[[^\]]*\]\s*)+/, "") || title;

/** Say what each row of a branch is about that has no description. Returns the work of each, by the name of the row. */
export function nameRows(rows: TreeDb[], known: Known): Map<string, BranchWork> {
  const { naming, randomNames } = known;
  const works = worksOf(rows, known);

  for (const db of rows) {
    const { first, merged } = works.get(db.name) ?? { first: null, merged: null };
    // A copy of another branch's database came with the migrations of that one, which can be gone or have no worktree.
    const isFork = db.from !== null && db.from !== naming.snapshotDbName && db.from !== naming.baseDbName;
    const source = isFork ? rows.find(({ name }) => name === db.from)?.migrations : undefined;
    const notIts = new Set([...(db.migrations?.aheadMergedUpstream ?? []), ...(source?.ahead ?? [])]);
    const migration = db.migrations?.ahead.findLast((name) => !(notIts.has(name) || isHash(name) || migrationText(name) === ""));

    const byMigration: About | null =
      migration === undefined ? null : { number: null, source: "migration", text: migrationText(migration) };

    const byCommit: About | null = first === null ? null : { number: null, source: "commit", text: first };
    const byWork = randomNames || (isFork && !source) ? (byCommit ?? byMigration) : (byMigration ?? byCommit);

    db.about ??= merged === null ? byWork : { number: merged.number, source: "pull_request", text: titleText(merged.title) };
    db.idle = db.about === null && works.has(db.name);
  }

  return works;
}

/** Everything that a search looks through, by the name of the row. `works`: what {@link nameRows} found. */
export async function searchTexts(repoDir: string, rows: TreeDb[], works: ReadonlyMap<string, BranchWork>): Promise<Map<string, string[]>> {
  const textsOf = async (db: TreeDb): Promise<string[]> => {
    const { commits, merged } = works.get(db.name) ?? { commits: [], merged: null };
    const came = merged === null ? [] : [merged.title, ...(await readMergedCommits(repoDir, merged))];

    return [...came, ...commits, ...(db.migrations?.ahead ?? []), ...(db.hadBranch === undefined ? [] : [db.hadBranch])];
  };

  return new Map(await Promise.all(rows.map(async (db) => [db.name, await textsOf(db)] as const)));
}

/** What was typed as the words to look for. */
export const wordsOf = (typed: string): string[] =>
  typed
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");

/**
 * Whether each of `words` is somewhere in what there is on a row, `texts` included: null when one is not, else those of `texts`
 * that have a word which the row itself doesn't show.
 */
function foundIn(db: TreeDb, texts: string[], words: string[]): string[] | null {
  const has = (text: string, word: string): boolean => text.toLowerCase().includes(word);

  // The name of a worktree's row has its whole path, which matches too much.
  const shown = [
    db.role === "worktree" ? "" : db.name,
    db.checkpoint ?? "",
    db.branch ?? "",
    db.path === null ? "" : basename(db.path),
    db.about?.text ?? "",
  ];

  const hidden = words.filter((word) => !shown.some((text) => has(text, word)));
  const found = hidden.map((word) => texts.find((text) => has(text, word)));

  return found.includes(undefined) ? null : [...new Set(found as string[])];
}

/** The rows that have each of `words`, by their name, with the texts that say so. A row that `texts` lacks has only what it shows. */
export const findRows = (rows: TreeDb[], texts: ReadonlyMap<string, string[]>, words: string[]): Map<string, string[]> =>
  new Map(
    rows.flatMap((db) => {
      const found = foundIn(db, texts.get(db.name) ?? [], words);

      return found === null ? [] : [[db.name, found] as const];
    })
  );
