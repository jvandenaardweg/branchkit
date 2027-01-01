/**
 * What a command acts on: the database this checkout uses, or the one of a branch that is named, and the refusals when there
 * is none.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, relative } from "node:path";

import { readDbMeta } from "@branchkit/core/db-meta";
import { isIgnored, writtenFile } from "@branchkit/core/env-injection";
import { RefusalError } from "@branchkit/core/errors";
import { listWorktreeDbsWithMeta } from "@branchkit/core/worktree-ops";
import { type BranchDb, type Checkout, findBranchDb, refusalAt, settleCheckout, usedDb } from "@branchkit/node/checkout";
import { findOtherUse } from "@branchkit/node/other-clones";

import { elsewhereError, OTHER_BRANCH, type Provisioned, saveSetup, worksOnBaseError } from "../actions/branch-db";
import { countingClosed } from "../actions/closed-connections";
import { assertSameDbs, readDbIds } from "../actions/same-db";
import {
  type CliContext,
  connectionCandidates,
  familyKey,
  locateRepo,
  mainBranch,
  primaryOnBase,
  type RepoPlace,
  withContext,
} from "../context";
import { otherBranchLines, otherSettings } from "../env-owner";
import type { RedirectResult } from "../env-refs";
import { confirmed, folderOf, type Globals, type Io, progress, silent } from "../io";
import { folderOfBranch, isBranch, notCheckedOut } from "../named-branch";
import { escaped, leftBehindText, otherUseText, quoted } from "../output/text";
import { railsTestNote } from "../rails";
import { newBranch } from "../words";

/** The branch that a command was given; undefined when it is about the checkout it runs in. */
interface Named {
  named?: string;
}

export interface Target extends CliContext, Named {
  /** What this checkout used when the command started. */
  checkout: Checkout;
}

/** What to call the checkout that a command is about. */
export const holderOf = ({ named }: Named): string => named ?? "this worktree";

/** A command about that same checkout, for who is where this one was typed. */
export const sameBranch = (command: string, { named }: Named): string =>
  `branchkit ${command}${named === undefined ? "" : ` ${quoted(named)}`}`;

/** What to say of each database that a deleted branch left in this worktree, while that has none of its own. */
export const leftOverLines = ({ leftOver = [] }: Checkout, target: Named = {}): string[] =>
  leftOver.map(
    ({ meta, name }) =>
      `${name} is left over from ${meta.worktreeBranch}, a branch that was deleted: \`${sameBranch("new", target)} --from ${name}\` copies it for ${target.named ?? "this branch"}, \`branchkit prune ${name}\` drops it`
  );

/** `read` of what a checkout uses. Where that is refused, a worktree can still work on the base, which the desktop app has no command for. */
export async function orUseBase<T>(read: Promise<T>, inPrimary: boolean, named: Named = {}): Promise<T> {
  try {
    return await read;
  } catch (error) {
    throw error instanceof RefusalError && !inPrimary
      ? new RefusalError(`${error.message}, or work on the base with \`${sameBranch("use-base", named)}\``, { code: error.code })
      : error;
  }
}

/** Run `fn` on what this checkout uses. `named`: the branch that it was found by. */
export async function withTarget<T>(
  globals: Globals,
  io: Io,
  fn: (target: Target) => Promise<T>,
  named: string | undefined = globals.named
): Promise<T> {
  const place = globals.place ?? (await locateRepo(folderOf(globals)));

  return withContext({ ...globals, place }, progress(io), async (context) => {
    const checkout = await orUseBase(settleCheckout(context.ctx, context.worktreePath, place.identity), context.inPrimary, { named });

    if (checkout.state === "own" && checkout.renamedFrom !== null) {
      io.err(`${checkout.dbName} is the database of ${holderOf({ named })} (its branch was renamed from ${checkout.renamedFrom})`);
    }

    if (checkout.state === "undecided") {
      for (const line of leftOverLines(checkout, { named })) {
        io.err(line);
      }
    }

    return fn({ ...context, checkout, named });
  });
}

