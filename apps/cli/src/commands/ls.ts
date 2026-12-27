/**
 * `branchkit ls`: the project's branch databases.
 */
import { homedir } from "node:os";

import { branchNow, branchOfPrimary } from "@branchkit/core/branch-id";
import { isWorktreeCloneDbName } from "@branchkit/core/worktree-naming";
import { listCheckpoints, listWorktreeDbsWithMeta } from "@branchkit/core/worktree-ops";
import { listHolders } from "@branchkit/node/checkout";
import { askingGitOnce } from "@branchkit/node/exec-git";

import { type CliContext, withContext } from "../context";
import { type Globals, type Io, print, progress } from "../io";
import { escaped, lock, tilde } from "../output/text";
import { table } from "../output/text-width";
import { isBranchDb, listedCheckout, listedDb, onSharedBase, worktreeUses } from "../project-tree";

/** `ls` — every branch database of this project, with where it came from and its checkpoints. */
export function runLs(globals: Globals, io: Io): Promise<void> {
  const list = askingGitOnce(async (context: CliContext): Promise<void> => {
    const { mainWorktreeRoot, naming, worktreePath } = context;
    const { connector } = context.ctx;
    const [listing, checkpoints] = await Promise.all([
      listHolders(mainWorktreeRoot, naming, listWorktreeDbsWithMeta(connector, naming)),
      listCheckpoints(connector, naming),
    ]);
    const { dbs, holders, worktrees } = listing;
    const { localBranches } = listing.links;
    const checkout = await listedCheckout(worktreePath, listing);
    const currentDb = listedDb(checkout, naming);
    const uses = worktreeUses(worktrees, holders, onSharedBase(worktrees));
    // Its worktree is there, but on another branch, or it is a branch's from the primary checkout.
    const notCheckedOut = new Map(
      dbs.flatMap(({ branchDeleted, meta, name }) => {
        const isLinked = !branchDeleted && worktrees.some(({ token }) => token !== null && token === meta.worktreeToken);
        const branch = isLinked ? branchNow(meta, localBranches) : branchOfPrimary(name, meta, localBranches);
        return branch === undefined ? [] : [[name, branch]];
      })
    );
    const databases = dbs
      .filter((db) => isBranchDb(db) && isWorktreeCloneDbName(db.name, naming))
      .map((db) => ({
        branch: holders.get(db.name)?.branch ?? null,
        checkpoints: checkpoints.filter((c) => c.of === db.name).map((c) => c.name),
        clonedAt: db.meta.clonedAt ?? null,
        current: db.name === currentDb,
        from: db.meta.clonedFrom ?? null,
        name: db.name,
        pinned: Boolean(db.meta.protectedAt),
      }));
    /** Who has a database that no checkout has by its branch. */
    const holderOf = (name: string): string => {
      if (holders.has(name)) {
        return "(detached)";
      }
      return notCheckedOut.has(name) ? `${notCheckedOut.get(name)} (not checked out)` : "(no worktree)";
    };
    const rows = databases.map((db) => [
      `${db.current ? "*" : " "} ${db.name}${lock(db.pinned)}`,
      escaped(db.branch ?? holderOf(db.name)),
      db.from ?? "-",
      db.checkpoints.join(", ") || "-",
    ]);
    const without = uses.filter((use) => use.database === null);
    const human = [
      databases.length > 0
        ? table([["  NAME", "BRANCH", "FROM", "CHECKPOINTS"], ...rows])
        : "no branch databases yet — run `branchkit new` on a branch",
      ...(without.length > 0
        ? [
            `\nWorktrees without a database of their own (on ${naming.baseDbName}):`,
            table(
              without.map((use) => [
                `  ${escaped(use.branch ?? "(detached)")}`,
                use.usesBase ? "uses base" : "not chosen yet",
                escaped(tilde(use.path, homedir())),
              ])
            ),
          ]
        : []),
    ].join("\n");
    print(globals, io, { databases, worktrees: uses }, human);
  });
  return withContext(globals, progress(io), list);
}
