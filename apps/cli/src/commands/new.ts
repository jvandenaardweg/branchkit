/**
 * `branchkit new`: a database for this checkout, or for the branch that is named.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";

import { messageOf, RefusalError } from "@branchkit/core/errors";
import { cleanDescription, setWorktreeDbAbout } from "@branchkit/core/worktree-ops";
import { findBranchDb } from "@branchkit/node/checkout";

import { createBranchDb } from "../actions/branch-db";
import { DAYS_KEPT, type Swept, sweepLeftOver } from "../actions/left-over";
import type { CliContext } from "../context";
import { HOOK_HINT, installHook } from "../git-hook";
import { type Globals, type Io, print } from "../io";
import { escaped, formatAge, plural, tilde } from "../output/text";
import { closingClients, onBranch, rememberUrl, reportMade, reportRailsTests, type Target } from "./target";

/** The database `--from <branch>` forks. Refuses a branch without a database, saying which branches have one. */
async function branchDbName(context: CliContext, branch: string, own: string | null): Promise<string> {
  const { branches, dbName, exists, isPrimary } = await findBranchDb(context.ctx, context.mainWorktreeRoot, branch, own);

  if (exists) {
    return dbName;
  }

  const { baseDbName } = context.naming;

  if (isPrimary) {
    throw new RefusalError(
      `${branch} is the primary checkout's branch, which works on the base database ${baseDbName} — plain \`branchkit new\` clones the base`,
      { code: "PRIMARY_CHECKOUT" }
    );
  }

  // Not the worktree's own: a database is not forked into itself.
  throw new RefusalError(
    `branch "${branch}" has no database to fork\n${
      branches.length > 0 ? `Branches that have one: ${branches.join(", ")}` : "No branch has one yet"
    }. Plain \`branchkit new\` clones the base, ${baseDbName}`,
    { code: "NO_DATABASE" }
  );
}

/** After the first `new` of a branch in the primary checkout: have git change the env file as well on the next switch. */
async function offerHook({ mainWorktreeRoot }: CliContext, io: Io, dbName: string): Promise<void> {
  const isWanted =
    io.interactive &&
    (await io.confirm(
      `When you switch branches, this folder keeps using ${dbName}, also on the main branch.`,
      "Add a git hook that switches the database along?",
      undefined,
      true
    ));

  // The database is there, whatever comes of this.
  io.err(isWanted ? await installHook(mainWorktreeRoot).catch(messageOf) : HOOK_HINT);
}

/** What to say of the left-over databases. */
function sweptLines({ dropped, failed, leftOver, noticed, unpruned }: Swept, { settings, settingsFile }: CliContext): string[] {
  const staying = leftOver.filter(({ dropsAt }) => dropsAt === null).length;
  const [their, them] = staying === 1 ? ["its", "it"] : ["their", "them"];

  // Without a saved setup there is nothing for `config` to keep it in.
  const turnOn = existsSync(settingsFile)
    ? "`branchkit config set auto-prune on`"
    : "`branchkit init` and then `branchkit config set auto-prune on`";

  return [
    ...dropped.map(
      ({ checkpoints, name }) =>
        `dropped ${name}${checkpoints.length === 0 ? "" : ` with its ${plural(checkpoints.length, "checkpoint")}`}: its worktree or branch has been gone for ${DAYS_KEPT} days`
    ),
    ...noticed.map(
      (name) =>
        `the worktree or branch of ${name} is gone, so \`branchkit new\` drops it after ${DAYS_KEPT} days. To keep it: \`branchkit protect ${name}\``
    ),
    ...unpruned.map(({ message, name }) => `${name} is not dropped: ${message}`),
    ...failed.map(({ error, name }) => `could not clean up ${name}: ${error}`),
    ...(staying === 0
      ? []
      : [
          `${plural(staying, "database")} left over: ${their} worktree or branch is gone. \`branchkit prune\` shows and drops ${them}${
            settings.saved?.autoPrune === undefined ? `. To have \`branchkit new\` do that after ${DAYS_KEPT} days, run ${turnOn}` : ""
          }`,
        ]),
  ].map((line) => escaped(`note: ${line}`));
}

/** Look after the left-over databases. The database that was asked for is there, whatever comes of this. */
async function sweep(context: CliContext, io: Io): Promise<Pick<Swept, "dropped" | "leftOver">> {
  try {
    const swept = await sweepLeftOver(context);

    for (const line of sweptLines(swept, context)) {
      io.err(line);
    }

    return { dropped: swept.dropped, leftOver: swept.leftOver };
  } catch (error) {
    io.err(escaped(`note: could not look for left-over databases: ${messageOf(error)}`));

    return { dropped: [], leftOver: [] };
  }
}

/**
 * `new` — give this worktree its database (idempotent) and write its URL into the
 * env file. `--from <branch>` forks another branch's database instead of the snapshot;
 * `--fresh` rebuilds the snapshot in full first, where a clone copies only base's changed rows into it.
 * `--about` records what it is for, also when it is there already.
 */
export function runNew(
  globals: Globals,
  io: Io,
  name: string | undefined,
  opts: { about?: string; fresh?: boolean; from?: string }
): Promise<void> {
  const make = async (target: Target): Promise<void> => {
    const { checkout, naming, settings, worktreePath } = target;

    if (opts.from !== undefined && opts.fresh) {
      throw new RefusalError("--fresh refreshes the snapshot, which --from does not clone — pass one or the other", { code: "USAGE" });
    }

    if (opts.about !== undefined) {
      // Before anything is made: it refuses a text that is too long.
      cleanDescription(opts.about);
    }

    const from = opts.from === undefined ? undefined : await branchDbName(target, opts.from, checkout.dbName);
    const create = (): ReturnType<typeof createBranchDb> => createBranchDb(target, checkout, { fresh: opts.fresh, from });
    const { existing, needsHook, snapshot, ...made } = await (from === undefined ? create() : closingClients(target, from, io, create));
    const description = opts.about === undefined ? null : await setWorktreeDbAbout(target.ctx.connector, naming, made.database, opts.about);

    reportMade(target, made, io);
    reportRailsTests(target, io);
    await rememberUrl(target, globals);
    const key = settings.at(worktreePath).envKey.value;
    const taken = snapshot?.snapshotAt ? ` as of ${formatAge(snapshot.snapshotAt, Date.now())}` : "";
    const file = escaped(tilde(made.envFile, homedir()));
    const described = description === null ? [] : [`  described as "${escaped(description)}"`];

    const human = existing
      ? [
          `${made.database} is already there${existing.clonedAt ? ` (created ${formatAge(existing.clonedAt, Date.now())})` : ""}`,
          ...described,
          `  ${key} in ${file} points to it`,
        ]
      : [
          `created ${made.database}`,
          ...described,
          `  a copy of ${from ?? `${naming.baseDbName}${taken}`}`,
          `  ${key} written to ${file}`,
          "  Restart your app, or start it with: branchkit run <command>",
        ];

    const { dropped, leftOver } = await sweep(target, io);

    print(globals, io, { ...made, created: !existing, description, dropped, from: from ?? null, leftOver, snapshot }, human.join("\n"));

    if (needsHook) {
      await offerHook(target, io, made.database);
    }
  };

  return onBranch(globals, io, name, make, { makes: true });
}