/** What to say of the branches that have a database. */
const havingOne = (branches: string[]): string =>
  branches.length > 0 ? `Branches that have a database: ${branches.join(", ")}` : "No branch has a database yet";

/** For a branch that has no database to `verb`. `branches`: those that have one. */
export const noBranchDb = (name: string, verb: string, branches: string[]): RefusalError =>
  new RefusalError(`branch "${name}" has no database to ${verb}\n${havingOne(branches)}`, { code: "NO_DATABASE" });

/** A branch that a command was given by name. */
export interface NamedBranch {
  /** Its database, when no folder has the branch: `place` is then where the command runs. */
  alone: string | null;
  named: string;
  place: RepoPlace;
}

/**
 * The branch `name`, found from any folder: where it is checked out, else its database. The name of that database will do as
 * well. Refuses when there is neither. `makes`: the command gives a branch its database. Then one that is not there yet is no
 * typo, and what there is to say of it goes before a setup that is missing: it is what people try first. `elsewhere`: the command
 * asks before it does something to a database that another clone uses, so that one is not refused.
 */
export async function findNamed(
  globals: Globals,
  name: string,
  { elsewhere = false, makes = false }: { elsewhere?: boolean; makes?: boolean } = {}
): Promise<NamedBranch> {
  const here = globals.place ?? (await locateRepo(folderOf(globals)));

  const at = async (folder: string): Promise<NamedBranch> => {
    const place = await locateRepo(folder);

    return { alone: null, named: place.identity.branch ?? name, place };
  };

  const folder = await folderOfBranch(here, name);

  if (folder !== null) {
    return at(folder);
  }

  // Silent: what there is to say of the setup is said by the command itself, which gets a context of its own.
  const found = withContext({ ...globals, place: here }, silent, async (context) => {
    const { branch, branches, dbName, exists, isElsewhere, path } = await findBranchDb(context.ctx, context.mainWorktreeRoot, name);

    if (exists && isElsewhere && !elsewhere) {
      throw elsewhereError(dbName);
    }

    // A command that drops or replaces it can go by this name, so one that only comes close won't do.
    if (exists && branch !== null && ![branch, dbName].includes(name)) {
      throw new RefusalError(`there is no branch "${name}": ${dbName} is the database of ${branch}`, { code: "NOT_FOUND" });
    }

    if (exists) {
      // Git still lists a worktree whose folder is gone.
      return path === null || !existsSync(path) ? { alone: dbName, named: name, place: here } : at(path);
    }

    const { baseDbName } = context.naming;

    if (await isBaseName(context, name)) {
      if (name === baseDbName && (await primaryOnBase(context)) !== null) {
        return at(context.mainWorktreeRoot);
      }

      throw new RefusalError(`${name} works on the base database ${baseDbName}, and is not checked out in any folder`, {
        code: "PRIMARY_CHECKOUT",
      });
    }

    throw (await isBranch(here, name))
      ? notCheckedOut(name, "has no database, and ")
      : new RefusalError(`there is no branch "${name}"\n${havingOne(branches)}`, { code: "NOT_FOUND" });
  });

  return makes
    ? found.catch(async (error: unknown) => {
        throw (await isBranch(here, name))
          ? error
          : new RefusalError(`there is no branch "${name}" yet\n${newBranch(quoted(name))}`, { code: "NOT_FOUND" });
      })
    : found;
}

/** `globals` for the folder of the branch `name`, or without a name for the one they are about. Refuses a branch that is in no folder. */
export async function atBranch(globals: Globals, name: string | undefined, makes?: boolean): Promise<Globals & { place: RepoPlace }> {
  if (name === undefined) {
    return { ...globals, place: globals.place ?? (await locateRepo(folderOf(globals))) };
  }

  const { alone, named, place } = await findNamed(globals, name, { makes });

  if (alone !== null) {
    throw notCheckedOut(named, `has the database ${alone}, but `);
  }

  return { ...globals, named, place };
}

