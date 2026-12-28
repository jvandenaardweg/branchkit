/**
 * What each branch of the tree is about, so that a person knows it again: what was said of it, else what its work says. And the
 * search through all of that.
 */
import { basename } from "node:path";

import { devDbNameForBranch, type NamingConfig } from "@branchkit/core/worktree-naming";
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

/** The work on the branch of a row. One from before the branch was recorded is found by the name that the branch gives a database. */
function workOf(db: TreeDb, work: RepoWork, byDbName: () => ReadonlyMap<string, string>): BranchWork | undefined {
  const branch = db.branch ?? db.hadBranch ?? (db.role === "branch" ? byDbName().get(db.name) : undefined);
  const found = branch === undefined ? undefined : work?.get(branch);
  const { merged } = found ?? {};
  // A database from after the merge is of a new branch, which has the name of the old one.
  const isNew = merged && !merged.isSame && db.at !== null && Date.parse(db.at) > Date.parse(merged.at);
  return found && isNew ? { ...found, merged: null } : found;
}

/** The work of each row that is on a branch, or was. */
export function worksOf(rows: TreeDb[], work: RepoWork, naming: NamingConfig): Map<TreeDb, BranchWork> {
  let names: Map<string, string> | null = null;
  const byDbName = (): Map<string, string> => {
    names ??= new Map([...(work?.keys() ?? [])].map((branch) => [devDbNameForBranch(branch, naming), branch]));
    return names;
  };
  return new Map(
    rows
      .filter(({ role }) => role === "branch" || role === "worktree")
      .flatMap((db) => {
        const found = workOf(db, work, byDbName);
        return found === undefined ? [] : [[db, found] as const];
      })
  );
}

/** `20261201093000_add_price_to_products` as words. */
const migrationText = (name: string): string => name.replace(/^\d+[_-]+/, "").replaceAll(/[_-]+/g, " ");

/** A title without the tags that a team puts before it: `[WIP] Add a sale`. */
const titleText = (title: string): string => title.replace(/^(?:\[[^\]]*\]\s*)+/, "") || title;

/**
 * Say what each row of a branch is about that has no description. `randomNames`: the migration tool makes up the names of
 * migrations, so these say less than a commit does.
 */
export function nameRows(rows: TreeDb[], work: RepoWork, naming: NamingConfig, randomNames: boolean): void {
  const works = worksOf(rows, work, naming);
  for (const db of rows) {
    const { commits, merged } = works.get(db) ?? { commits: [], merged: null };
    const migration = db.migrations?.ahead.findLast((name) => !db.migrations?.aheadMergedUpstream.includes(name));
    const byWork: About[] = [
      ...(migration === undefined ? [] : [{ number: null, source: "migration" as const, text: migrationText(migration) }]),
      ...(commits.length === 0 ? [] : [{ number: null, source: "commit" as const, text: commits[0] }]),
    ];
    db.about ??=
      merged === null
        ? ((randomNames ? byWork.at(-1) : byWork[0]) ?? null)
        : { number: merged.number, source: "pull_request", text: titleText(merged.title) };
    db.idle = db.about === null && works.has(db);
  }
}

/** Everything that a search looks through, by the name of the row. */
export async function searchTexts(repoDir: string, rows: TreeDb[], work: RepoWork, naming: NamingConfig): Promise<Map<string, string[]>> {
  const works = worksOf(rows, work, naming);
  const textsOf = async (db: TreeDb): Promise<string[]> => {
    const { commits, merged } = works.get(db) ?? { commits: [], merged: null };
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
export function foundIn(db: TreeDb, texts: string[], words: string[]): string[] | null {
  const has = (text: string, word: string): boolean => text.toLowerCase().includes(word);
  const shown = [db.name, db.checkpoint ?? "", db.branch ?? "", db.path === null ? "" : basename(db.path), db.about?.text ?? ""];
  const hidden = words.filter((word) => !shown.some((text) => has(text, word)));
  const found = hidden.map((word) => texts.find((text) => has(text, word)));
  return found.includes(undefined) ? null : [...new Set(found as string[])];
}
