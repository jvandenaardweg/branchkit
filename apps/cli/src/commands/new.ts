/**
 * `branchkit new`: a database for this checkout.
 */
import { homedir } from "node:os";

import { messageOf, RefusalError } from "@branchkit/core/errors";
import { findBranchDb } from "@branchkit/node/checkout";

import { createBranchDb } from "../actions/branch-db";
import type { CliContext } from "../context";
import { HOOK_HINT, installHook } from "../git-hook";
import { type Globals, type Io, print } from "../io";
import { escaped, formatAge, tilde } from "../output/text";
import { closingClients, rememberUrl, reportMade, withTarget } from "./target";

/** The database `--from <branch>` forks. Refuses a branch without a database, saying which branches have one. */
async function branchDbName(context: CliContext, branch: string, own: string | null): Promise<string> {
  const { branches, dbName, exists, isPrimary } = await findBranchDb(context.ctx, context.mainWorktreeRoot, branch, own);
  if (exists) {
    return dbName;
  }
  const { baseDbName } = context.naming;
  if (isPrimary) {
    throw new RefusalError(
      `${branch} is the primary checkout's branch, which works on the base database ${baseDbName} — plain \`branchkit new\` clones the base`
    );
  }
  // Not the worktree's own: a database is not forked into itself.
  throw new RefusalError(
    `branch "${branch}" has no database to fork\n${
      branches.length > 0 ? `Branches that have one: ${branches.join(", ")}` : "No branch has one yet"
    }. Plain \`branchkit new\` clones the base, ${baseDbName}`
  );
}

/** After the first `new` of a branch in the primary checkout: have git change the env file as well on the next switch. */
async function offerHook({ mainWorktreeRoot }: CliContext, io: Io): Promise<void> {
  const isWanted =
    io.interactive &&
    (await io.confirm(
      "The env file does not follow yet when you switch branches.",
      "Add a git hook that points it to the right database?"
    ));
  // The database is there, whatever comes of this.
  io.err(isWanted ? await installHook(mainWorktreeRoot).catch(messageOf) : HOOK_HINT);
}

/**
 * `new` — give this worktree its database (idempotent) and write its URL into the
 * env file. `--from <branch>` forks another branch's database instead of the snapshot;
 * `--fresh` rebuilds the snapshot in full first, where a clone copies only base's changed rows into it.
 */
export function runNew(globals: Globals, io: Io, opts: { fresh?: boolean; from?: string }): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const { checkout, injection, naming } = target;
    if (opts.from !== undefined && opts.fresh) {
      throw new RefusalError("--fresh refreshes the snapshot, which --from does not clone — pass one or the other");
    }
    const from = opts.from === undefined ? undefined : await branchDbName(target, opts.from, checkout.dbName);
    const create = (): ReturnType<typeof createBranchDb> => createBranchDb(target, checkout, { fresh: opts.fresh, from });
    const { existing, needsHook, snapshot, ...made } = await (from === undefined ? create() : closingClients(target, from, io, create));
    reportMade(target, made, io);
    rememberUrl(target, globals);
    const { key } = injection;
    const taken = snapshot?.snapshotAt ? ` as of ${formatAge(snapshot.snapshotAt, Date.now())}` : "";
    const file = escaped(tilde(made.envFile, homedir()));
    const human = existing
      ? [
          `${made.database} is already there${existing.clonedAt ? ` (created ${formatAge(existing.clonedAt, Date.now())})` : ""}`,
          `  ${key} in ${file} points to it`,
        ]
      : [
          `created ${made.database}`,
          `  a copy of ${from ?? `${naming.baseDbName}${taken}`}`,
          `  ${key} written to ${file}`,
          "  Restart your app, or start it with: branchkit run -- <command>",
        ];
    print(globals, io, { ...made, created: !existing, from: from ?? null, snapshot }, human.join("\n"));
    if (needsHook) {
      await offerHook(target, io);
    }
  });
}
