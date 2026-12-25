/**
 * `branchkit ls`: the project's branch databases.
 */
import { homedir } from "node:os";

import { branchNow, branchOfPrimary } from "@branchkit/core/branch-id";
import { assignWorktreeDbs, linkContextOf } from "@branchkit/core/worktree-link";
import { isWorktreeCloneDbName } from "@branchkit/core/worktree-naming";
import { listCheckpoints, listWorktreeDbsWithMeta } from "@branchkit/core/worktree-ops";
import { listLocalBranches, listWorktreesWithTokens } from "@branchkit/node/worktree-link";
import { seenFromClone } from "@branchkit/node/worktree-records";

import { withContext } from "../context";
import { type Globals, type Io, print, progress } from "../io";
import { escaped, lock, tilde } from "../output/text";
import { table } from "../output/text-width";
import { isBranchDb, listedCheckout, listedDb, onSharedBase, worktreeUses } from "../project-tree";

/** `ls` — every branch database of this project, with where it came from and its checkpoints. */
export function runLs(globals: Globals, io: Io): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const [listed, checkpoints, worktrees, localBranches] = await Promise.all([
      listWorktreeDbsWithMeta(context.ctx.connector, context.naming),
      listCheckpoints(context.ctx.connector, context.naming),
      listWorktreesWithTokens(context.mainWorktreeRoot),
      listLocalBranches(context.mainWorktreeRoot),
    ]);
    const { naming, worktreePath } = context;
    const dbs = await seenFromClone(listed, context.mainWorktreeRoot);
    const checkout = await listedCheckout(worktreePath, { dbs, links: linkContextOf(worktrees, localBranches), naming });
    const currentDb = listedDb(checkout, naming);
    const assigned = assignWorktreeDbs(worktrees, dbs, context.naming, localBranches);
    const uses = worktreeUses(worktrees, assigned, onSharedBase(worktrees));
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
        branch: assigned.get(db.name)?.branch ?? null,
        checkpoints: checkpoints.filter((c) => c.of === db.name).map((c) => c.name),
        clonedAt: db.meta.clonedAt ?? null,
        current: db.name === currentDb,
        from: db.meta.clonedFrom ?? null,
        name: db.name,
        pinned: Boolean(db.meta.protectedAt),
      }));
    /** Who has a database that no checkout has by its branch. */
    const holderOf = (name: string): string => {
      if (assigned.has(name)) {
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
            `\nWorktrees without a database of their own (on ${context.naming.baseDbName}):`,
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
}
