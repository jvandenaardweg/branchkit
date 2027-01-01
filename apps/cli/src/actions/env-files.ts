/**
 * Which database the env files of a checkout lead to, and pointing them to another one. Nothing here asks or prints: what
 * was changed and what could not be is in the result.
 */
import { join } from "node:path";

import { envFileProblem, injectConnection, isIgnored, writtenFile } from "@branchkit/core/env-injection";
import { RefusalError } from "@branchkit/core/errors";
import { dbNameFromConnectionString } from "@branchkit/core/worktree-naming";
import { readDbMetas } from "@branchkit/core/worktree-ops";
import { recordedBranchDbs } from "@branchkit/node/worktree-link";

import { type CliContext, type EnvContext, isDerivedDb } from "../context";
import {
  envFor,
  type EnvRef,
  envSpot,
  envSpotProblem,
  familyOf,
  findBeside,
  findEnvRefs,
  findVariables,
  isForContainer,
  lookForEnvFiles,
  type LookedAt,
  onlyForTests,
  readEnvValue,
  redirectEnvFiles,
  scanEnvFiles,
  type RedirectResult,
  type RunEnv,
  spotDatabase,
} from "../env-refs";
import { type EnvSettings, injectionFor, SETTINGS_FILENAME } from "../settings";

/** How the checkout at `worktreePath` gets its connection string. */
const injectionAt = ({ settings }: EnvContext, worktreePath: string): EnvSettings => settings.at(worktreePath).injection;

/** What leads to another of the project's databases than the base: variables of this shell, then `refs`, the settings of env files. */
const offBase = (family: LookedAt, refs: EnvRef[]): Array<{ database: string; file?: string; key: string }> =>
  [...findVariables(process.env, family), ...refs].filter(({ database }) => database !== family.naming.baseDbName);

/** That for the env files at `root`. */
export const strays = (root: string, family: LookedAt): ReturnType<typeof offBase> => offBase(family, findEnvRefs(root, family));

/**
 * Those of `names` that only have the name of a branch database: the user's own, such as a test database. With the server
 * at hand that is one that was not cloned by Branchkit, else one that no branch has. One that is not on the server can be a
 * branch database that was dropped. Not when it is in `elsewhere`: a test run still makes it (see {@link onlyForTests}), or
 * only a setting for a container names it, whose server can be another one.
 */
export async function othersOf(
  { ctx, mainWorktreeRoot }: EnvContext,
  names: string[],
  elsewhere: ReadonlySet<string> = new Set()
): Promise<ReadonlySet<string>> {
  if (names.length === 0) {
    return new Set();
  }

  const [metas, recorded] = await Promise.all([ctx && readDbMetas(ctx.connector, names), recordedBranchDbs(mainWorktreeRoot)]);
  const known = new Set(recorded.values());

  const isOther = (name: string): boolean => {
    const meta = metas?.get(name);

    return !known.has(name) && (metas === undefined || (meta === undefined ? elsewhere.has(name) : !isDerivedDb(meta)));
  };

  return new Set(names.filter(isOther));
}

/**
 * The project's databases, for the settings of the checkout at `worktreePath`, without what {@link othersOf} finds in this
 * shell, there and in the primary checkout. `uses`: the database it is on, which is the project's whatever it says of itself.
 */
export async function familyAt(context: EnvContext, uses?: string, worktreePath = context.worktreePath): Promise<LookedAt> {
  const { mainWorktreeRoot, naming } = context;
  const files = await lookForEnvFiles(worktreePath, mainWorktreeRoot);
  const family = { ...familyOf(context.connectionStringForDb(naming.baseDbName), naming), files };
  const scans = [...new Set([worktreePath, mainWorktreeRoot])].flatMap((root) => [...scanEnvFiles(root, family).values()]);

  const found = offBase(
    family,
    scans.flatMap((scan) => scan.refs)
  );

  const names = found.map(({ database }) => database);

  // What only a setting for a container's host names: its server can be another one.
  const inContainers = scans
    .flatMap((scan) => scan.inContainers.map(({ database }) => database))
    .filter((database) => database !== naming.baseDbName && !names.includes(database));

  const others = await othersOf(
    context,
    [...names, ...inContainers].filter((database) => database !== uses),
    new Set([...onlyForTests(found, envSpot(worktreePath, injectionAt(context, worktreePath))), ...inContainers])
  );

  return { ...family, others };
}

/**
 * The variables that lead a command in `cwd`, a folder of the checkout at `worktreePath`, to `dbName`. `family`: when known. `command`: its
 * program, when that is known.
 */
export async function envToReach(
  context: EnvContext,
  dbName: string,
  { command, cwd, family, worktreePath = context.worktreePath }: { command?: string; cwd: string; family?: LookedAt; worktreePath?: string }
): Promise<RunEnv> {
  return envFor({
    command,
    cwd,
    database: dbName,
    environment: process.env,
    family: family ?? (await familyAt(context, dbName, worktreePath)),
    key: context.settings.at(worktreePath).envKey.value,
    mainWorktreeRoot: context.mainWorktreeRoot,
    url: context.connectionStringForDb(dbName),
    worktreePath,
  });
}

/** `family`, with the env files that `root` has by now. */
const lookedAgain = async (family: LookedAt, root: string): Promise<LookedAt> => ({
  ...family,
  files: new Map([...family.files, ...(await lookForEnvFiles(root))]),
});

