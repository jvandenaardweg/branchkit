/**
 * What an action of the interactive view does. The work itself is in ../actions, as for the commands.
 */
import { homedir } from "node:os";

import { RefusalError } from "@branchkit/core/errors";
import { slugifyCheckpointName } from "@branchkit/core/worktree-naming";
import {
  backupBase,
  dropBackupDb,
  dropCheckpoint,
  restoreCheckpoint,
  saveCheckpoint,
  setWorktreeDbAbout,
  setWorktreeDbProtected,
} from "@branchkit/core/worktree-ops";
import { type Checkout, settleCheckout } from "@branchkit/node/checkout";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import { assertStillOn, chooseBase, createBranchDb, dropBranchDb, onBaseAnyhow, resetBranchDb } from "../actions/branch-db";
import { countingClosed } from "../actions/closed-connections";
import { pointWorktreeAt } from "../actions/env-files";
import { promoteBranchDb, restoreBackup } from "../actions/promote";
import type { CliContext } from "../context";
import type { RedirectResult } from "../env-refs";
import { describedText, escaped, tilde } from "../output/text";
import { isCheckpoint, type LoadedTree, rowLabel, type TreeDb, worktreeOf } from "../project-tree";
import type { Terminal } from "../terminal";
import type { ActionId } from "./actions";
import { command, writePlanned } from "./plans";

/** Whether the checkout this view was opened in is still on the branch that `tree` was read for. */
const isStillHere = ({ dbName, identity }: Checkout, tree: LoadedTree): boolean =>
  dbName === null ? identity.branch === tree.branchWithoutDb : dbName === tree.currentDb;

/** What is done here; a comparison is a page of the view. */
export type Executed = Exclude<ActionId, "diff">;

/** What to say of the settings that stayed as they were. One for a container has no advice: `run` doesn't reach an app there. */
function leftNote({ left }: RedirectResult): string {
  const inContainers = left
    .filter(({ host }) => host !== undefined)
    .map(({ key, reason }) => ` — ${key} was left alone: ${escaped(reason)}`);

  const keys = left.flatMap(({ host, key }) => (host === undefined ? [key] : []));
  const unchanged = keys.length === 0 ? "" : ` — ${keys.join(", ")} could not be changed: start the app with \`branchkit run\``;

  return `${unchanged}${inContainers.join("")}`;
}

/** Run one action against the selected database; returns the line to show when it succeeds. `input`: a checkpoint's name, a description, or the plan that was shown. */
export async function execute(
  action: Executed,
  db: TreeDb,
  context: CliContext,
  tree: LoadedTree,
  terminal: Terminal,
  input: string
): Promise<string> {
  const { ctx } = context;
  const home = homedir();
  const keyAt = (path: string): string => context.settings.at(path).envKey.value;
  const envNote = (path: string, file: string): string => ` — ${keyAt(path)} written to ${escaped(tilde(file, home))}`;

  // A worktree's row is no database: what it copies or writes is the base it shares.
  const worksOn = db.role === "worktree" ? context.naming.baseDbName : db.name;

  switch (action) {
    case "copy": {
      const how = await terminal.copy(context.connectionStringForDb(worksOn));

      return `copied the connection string of ${worksOn}${how === "terminal" ? " (through the terminal)" : ""}`;
    }
    case "env": {
      if (db.role === "branch") {
        await assertStillOn(context, worktreeOf(db), db.name);
      }

      const result = await pointWorktreeAt(context, worksOn, worktreeOf(db));

      return `wrote ${keyAt(worktreeOf(db))} to ${escaped(tilde(result.envFile, home))}${leftNote(result)}`;
    }
    case "use-base": {
      const path = worktreeOf(db);
      const checkout = await settleCheckout(ctx, path, onBaseAnyhow(await readWorktreeIdentity(path)));
      const kept = leftNote(await chooseBase(context, checkout));

      return `${rowLabel(db)} now uses the shared ${context.naming.baseDbName}${kept}`;
    }
    case "new":
    case "fork": {
      const checkout = await settleCheckout(ctx, db.role === "worktree" ? worktreeOf(db) : context.worktreePath);

      if (db.role !== "worktree" && !isStillHere(checkout, tree)) {
        throw new RefusalError(`${tilde(context.worktreePath, home)} is on another branch now — nothing done`, {
          code: "CHANGED_MEANWHILE",
        });
      }

      const result = await createBranchDb(context, checkout, { from: action === "fork" ? db.name : undefined });
      const hookNote = result.needsHook ? " — `branchkit hook install` has the env file follow when you switch branches" : "";

      return `${result.database} ready${envNote(checkout.identity.path, result.envFile)}${leftNote(result)}${hookNote}`;
    }
    case "checkpoint": {
      await saveCheckpoint(ctx, db.name, input);

      return `saved checkpoint "${slugifyCheckpointName(input)}" of ${db.name}`;
    }
    case "reset": {
      const { closed, result } = await countingClosed(ctx.connector, db.name, () => resetBranchDb(context, db.name, worktreeOf(db)));

      return `${result.database} reset${envNote(worktreeOf(db), result.envFile)}${leftNote(result)}${closed === null ? "" : ` — ${closed}`}`;
    }
    case "promote": {
      const backup = await promoteBranchDb(context, db.name, worktreeOf(db));

      return `promoted ${db.name} into ${context.naming.baseDbName}${backup === null ? "" : ` — the old one is kept as ${backup}, and \`${command("undo", db)}\` puts it back`}`;
    }
    case "merge":
    case "sync":
      return writePlanned(action, db, context, input);
    case "restore":
      if (isCheckpoint(db)) {
        await restoreCheckpoint(ctx, db.from, db.checkpoint);

        return `rolled ${db.from} back to checkpoint "${db.checkpoint}"`;
      }

      await restoreBackup(context, db.name);

      return `restored ${db.name} over ${context.naming.baseDbName}`;
    case "backup":
      return `backed up to ${await backupBase(ctx)}`;
    case "describe":
      return describedText(db.name, await setWorktreeDbAbout(ctx.connector, context.naming, db.name, input));
    case "pin":
      await setWorktreeDbProtected(ctx.connector, context.naming, db.name, !db.pinned);

      return `${db.pinned ? "unprotected" : "protected"} ${db.name}`;
    case "drop":
      if (isCheckpoint(db)) {
        await dropCheckpoint(ctx, db.from, db.checkpoint);
      } else if (db.role === "backup") {
        await dropBackupDb(ctx, db.name);
      } else {
        await dropBranchDb(context, db.name);
      }

      return `dropped ${db.checkpoint ? `checkpoint "${db.checkpoint}"` : db.name}`;
    // no default
  }
}