/**
 * {@link withTarget} in the folder of the branch `name`, from any folder; without a name in this one. A branch that has a
 * database and no folder is for `onDb`, and refused without that.
 */
export async function onBranch<T>(
  globals: Globals,
  io: Io,
  name: string | undefined,
  fn: (target: Target) => Promise<T>,
  { elsewhere, makes, onDb }: { elsewhere?: boolean; makes?: boolean; onDb?: (context: CliContext, dbName: string) => Promise<T> } = {}
): Promise<T> {
  if (name === undefined || onDb === undefined) {
    return withTarget(await atBranch(globals, name, makes), io, fn);
  }

  const { alone, named, place } = await findNamed(globals, name, { elsewhere, makes });

  return alone === null
    ? withTarget({ ...globals, place }, io, fn, named)
    : withContext({ ...globals, place }, progress(io), (context) => onDb(context, alone));
}

/**
 * What asks before something is done to the databases called `names`, as they are now, and resolves to whether to go on.
 * Refuses when one of them was replaced while the question was open; with `--yes` there is none.
 */
export async function askAbout(
  target: CliContext,
  globals: Globals,
  io: Io,
  names: string[]
): Promise<(question: string, flags?: string) => Promise<boolean>> {
  if (globals.yes) {
    return (question) => confirmed(globals, io, question);
  }

  const shown = await readDbIds(target.ctx.connector);

  return async (question, flags) => {
    const agreed = await confirmed(globals, io, question, flags);

    if (agreed) {
      await assertSameDbs(target, names, shown);
    }

    return agreed;
  };
}

/** What says yes to what another clone notices too: `--yes` alone can be from someone who does not know of that clone. */
const EVEN_IF_USED = "--yes --even-if-used";

/**
 * What to add to the question before `dbName` is `done` ("dropped"), and the flags that say yes to it, when another clone still
 * uses that database. `refuses`: nobody is asked, and nobody said that it can go there too.
 */
export async function usedElsewhere(
  { ctx, mainWorktreeRoot, naming }: CliContext,
  dbName: string,
  refuses: boolean,
  done: "dropped" | "replaced"
): Promise<{ also: string; flags?: string }> {
  const dbs = await listWorktreeDbsWithMeta(ctx.connector, naming);
  const used = otherUseText(dbName, await findOtherUse(mainWorktreeRoot, naming, dbs, dbName), homedir());

  if (used === null) {
    return { also: "" };
  }

  if (refuses) {
    throw new RefusalError(`nothing is ${done}: ${used}. Ask whether it can be ${done} there too, then pass ${EVEN_IF_USED}`, {
      code: "USED_ELSEWHERE",
    });
  }

  return { also: ` But ${used}.`, flags: EVEN_IF_USED };
}

/** Warns about those before `dbName` is dropped or replaced, also when nobody is asked. */
export async function warnLeftBehind({ ctx, naming }: CliContext, io: Io, dbName: string): Promise<void> {
  const text = leftBehindText(dbName, await readDbMeta(ctx.connector, dbName), naming.baseDbName);

  if (text !== null) {
    io.err(escaped(`warning: ${text}`));
  }
}

/** Says what `find` finds that is lost, to who still has to say yes: with `--yes` nobody reads it, and it can take a while. */
export async function sayLost(globals: Globals, io: Io, find: () => Promise<string | null>): Promise<void> {
  const text = globals.yes ? null : await find();

  if (text !== null) {
    io.err(escaped(text));
  }
}

