/**
 * What an action of the interactive view does. The work itself is in ../actions, as for the commands.
 */
import { homedir } from "node:os";

import { RefusalError } from "@branchkit/core/errors";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { slugifyCheckpointName } from "@branchkit/core/worktree-naming";
import {
  backupBase,
  dropBackupDb,
  dropCheckpoint,
  refreshSnapshot,
  restoreBackupDb,
  restoreCheckpoint,
  saveCheckpoint,
  setWorktreeDbProtected,
} from "@branchkit/core/worktree-ops";
import { type Checkout, settleCheckout } from "@branchkit/node/checkout";

import { assertStillOn, chooseBase, createBranchDb, dropBranchDb, resetBranchDb } from "../actions/branch-db";
import { pointWorktreeAt } from "../actions/env-files";
import { promoteBranchDb } from "../actions/promote";
import type { CliContext } from "../context";
import type { RedirectResult } from "../env-refs";
import { escaped, tilde } from "../output/text";
import { isCheckpoint, type LoadedTree, rowLabel, type TreeDb, worktreeOf } from "../project-tree";
import type { Terminal } from "../terminal";
import type { ActionId } from "./actions";

/** Whether the checkout this view was opened in is still on the branch that `tree` was read for. */
const isStillHere = ({ dbName, identity }: Checkout, tree: LoadedTree): boolean =>
  dbName === null ? identity.branch === tree.branchWithoutDb : dbName === tree.currentDb;

/** The id Postgres gave each database on the server: another one with the same name has another id. */
export type DbIds = ReadonlyMap<string, string>;

export async function readDbIds(connector: PgConnector): Promise<DbIds> {
  const { rows } = await connector.withClient("postgres", (client) =>
    client.query<{ id: string; name: string }>("SELECT datname AS name, oid::text AS id FROM pg_database")
  );
  return new Map(rows.map(({ id, name }) => [name, id]));
}

/** Refuses when one of `names` is not the database any more that it was in `shown`: what was on screen, and agreed to, was about that one. */
export async function assertSameDbs({ ctx }: CliContext, names: string[], shown: DbIds): Promise<void> {
  const now = await readDbIds(ctx.connector);
  const changed = names.find((name) => shown.has(name) && now.get(name) !== shown.get(name));
  if (changed !== undefined) {
    throw new RefusalError(`${changed} was dropped or replaced meanwhile — nothing done`);
  }
}

/** What a key does here; for the others the view has pages of its own. */
export type Executed = Exclude<ActionId, "diff" | "install-tools">;

/** Run one action against the selected database; returns the line to show when it succeeds. */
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
  const envNote = (file: string): string => ` — ${context.injection.key} written to ${escaped(tilde(file, home))}`;
  const leftNote = ({ left }: RedirectResult): string =>
    left.length === 0 ? "" : ` — ${left.map((entry) => entry.key).join(", ")} could not be changed: start the app with \`branchkit run\``;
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
      return `wrote ${context.injection.key} to ${escaped(tilde(result.envFile, home))}${leftNote(result)}`;
    }
    case "use-base": {
      const kept = leftNote(await chooseBase(context, await settleCheckout(ctx, worktreeOf(db))));
      return `${rowLabel(db)} now uses the shared ${context.naming.baseDbName}${kept}`;
    }
    case "new":
    case "fork": {
      const checkout = await settleCheckout(ctx, db.role === "worktree" ? worktreeOf(db) : context.worktreePath);
      if (db.role !== "worktree" && !isStillHere(checkout, tree)) {
        throw new RefusalError(`${tilde(context.worktreePath, home)} is on another branch now — nothing done`);
      }
      const result = await createBranchDb(context, checkout, { from: action === "fork" ? db.name : undefined });
      const hookNote = result.needsHook ? " — `branchkit hook install` has the env file follow when you switch branches" : "";
      return `${result.database} ready${envNote(result.envFile)}${leftNote(result)}${hookNote}`;
    }
    case "checkpoint": {
      await saveCheckpoint(ctx, db.name, input);
      return `saved checkpoint "${slugifyCheckpointName(input)}" of ${db.name}`;
    }
    case "reset": {
      const result = await resetBranchDb(context, db.name, worktreeOf(db));
      return `${result.database} reset${envNote(result.envFile)}${leftNote(result)}`;
    }
    case "promote": {
      const backup = await promoteBranchDb(context, db.name, worktreeOf(db));
      return `promoted ${db.name} into ${context.naming.baseDbName}${backup === null ? "" : ` — the old one is kept as ${backup}`}`;
    }
    case "restore":
      if (isCheckpoint(db)) {
        await restoreCheckpoint(ctx, db.from, db.checkpoint);
        return `rolled ${db.from} back to checkpoint "${db.checkpoint}"`;
      }
      await restoreBackupDb(ctx, db.name, context.mainWorktreeRoot);
      return `restored ${db.name} over ${context.naming.baseDbName}`;
    case "refresh":
      await refreshSnapshot(ctx);
      return `refreshed ${db.name} from ${context.naming.baseDbName}`;
    case "backup":
      return `backed up to ${await backupBase(ctx)}`;
    case "pin":
      await setWorktreeDbProtected(ctx.connector, context.naming, db.name, !db.pinned);
      return `${db.pinned ? "unpinned" : "pinned"} ${db.name}`;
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