/** Point the other settings of a worktree's env files that lead to this project's databases at `dbName` too. `family`: when known. */
export async function redirectWorktree(
  context: EnvContext,
  dbName: string,
  worktreePath: string,
  family?: LookedAt
): Promise<RedirectResult> {
  return redirectEnvFiles({
    database: dbName,
    family: family ?? (await familyAt(context, dbName, worktreePath)),
    fromProject: context.settings.at(worktreePath).envFile.source === "project",
    injection: injectionAt(context, worktreePath),
    mainWorktreeRoot: context.mainWorktreeRoot,
    worktreePath,
  });
}

/** The env file that `new` puts the connection string in, relative to `worktreePath`. In the primary checkout that is the one that has it. */
export async function envFileFor(context: EnvContext): Promise<string> {
  const { mainWorktreeRoot, worktreePath } = context;
  const spot = envSpot(worktreePath, injectionAt(context, worktreePath));

  if (worktreePath !== mainWorktreeRoot) {
    return spot.file;
  }

  const canChange = ({ file }: { file: string }): boolean => envFileProblem(worktreePath, file) === null;

  return findBeside(worktreePath, spot, await familyAt(context), canChange)?.file ?? spot.file;
}

/** Refuse a worktree whose env file can't take the URL. Before anything is cloned: another branch can track the file the setup names, or lack its folder. */
export function assertEnvWritable({ settings }: EnvContext, worktreePath: string): void {
  const { envFile, injection } = settings.at(worktreePath);
  const { file } = envSpot(worktreePath, injection);
  const problem = envSpotProblem(worktreePath, file);

  if (problem !== null) {
    const fix =
      envFile.source === "project" ? `the project's ${SETTINGS_FILENAME} names that file` : "`branchkit init` picks another env file";

    throw new RefusalError(`refusing to write the connection string: ${problem} — ${fix}`, { code: "BAD_ENV_FILE" });
  }

  // Nobody here chose that file, and a commit would take the password along. Whoever did can have git ignore it for everyone.
  if (envFile.source === "project" && !isIgnored(worktreePath, file)) {
    throw new RefusalError(
      `refusing to write the connection string: git does not ignore ${writtenFile(worktreePath, file)}, which the project's ${SETTINGS_FILENAME} names — add it to .gitignore`,
      { code: "BAD_ENV_FILE" }
    );
  }
}

/** Point the env files of the worktree at `worktreePath` to `dbName`, which exists. `envFile`: the one with the URL. */
export async function pointWorktreeAt(
  context: CliContext,
  dbName: string,
  worktreePath: string
): Promise<RedirectResult & { envFile: string }> {
  assertEnvWritable(context, worktreePath);

  if (worktreePath === context.mainWorktreeRoot) {
    return pointPrimaryAt(context, dbName);
  }

  // Read before the URL is replaced: that can be all that tells a dropped branch database in `.env.test` from a test database.
  const family = await familyAt(context, dbName, worktreePath);
  const { envFile, injection } = context.settings.at(worktreePath);
  const spot = envSpot(worktreePath, injection);
  const there = join(worktreePath, spot.file);
  const own = envFile.value === null && spot.file === ".env" ? readEnvValue(there, spot.key) : null;

  if (own !== null && spotDatabase(worktreePath, spot, family) !== null) {
    // The user's own line, such as in a copy of the primary checkout's file: only the database in it changes.
    return { envFile: there, ...(await redirectWorktree(context, dbName, worktreePath, family)) };
  }

  // One for something else stays, and is overridden in a file that core looks for: that refuses one that git tracks. Not this
  // database on another server: that is from before the server moved. But one for a container stays whatever it names.
  const isTheirs = own !== null && (dbNameFromConnectionString(own) !== dbName || isForContainer(worktreePath, spot, family));

  const { wroteFile } = await injectConnection(
    isTheirs ? injectionFor(null, spot.key) : injection,
    worktreePath,
    context.connectionStringForDb(dbName)
  );

  return {
    envFile: wroteFile as string,
    ...(await redirectWorktree(context, dbName, worktreePath, await lookedAgain(family, worktreePath))),
  };
}

/**
 * Point the env files of the primary checkout to `dbName`. Only the database's name changes in what is there, so that
 * going back to the base gives the user's own settings back: for that, {@link redirectWorktree} is all there is to do, as
 * the base gets no line of its own. `envFile`: the one with the URL.
 */
export async function pointPrimaryAt(context: EnvContext, dbName: string): Promise<RedirectResult & { envFile: string }> {
  const { mainWorktreeRoot } = context;
  const injection = injectionAt(context, mainWorktreeRoot);
  const family = await familyAt(context, dbName, mainWorktreeRoot);
  const redirect = await redirectWorktree(context, dbName, mainWorktreeRoot, family);
  const spot = envSpot(mainWorktreeRoot, injection);
  const { file, key } = spot;
  const there = findBeside(mainWorktreeRoot, spot, await lookedAgain(family, mainWorktreeRoot), ({ database }) => database === dbName);

  if (readEnvValue(join(mainWorktreeRoot, file), key) && there?.file !== file) {
    // One for a container's host is the user's to change: `redirect` has it when it leads to another database.
    if (!isForContainer(mainWorktreeRoot, spot, family)) {
      redirect.left.push({ file, key, overriddenIn: null, reason: "it is not one of this project" });
    }
  } else if (there === undefined) {
    assertEnvWritable(context, mainWorktreeRoot);
    await injectConnection(injection, mainWorktreeRoot, context.connectionStringForDb(dbName));
    redirect.changed.push({ file, keys: [key] });
  }

  return { envFile: join(mainWorktreeRoot, there?.file ?? file), ...redirect };
}
