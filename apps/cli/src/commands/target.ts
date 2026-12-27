/**
 * What a command acts on: the database this checkout uses, or the one of a branch that is named, and the refusals when there
 * is none.
 */
import { dirname, relative } from "node:path";

import { readDbMeta } from "@branchkit/core/db-meta";
import { isIgnored, writtenFile } from "@branchkit/core/env-injection";
import { RefusalError } from "@branchkit/core/errors";
import { type BranchDb, type Checkout, findBranchDb, refusalAt, settleCheckout, usedDb } from "@branchkit/node/checkout";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import { OTHER_BRANCH, type Provisioned, saveSetup, worksOnBaseError } from "../actions/branch-db";
import { countingClosed } from "../actions/closed-connections";
import { assertSameDbs, readDbIds } from "../actions/same-db";
import { type CliContext, connectionCandidates, familyKey, locateRepo, mainBranch, withContext } from "../context";
import { otherBranchLines, otherSettings } from "../env-owner";
import type { RedirectResult } from "../env-refs";
import { confirmed, folderOf, type Globals, type Io, progress } from "../io";
import { escaped, leftBehindText, quoted } from "../output/text";

export interface Target extends CliContext {
  /** What this checkout used when the command started. */
  checkout: Checkout;
}

/** What to say of each database that a deleted branch left in this worktree, while that has none of its own. */
export const leftOverLines = ({ leftOver = [] }: Checkout): string[] =>
  leftOver.map(
    ({ meta, name }) =>
      `${name} is left over from ${meta.worktreeBranch}, a branch that was deleted: \`branchkit new --from ${name}\` copies it for this branch, \`branchkit prune ${name}\` drops it`
  );

/** `read` of what a checkout uses. Where that is refused, a worktree can still work on the base, which the desktop app has no command for. */
export async function orUseBase<T>(read: Promise<T>, inPrimary: boolean): Promise<T> {
  try {
    return await read;
  } catch (error) {
    throw error instanceof RefusalError && !inPrimary
      ? new RefusalError(`${error.message}, or work on the base with \`branchkit use-base\``, { code: error.code })
      : error;
  }
}

/** Run `fn` on what this checkout uses. */
export async function withTarget<T>(globals: Globals, io: Io, fn: (target: Target) => Promise<T>): Promise<T> {
  const place = globals.place ?? (await locateRepo(folderOf(globals)));
  return withContext({ ...globals, place }, progress(io), async (context) => {
    const checkout = await orUseBase(settleCheckout(context.ctx, context.worktreePath, place.identity), context.inPrimary);
    if (checkout.state === "own" && checkout.renamedFrom !== null) {
      io.err(`${checkout.dbName} is this worktree's database (its branch was renamed from ${checkout.renamedFrom})`);
    }
    if (checkout.state === "undecided") {
      for (const line of leftOverLines(checkout)) {
        io.err(line);
      }
    }
    return fn({ ...context, checkout });
  });
}

/**
 * What asks before something is done to the databases called `names`, as they are now, and resolves to whether to go on.
 * Refuses when one of them was replaced while the question was open; with `--yes` there is none.
 */
export async function askAbout(target: Target, globals: Globals, io: Io, names: string[]): Promise<(question: string) => Promise<boolean>> {
  if (globals.yes) {
    return (question) => confirmed(globals, io, question);
  }
  const shown = await readDbIds(target.ctx.connector);
  return async (question) => {
    const agreed = await confirmed(globals, io, question);
    if (agreed) {
      await assertSameDbs(target, names, shown);
    }
    return agreed;
  };
}

/** Warns about those before `dbName` is dropped or replaced, also when nobody is asked. */
export async function warnLeftBehind({ ctx, naming }: Target, io: Io, dbName: string): Promise<void> {
  const text = leftBehindText(dbName, await readDbMeta(ctx.connector, dbName), naming.baseDbName);
  if (text !== null) {
    io.err(escaped(`warning: ${text}`));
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
      isMain ? OTHER_BRANCH : (refusal?.message ?? `\`branchkit new\` gives ${branch} a database of its own`)
    );
  }
  const wayOn =
    checkout.state === "base"
      ? `: it stays on the shared ${target.naming.baseDbName}, as was chosen. \`branchkit new\` would change that choice`
      : " — `branchkit new` creates one";
  throw new RefusalError(
    `this worktree has no database of its own to ${what}${refusal === null ? wayOn : `, and can't get one: ${refusal.message}`}`,
    { code: "NO_DATABASE" }
  );
}

