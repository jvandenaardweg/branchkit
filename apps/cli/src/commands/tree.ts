/**
 * `branchkit tree`: every database of the project under the one it came from.
 */
import { homedir } from "node:os";

import { withContext } from "../context";
import { type Globals, type Io, print, progress } from "../io";
import { renderTree } from "../output/tree-lines";
import { loadTree } from "../project-tree";

/** `tree` — every database of this project under the one it came from, and where its worktree is. */
export function runTree(globals: Globals, io: Io): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { currentDb, databases, project, server, startCopies, worktrees } = await loadTree(context);
    const human = renderTree(databases, {
      color: io.color,
      columns: io.columns,
      home: homedir(),
      naming: context.naming,
      now: Date.now(),
      project,
      server,
      startCopies,
    });
    const here = databases.find((db) => db.current);
    const { baseDbName } = context.naming;
    const missing = here === undefined ? currentDb !== null : here.role === "worktree";
    const note = here?.usesBase
      ? `This worktree uses the shared ${baseDbName}. \`branchkit new\` gives it a database of its own.`
      : `This worktree has no database of its own — \`branchkit new\` creates one, \`branchkit use-base\` keeps the shared ${baseDbName}.`;
    // `databases` stays what it says: worktrees without one are listed beside it.
    const listed = databases.filter((db) => db.role !== "worktree").map(({ usesBase: _, ...db }) => db);
    print(globals, io, { databases: listed, startCopies, worktrees }, missing ? `${human}\n\n${note}` : human);
  });
}