/** This checkout's own database, for a command that can't do without: refuses to `what` when it has none. */
export async function ownDb(target: Target, what: string): Promise<string> {
  const { checkout } = target;

  if (checkout.state === "own") {
    return checkout.dbName;
  }

  // `new` is no way on where it refuses too.
  const refusal = await refusalAt(target.ctx, checkout.identity);

  if (checkout.state === "primary") {
    const { branch } = checkout.identity;
    const isMain = branch === null || branch === (await mainBranch(target));

    throw worksOnBaseError(
      target,
      branch,
      isMain ? OTHER_BRANCH : (refusal?.message ?? `\`${sameBranch("new", target)}\` gives ${branch} a database of its own`)
    );
  }

  const wayOn =
    checkout.state === "base"
      ? `: it stays on the shared ${target.naming.baseDbName}, as was chosen. \`${sameBranch("new", target)}\` would change that choice`
      : ` — \`${sameBranch("new", target)}\` creates one`;

  throw new RefusalError(
    `${holderOf(target)} has no database of its own to ${what}${refusal === null ? wayOn : `, and can't get one: ${refusal.message}`}`,
    { code: "NO_DATABASE" }
  );
}

/** The database of the branch `name` to `verb`, or without a name that of this checkout. A branch needs no folder for this. */
export async function meantDb(target: Target, name: string | undefined, verb: string): Promise<string> {
  if (name === undefined) {
    return ownDb(target, verb);
  }

  if (await isBaseName(target, name)) {
    throw new RefusalError(`${target.naming.baseDbName} is the base: you can only ${verb} the database of a branch`, {
      code: "NOT_A_BRANCH_DATABASE",
    });
  }

  const { branches, dbName, exists } = await findBranchDb(target.ctx, target.mainWorktreeRoot, name);

  if (!exists) {
    const others = branches.length > 0 ? `. Branches that have one: ${branches.join(", ")}` : "";

    throw new RefusalError(`branch "${name}" has no database to ${verb}${others}`, { code: "NO_DATABASE" });
  }

  return dbName;
}

/** Says that the env files of a checkout lead to another branch's database, not to `expected`: a line for each such database. */
export async function envWarnings(target: Target, expected: string): Promise<string[]> {
  const { here, settings } = await otherSettings(target, expected);

  return otherBranchLines(here, settings, target.named);
}

/** The command that points the env files of a checkout to `expected`, the database it uses. */
export const pointingTo = (expected: string, baseDbName: string, named: Named): string =>
  `\`${sameBranch(expected === baseDbName ? "use-base" : "new", named)}\``;

/** {@link pointingTo}, and what that does. */
export const pointBack = (expected: string, baseDbName: string, named: Named = {}): string =>
  `${pointingTo(expected, baseDbName, named)} points ${holderOf(named)} to ${expected}`;

/** The database this checkout uses. While that is undecided it refuses with the question: off a terminal the reader is an agent, which puts it to its user, if there is one. */
export async function decidedDb(target: Target, io: Io): Promise<string> {
  const { checkout, naming } = target;

  if (checkout.state !== "undecided") {
    return usedDb(checkout, naming) as string;
  }

  const options = `\`${sameBranch("new", target)}\` creates a branched database, \`${sameBranch("use-base", target)}\` keeps the shared ${naming.baseDbName}`;

  const question = `${holderOf(target)} has no database of its own${
    io.interactive
      ? ` yet: ${options}`
      : `. Ask the user which one to use: ${options}. When nobody can answer, take the branched one and say so. In Claude Code, having no AskUserQuestion tool, nor one you can load, means that nobody can. In other agents it doesn't`
  }`;

  throw new RefusalError([...(await envWarnings(target, checkout.dbName)), question].join("\n"), { code: "UNDECIDED" });
}

/** Run `fn`, which closes every connection to `dbName`, and say how many those were: many an app only connects again when it is restarted. */
export async function closingClients<T>({ ctx }: CliContext, dbName: string, io: Io, fn: () => Promise<T>): Promise<T> {
  const { closed, result } = await countingClosed(ctx.connector, dbName, fn);

  if (closed !== null) {
    io.err(`note: ${closed}`);
  }

  return result;
}

/** Say which settings were changed and which could not be. */
export function reportRedirect(result: RedirectResult, dbName: string, io: Io): void {
  for (const { file, keys } of result.changed) {
    io.err(escaped(`${file}: ${keys.join(", ")} → ${dbName}`));
  }

  for (const { file, host, key, overriddenIn, reason } of result.left) {
    const left = `note: ${key} in ${file} was left alone`;

    if (host !== undefined) {
      // For a container, which `run` doesn't reach.
      io.err(escaped(`${left}: ${reason}`));
    } else if (overriddenIn === null) {
      io.err(
        escaped(`warning: ${key} in ${file} still leads to another database (${reason}) — start the app with \`branchkit run <command>\``)
      );
    } else {
      io.err(
        escaped(
          `${left} (${reason}); ${overriddenIn} overrides it. If your app reads only ${file}, start it with \`branchkit run <command>\``
        )
      );
    }
  }
}

