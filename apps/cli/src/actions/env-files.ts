/**
 * Which database the env files of a checkout lead to, and pointing them to another one. Nothing here asks or prints: what
 * was changed and what could not be is in the result.
 */
import { join } from "node:path";

import { envFileProblem, injectConnection } from "@branchkit/core/env-injection";
import { RefusalError } from "@branchkit/core/errors";
import { readDbMetas } from "@branchkit/core/worktree-ops";
import { recordedBranchDbs } from "@branchkit/node/worktree-link";

import { type CliContext, type EnvContext, isDerivedDb } from "../context";
import {
  envSpot,
  envSpotProblem,
  type Family,
  familyOf,
  findBeside,
  findEnvRefs,
  findVariables,
  readEnvValue,
  redirectEnvFiles,
  type RedirectResult,
} from "../env-refs";

/** What leads to another of the project's databases than the base: variables of this shell, then the env files at `root`. */
export const strays = (root: string, family: Family): Array<{ database: string; file?: string; key: string }> =>
  [...findVariables(process.env, family), ...findEnvRefs(root, family)].filter(({ database }) => database !== family.naming.baseDbName);

/**
 * The project's databases, for the settings of the checkout at `worktreePath`. Those of the primary checkout are the
 * user's own, and no copy as in a worktree: a database that only has the name of a branch database is left out there. With
 * the server at hand that is one that was not cloned by Branchkit, else one that no branch has.
 */
export async function familyAt(context: EnvContext, worktreePath = context.worktreePath): Promise<Family> {
  const { ctx, mainWorktreeRoot, naming } = context;
  const family = familyOf(context.connectionStringForDb(naming.baseDbName), naming);
  const named = worktreePath === mainWorktreeRoot ? strays(mainWorktreeRoot, family).map(({ database }) => database) : [];
  if (named.length === 0) {
    return family;
  }
  const [metas, recorded] = await Promise.all([ctx && readDbMetas(ctx.connector, named), recordedBranchDbs(mainWorktreeRoot)]);
  const known = new Set(recorded.values());
  const isOther = (name: string): boolean => {
    const meta = metas?.get(name);
    return !known.has(name) && (metas === undefined || (meta !== undefined && !isDerivedDb(meta)));
  };
  return { ...family, others: new Set(named.filter(isOther)) };
}

/** Point the other settings of a worktree's env files that lead to this project's databases at `dbName` too. `family`: when known. */
export async function redirectWorktree(
  context: EnvContext,
  dbName: string,
  worktreePath: string,
  family?: Family
): Promise<RedirectResult> {
  return redirectEnvFiles({
    database: dbName,
    family: family ?? (await familyAt(context, worktreePath)),
    injection: context.injection,
    mainWorktreeRoot: context.mainWorktreeRoot,
    worktreePath,
  });
}

/** The env file that `new` puts the connection string in, relative to `worktreePath`. In the primary checkout that is the one that has it. */
export async function envFileFor(context: EnvContext): Promise<string> {
  const { injection, mainWorktreeRoot, worktreePath } = context;
  const spot = envSpot(worktreePath, injection);
  if (worktreePath !== mainWorktreeRoot) {
    return spot.file;
  }
  const canChange = ({ file }: { file: string }): boolean => envFileProblem(worktreePath, file) === null;
  return findBeside(worktreePath, spot, await familyAt(context), canChange)?.file ?? spot.file;
}

/** Refuse a worktree whose env file can't take the URL. Before anything is cloned: another branch can track the file the setup names, or lack its folder. */
export function assertEnvWritable(context: EnvContext, worktreePath: string): void {
  const problem = envSpotProblem(worktreePath, envSpot(worktreePath, context.injection).file);
  if (problem !== null) {
    throw new RefusalError(`refusing to write the connection string: ${problem} — \`branchkit init\` picks another env file`);
  }
}

/** Point the env files of the worktree at `worktreePath` to `dbName`, which exists. `envFile`: the one written, if any. */
export async function pointWorktreeAt(
  context: CliContext,
  dbName: string,
  worktreePath: string
): Promise<RedirectResult & { envFile: string | null }> {
  assertEnvWritable(context, worktreePath);
  if (worktreePath === context.mainWorktreeRoot) {
    return pointPrimaryAt(context, dbName);
  }
  const { wroteFile } = await injectConnection(context.injection, worktreePath, context.connectionStringForDb(dbName));
  return { envFile: wroteFile ?? null, ...(await redirectWorktree(context, dbName, worktreePath)) };
}

/**
 * Point the env files of the primary checkout to `dbName`. Only the database's name changes in what is there, so that
 * going back to the base gives the user's own settings back. `envFile`: the one with the URL; null for the base, which
 * gets no line of its own.
 */
export async function pointPrimaryAt(context: EnvContext, dbName: string): Promise<RedirectResult & { envFile: string | null }> {
  const { injection, mainWorktreeRoot, naming } = context;
  const family = await familyAt(context, mainWorktreeRoot);
  const redirect = await redirectWorktree(context, dbName, mainWorktreeRoot, family);
  if (dbName === naming.baseDbName) {
    return { envFile: null, ...redirect };
  }
  const spot = envSpot(mainWorktreeRoot, injection);
  const { file, key } = spot;
  const there = findBeside(mainWorktreeRoot, spot, family, ({ database }) => database === dbName);
  if (readEnvValue(join(mainWorktreeRoot, file), key) && there?.file !== file) {
    redirect.left.push({ file, key, overriddenIn: null, reason: "it is not one of this project" });
  } else if (there === undefined) {
    await injectConnection(injection, mainWorktreeRoot, context.connectionStringForDb(dbName));
    redirect.changed.push({ file, keys: [key] });
  }
  return { envFile: join(mainWorktreeRoot, there?.file ?? file), ...redirect };
}