/** Says that this worktree's env files lead to another branch's database, not to `expected`: a line for each such database. */
export async function envWarnings(context: CliContext, expected: string): Promise<string[]> {
  const { here, settings } = await otherSettings(context, expected);
  return otherBranchLines(here, settings);
}

/** The command that points this worktree's env files to `expected`, the database it uses. */
export const pointBack = (expected: string, baseDbName: string): string =>
  `\`branchkit ${expected === baseDbName ? "use-base" : "new"}\` points this worktree to ${expected}`;

/** The database this checkout uses. While that is undecided it refuses with the question: off a terminal the reader is an agent, which puts it to its user, if there is one. */
export async function decidedDb(target: Target, io: Io): Promise<string> {
  const { checkout, naming } = target;
  if (checkout.state !== "undecided") {
    return usedDb(checkout, naming) as string;
  }
  const options = `\`branchkit new\` creates a branched database, \`branchkit use-base\` keeps the shared ${naming.baseDbName}`;
  const question = `this worktree has no database of its own${
    io.interactive
      ? ` yet: ${options}`
      : `. Ask the user which one to use: ${options}. When nobody can answer, take the branched one and say so. In Claude Code, having no AskUserQuestion tool, nor one you can load, means that nobody can. In other agents it doesn't`
  }`;
  throw new RefusalError([...(await envWarnings(target, checkout.dbName)), question].join("\n"), { code: "UNDECIDED" });
}

/** Run `fn`, which closes every connection to `dbName`, and say how many those were: many an app only connects again when it is restarted. */
export async function closingClients<T>({ ctx }: Target, dbName: string, io: Io, fn: () => Promise<T>): Promise<T> {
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
  for (const { file, key, overriddenIn, reason } of result.left) {
    const line =
      overriddenIn === null
        ? `warning: ${key} in ${file} still leads to another database (${reason}) — start the app with \`branchkit run -- <command>\``
        : `note: ${key} in ${file} was left alone (${reason}); ${overriddenIn} overrides it. If your app reads only ${file}, start it with \`branchkit run -- <command>\``;
    io.err(escaped(line));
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

/** What the primary checkout is on while that works on the base; null when its branch has a database of its own. */
export async function primaryOnBase({ mainWorktreeRoot }: CliContext): Promise<{ branch: string | null } | null> {
  const { branch, worksOnBase } = await readWorktreeIdentity(mainWorktreeRoot);
  return worksOnBase ? { branch } : null;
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

/**
 * The database of the branch `name`, for a command that takes one in the primary checkout while that works on the base.
 * `words` for its refusals: what to do when no branch is named (`none`) or the base is (`base`), and what it does (`verb`).
 */
export async function namedBranchDb(
  context: CliContext,
  name: string | undefined,
  words: { base: string; none: string; verb: string }
): Promise<Pick<BranchDb, "dbName" | "path">> {
  const { branches, dbName, exists, path } = await findBranchDb(context.ctx, context.mainWorktreeRoot, name ?? context.naming.baseDbName);
  const others = branches.length > 0 ? `Branches that have a database: ${branches.join(", ")}` : "No branch has a database yet";
  if (name === undefined) {
    throw new RefusalError(`${words.none}\n${others}`, { code: "USAGE" });
  }
  if (exists) {
    return { dbName, path };
  }
  throw (await isBaseName(context, name))
    ? new RefusalError(`this checkout works on ${context.naming.baseDbName} itself. ${words.base}`, { code: "PRIMARY_CHECKOUT" })
    : new RefusalError(`branch "${name}" has no database to ${words.verb}\n${others}`, { code: "NO_DATABASE" });
}
