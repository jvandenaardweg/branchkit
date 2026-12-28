/**
 * `branchkit ls`, which `branchkit tree` is too: every branch of the project and its database.
 */
import { homedir } from "node:os";

import { refusalAt } from "@branchkit/node/checkout";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import { foundIn, searchTexts, wordsOf } from "../about";
import { withContext } from "../context";
import { type Globals, type Io, print, progress } from "../io";
import { escaped } from "../output/text";
import { renderList } from "../output/tree-lines";
import { isListed, loadTree, worktreeRowName } from "../project-tree";

/**
 * `ls` — the databases of this project, each under the one it came from, and where its worktree is. `typed`: only the branches that
 * have each of these words in their name, their description or their work.
 */
export function runLs(globals: Globals, io: Io, typed: string[] = []): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { databases, project, server, startCopies, work, worktrees } = await loadTree(context);
    const words = wordsOf(typed.join(" "));
    const texts = words.length === 0 ? null : await searchTexts(context.mainWorktreeRoot, databases, work, context.naming);
    const found =
      texts === null
        ? undefined
        : new Map(
            databases.filter(isListed).flatMap((db) => {
              const by = foundIn(db, texts.get(db.name) as string[], words);
              return by === null ? [] : [[db.name, by] as const];
            })
          );
    const human = renderList(databases, {
      color: io.color,
      columns: io.columns,
      found,
      home: homedir(),
      naming: context.naming,
      now: Date.now(),
      project,
      server,
      startCopies,
    });
    const here = databases.find((db) => db.current);
    const { baseDbName } = context.naming;
    const missing = here?.role === "worktree";
    const refusal = missing && !here.usesBase && (await refusalAt(context.ctx, await readWorktreeIdentity(context.worktreePath)));
    const keep = `\`branchkit use-base\` keeps the shared ${baseDbName}.`;
    const own = here?.usesBase
      ? `This worktree uses the shared ${baseDbName}. \`branchkit new\` gives it a database of its own.`
      : `This worktree has no database of its own — ${refusal ? `${keep} It can't get its own: ${escaped(refusal.message)}` : `\`branchkit new\` creates one, ${keep}`}`;
    const none =
      databases.every((db) => db.role !== "branch") && "No branch has a database of its own yet: `branchkit new` on one makes it.";
    const nothing = found?.size === 0 && `Nothing here has "${escaped(words.join(" "))}" in its name, its description or its work.`;
    const note = found === undefined ? (missing ? own : none) : nothing;
    // `databases` stays what it says: worktrees without one are listed beside it.
    const listed = databases
      .filter((db) => db.role !== "worktree" && (found === undefined || found.has(db.name)))
      .map(({ gone: _, hadBranch: __, idle: ___, leftBehind: ____, usesBase: _____, ...db }) =>
        found === undefined ? db : { ...db, found: found.get(db.name) }
      );
    const uses = worktrees.flatMap((use) => {
      const row = databases.find(({ name }) => name === (use.database ?? worktreeRowName(use.path)));
      return row === undefined || (found !== undefined && !found.has(row.name)) ? [] : [{ ...use, about: row.about }];
    });
    print(globals, io, { databases: listed, startCopies, worktrees: uses }, note ? `${human}\n\n${note}` : human);
  });
}