/** What to change in a Rails project, so that its tests stay off the database this checkout uses. */
export function reportRailsTests({ settings, worktreePath }: Target, io: Io): void {
  const note = railsTestNote(worktreePath, settings.at(worktreePath).envKey.value);

  if (note !== null) {
    io.err(escaped(`note: ${note}`));
  }
}

/** {@link reportRedirect} for a database that was made for this checkout, and a warning when a commit would take its URL along. */
export function reportMade({ worktreePath }: Target, made: Provisioned, io: Io): void {
  reportRedirect(made, made.database, io);
  const file = writtenFile(worktreePath, relative(worktreePath, made.envFile));

  if (!isIgnored(worktreePath, file)) {
    io.err(escaped(`warning: git does not ignore ${file}, which has the connection string: add it to .gitignore before you commit`));
  }
}

/** After a choice that the next commands go by: keep the `--url` it was made with, when no env file tells those where the base is. */
export async function rememberUrl(target: Target, { url }: Globals): Promise<void> {
  if (url === undefined) {
    return;
  }

  const { main } = target.settings;

  // The one of a package only when it is the same database: it is no more than a guess of what the base is.
  const inFiles = (await connectionCandidates({}, target.mainWorktreeRoot, { main, saved: null })).some(
    (found) => found.source === "dotenv" && (dirname(found.file as string) === "." || familyKey(found.url) === familyKey(url))
  );

  if (!inFiles) {
    await saveSetup(
      target,
      `no ${main.envKey.value} in the env files here leads to it, and without that the next command could not find ${target.naming.baseDbName}`
    );
  }
}

/** How to run `command` where the base is used, from a checkout that has its own database. */
export async function onTheBase(context: CliContext, command: string): Promise<string> {
  const { mainWorktreeRoot } = context;

  return (await primaryOnBase(context)) === null
    ? `\`git switch ${await mainBranch(context)}\` in ${mainWorktreeRoot}, and then \`${command}\` there`
    : `\`${command} --worktree ${quoted(mainWorktreeRoot)}\``;
}

/** Whether `name` means the base: its own name, or the main branch's. */
export async function isBaseName(context: CliContext, name: string): Promise<boolean> {
  return [context.naming.baseDbName, (await primaryOnBase(context))?.branch, await mainBranch(context)].includes(name);
}

/** Refuses a command that has to be told which branch is meant here. `say`: how to do that. */
export async function refuseUnnamed({ ctx, mainWorktreeRoot, naming }: CliContext, say: string): Promise<never> {
  const { branches } = await findBranchDb(ctx, mainWorktreeRoot, naming.baseDbName);

  throw new RefusalError(`${say}\n${havingOne(branches)}`, { code: "USAGE" });
}

/**
 * The database of the branch `name`, for a command that takes one in the primary checkout while that works on the base.
 * `words` for its refusals: what to do when the base is named (`base`), and what it does (`verb`).
 */
export async function namedBranchDb(
  context: CliContext,
  name: string,
  words: { base: string; verb: string }
): Promise<Pick<BranchDb, "dbName" | "path">> {
  const { branches, dbName, exists, path } = await findBranchDb(context.ctx, context.mainWorktreeRoot, name);

  if (exists) {
    return { dbName, path };
  }

  throw (await isBaseName(context, name))
    ? new RefusalError(`this checkout works on ${context.naming.baseDbName} itself. ${words.base}`, { code: "PRIMARY_CHECKOUT" })
    : noBranchDb(name, words.verb, branches);
}
