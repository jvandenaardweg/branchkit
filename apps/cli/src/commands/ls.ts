/**
 * `branchkit ls`, which `branchkit tree` is too: every branch of the project and its database.
 */
import { homedir } from "node:os";

import { refusalAt } from "@branchkit/node/checkout";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import { withContext } from "../context";
import { type Globals, type Io, print, progress } from "../io";
import { escaped } from "../output/text";
import { renderList } from "../output/tree-lines";
import { loadTree } from "../project-tree";

/** `ls` — the databases of this project, each under the one it came from, and where its worktree is. */
export function runLs(globals: Globals, io: Io): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { databases, project, server, startCopies, worktrees } = await loadTree(context);
    const human = renderList(databases, {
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
    const missing = here?.role === "worktree";
    const refusal = missing && !here.usesBase && (await refusalAt(context.ctx, await readWorktreeIdentity(context.worktreePath)));
    const keep = `\`branchkit use-base\` keeps the shared ${baseDbName}.`;
    const own = here?.usesBase
      ? `This worktree uses the shared ${baseDbName}. \`branchkit new\` gives it a database of its own.`
      : `This worktree has no database of its own — ${refusal ? `${keep} It can't get its own: ${escaped(refusal.message)}` : `\`branchkit new\` creates one, ${keep}`}`;
    const none =
      databases.every((db) => db.role !== "branch") && "No branch has a database of its own yet: `branchkit new` on one makes it.";
    const note = missing ? own : none;
    // `databases` stays what it says: worktrees without one are listed beside it.
    const listed = databases.filter((db) => db.role !== "worktree").map(({ gone: _, leftBehind: __, usesBase: ___, ...db }) => db);
    print(globals, io, { databases: listed, startCopies, worktrees }, note ? `${human}\n\n${note}` : human);
  });
}
