/**
 * `branchkit run` and `branchkit env`: the variables that lead a command, or a shell, to the database this checkout uses.
 */
import { realpathSync } from "node:fs";

import { messageOf, RefusalError } from "@branchkit/core/errors";
import { defaultNamingForBase } from "@branchkit/core/worktree-naming";

import { chooseBase, createBranchDb } from "../actions/branch-db";
import { familyAt, strays } from "../actions/env-files";
import { checkoutOf, runTag } from "../connections";
import { baseByFiles, type EnvContext, locateRepo, mainBranch, placeOf, type RepoPlace, savedEnvContext, withContext } from "../context";
import { onBaseLines, otherBranchLines, otherSettings } from "../env-owner";
import { databaseOf, envFor, familyOf, findVariables, isLibpqTool, lookForEnvFiles, type LookedAt } from "../env-refs";
import { folderOf, type Globals, type Io, print, progress } from "../io";
import { escaped } from "../output/text";
import { dotenvTestUrl, isRailsTest, ownUrlLine, railsConfig } from "../rails";
import { runCommand, runInPrimary } from "../run-command";
import { decidedDb, envWarnings, pointBack, reportMade, reportRedirect, sameBranch, withTarget } from "./target";

/** The folder that a command started here works in, seen from the worktree at `root`: the root itself when it is not in there. */
const folderIn = (root: string): string => (checkoutOf(process.cwd(), [root]) === null ? root : realpathSync(process.cwd()));

/** The variables that lead a command started here to `dbName`. `known`: its program, and what the caller has read already. */
async function branchEnv(
  target: EnvContext,
  dbName: string,
  io: Io,
  known: { command?: string; family?: LookedAt } = {}
): Promise<Record<string, string>> {
  const { worktreePath } = target;

  const { env, kept, overridden } = envFor({
    command: known.command,
    cwd: folderIn(worktreePath),
    database: dbName,
    environment: process.env,
    family: known.family ?? (await familyAt(target, dbName)),
    key: target.settings.at(worktreePath).envKey.value,
    mainWorktreeRoot: target.mainWorktreeRoot,
    url: target.connectionStringForDb(dbName),
    worktreePath,
  });

  for (const { file, key } of overridden) {
    io.err(escaped(`warning: ${key} in ${file} names another database, but this command gets ${dbName}`));
  }

  if (kept !== null) {
    io.err(escaped(`warning: ${kept.key} is left as ${kept.file} sets it: that names another database, not ${dbName}`));
  }

  return env;
}

/** The variables that say which database, without what goes with PGDATABASE. */
const databaseKeys = (env: Record<string, string>): string =>
  Object.keys(env)
    .filter((key) => !/^PG(?:HOST|PASSWORD|PORT|USER|SSL\w+)$/.test(key))
    .join(", ");

/**
 * What still leads to a branch's database while the primary checkout works on the base: its env files after a
 * `git switch` without the git hook, or a variable of the shell. Null when nothing does, and what is started there can be
 * left as it is.
 */
async function leftBehind(
  globals: Globals & { place: RepoPlace },
  io: Io,
  command?: string
): Promise<{ base: string; env: Record<string, string>; warning: string } | null> {
  const saved = await savedEnvContext(globals.place);

  if (saved === null) {
    return null;
  }

  const { baseDbName } = saved.naming;
  const files = await lookForEnvFiles(saved.worktreePath);

  if (strays(saved.worktreePath, { ...familyOf(saved.connectionStringForDb(baseDbName), saved.naming), files }).length === 0) {
    return null;
  }

  // What starts Postgres has to start without it.
  const family = await withContext(globals, progress(io), (context) => familyAt(context)).catch(() => familyAt(saved));
  const left = strays(saved.worktreePath, family).at(0);

  if (left === undefined) {
    return null;
  }

  const leads = `leads to ${left.database}, not to ${baseDbName}`;

  return {
    base: baseDbName,
    env: await branchEnv(saved, baseDbName, io, { command, family }),
    warning:
      left.file === undefined
        ? `${left.key} in this shell ${leads}`
        : `${left.key} in ${left.file} ${leads}. Apps started without \`branchkit run\` can use that one: ${pointBack(baseDbName, baseDbName)}`,
  };
}

/**
 * Says that the branch in the primary checkout works on the base, for who forgot `new`. Not where nobody can have forgotten it: on
 * the main branch or a detached HEAD, after `use-base`, and in a project without a base.
 */
async function warnOnBase(globals: Globals & { place: RepoPlace }, io: Io): Promise<void> {
  const { identity } = globals.place;
  const { branch, choseBase } = identity;

  if (branch === null || choseBase) {
    return;
  }

  const [main, base] = await Promise.all([mainBranch(globals.place), baseByFiles(globals, globals.place)]);

  // `new` refuses while git doesn't say which branch is the main one.
  if (main !== null && branch !== main && base !== null) {
    io.err(
      escaped(
        `warning: ${branch} has no database of its own, so it works on the base database ${base.name}. \`${sameBranch("new", globals)}\` gives it one, \`${sameBranch("use-base", globals)}\` keeps it on the base without this warning`
      )
    );
  }
}

/** What `command` gets that is led to `dbName` by `env`. */
function commandEnv(env: Record<string, string>, dbName: string, command: string): NodeJS.ProcessEnv {
  // Unless the user named it: lets `check` recognize its connections on a server in a container.
  const named = process.env.PGAPPNAME && !process.env.PGAPPNAME.startsWith("branchkit:");
  // libpq goes by these first, and would take the credentials in `env` to another server.
  const first = "PGDATABASE" in env && isLibpqTool(command) ? { PGHOSTADDR: undefined, PGSERVICE: undefined } : {};

  return { ...process.env, ...env, ...first, ...(named ? {} : { PGAPPNAME: runTag(dbName) }) };
}

/**
 * The environment for a command in the primary checkout while it works on the base: as it is, unless something leads elsewhere.
 * An app finds the base in its env file. `psql` and the like read none, and would go to the database that is called like the user.
 */
async function baseEnv(globals: Globals & { place: RepoPlace }, io: Io, [command]: string[]): Promise<NodeJS.ProcessEnv> {
  await warnOnBase(globals, io);
  const left = await leftBehind(globals, io, command);

  if (left !== null) {
    io.err(escaped(`warning: ${left.warning}`));
    io.err(`${command} runs with ${databaseKeys(left.env)} set to the base`);

    return commandEnv(left.env, left.base, command);
  }

  if (!isLibpqTool(command) || process.env.PGDATABASE || process.env.PGSERVICE) {
    return process.env;
  }

  try {
    return await withContext(globals, progress(io), async (context) => {
      const { baseDbName } = context.naming;
      const env = await branchEnv(context, baseDbName, io, { command });

      io.err(`${command} runs on ${baseDbName} (${databaseKeys(env)})`);

      return commandEnv(env, baseDbName, command);
    });
  } catch (error) {
    // A script that a team shares also runs where there is no base, and what starts Postgres runs before there is a server.
    io.err(escaped(`${command} runs with its own settings: ${messageOf(error)}`));

    return process.env;
  }
}

/**
 * The environment for tests of the Rails project of `config`: as it is, without what leads them to the database of a branch or the
 * base. Refuses when they would find that in an env file: nothing in their environment can say that they have none.
 */
async function railsTestEnv(globals: Globals, place: RepoPlace, config: string): Promise<NodeJS.ProcessEnv> {
  const base = await baseByFiles(globals, place);

  if (base === null) {
    return process.env;
  }

  const family = familyOf(base.url, defaultNamingForBase(base.name));
  // Any other variable can be the one that `database.yml` reads for the tests.
  const left = findVariables(process.env, family).filter(({ key }) => ["DATABASE_URL", "PGDATABASE"].includes(key));
  const env = { ...process.env, ...Object.fromEntries(left.map(({ key }) => [key, undefined])) };
  const url = env.DATABASE_URL ? null : dotenvTestUrl(config);
  const database = url === null ? null : databaseOf("DATABASE_URL", url, new Map(), family);

  if (database !== null) {
    throw new RefusalError(
      escaped(
        `these tests would replace the rows in ${database}: Rails runs them on the DATABASE_URL in .env. Add ${ownUrlLine(place.worktreePath, config)}, and they keep their own database`
      ),
      { code: "TESTS_REPLACE_ROWS" }
    );
  }

  return env;
}

/**
 * `run -- <command>` — start a command with every variable that leads to this project's
 * database leading to the one this worktree uses. While that is undecided it asks (own,
 * shared, or not now: the base this once), and refuses when there is no terminal to ask on. In the primary checkout it starts the
 * command as it is while that works on the base (see {@link baseEnv}), so a shared script can always use it, and starts it again after a
 * switch to a branch with another database. Tests of Rails get no database: they would replace its rows (see `rails.ts`).
 * Resolves to the command's own exit code.
 */
export async function runRun(globals: Globals, io: Io, command: string[]): Promise<number> {
  const dir = folderOf(globals);
  const place = await locateRepo(dir);

  const config = isRailsTest(command, process.env) ? railsConfig(place.worktreePath, folderIn(place.worktreePath)) : null;

  if (config !== null) {
    const env = await railsTestEnv(globals, place, config);

    io.err(`${command[0]} runs with its own settings: tests in Rails replace the rows of the database they get`);

    return runCommand(command, env);
  }

  if (!place.inPrimary) {
    return runCommand(command, await ownEnv({ ...globals, place }, io, command));
  }

  return runInPrimary(
    dir,
    command,
    (line) => io.err(line),
    async (identity) => {
      const now = await placeOf(identity);

      return (now.identity.worksOnBase ? baseEnv : ownEnv)({ ...globals, place: now }, io, command);
    }
  );
}

/** The environment for a command on the database this worktree uses. */
function ownEnv(globals: Globals, io: Io, command: string[]): Promise<NodeJS.ProcessEnv> {
  // The connection is closed before the command starts: it may run for hours.
  return withTarget(globals, io, async (target) => {
    const { checkout, naming } = target;
    const { baseDbName } = naming;
    let dbName: string;
    let family: LookedAt | undefined;

    if (checkout.state === "undecided" && io.interactive && io.choose) {
      // Enter on the first frame must settle nothing: the cursor starts on the answer that is asked again.
      const answer = await io.choose<"base" | "later" | "own">(
        "Which database should this worktree use?",
        ["It has none of its own yet.", ...(await envWarnings(target, checkout.dbName)).map(escaped)],
        [
          { label: "Its own database", note: "a copy for this worktree only", value: "own" },
          { label: `The shared ${baseDbName}`, note: "from now on", value: "base" },
          { label: "Not now", note: "shared this once, ask again next time", value: "later" },
        ],
        2
      );

      if (answer === null) {
        throw new RefusalError("no database chosen — nothing was run", { code: "UNDECIDED" });
      }

      dbName = baseDbName;

      if (answer === "own") {
        const made = await createBranchDb(target, checkout);

        reportMade(target, made, io);
        dbName = made.database;
      } else if (answer === "base") {
        reportRedirect(await chooseBase(target, checkout), baseDbName, io);
        io.err("remembered for this worktree — `branchkit new` gives it its own database later");
      }
    } else {
      dbName = await decidedDb(target, io);
      family = await familyAt(target, dbName);
      const { here, onBase, settings } = await otherSettings(target, dbName, family);

      for (const line of [...otherBranchLines(here, settings), ...onBaseLines(onBase)]) {
        io.err(escaped(`warning: ${line}. Apps started without \`branchkit run\` can use that one: ${pointBack(dbName, baseDbName)}`));
      }
    }

    const own = await branchEnv(target, dbName, io, { command: command[0], family });
    const keys = databaseKeys(own);

    io.err(keys === "" ? `${command[0]} runs with its own settings` : `${command[0]} runs on ${dbName} (${keys})`);

    return commandEnv(own, dbName, command[0]);
  });
}

/** `env` — print the variables `run` would set, for a shell to evaluate. Never creates anything: direnv runs it on every `cd`. */
export async function runEnv(globals: Globals, io: Io): Promise<void> {
  // A dotted name (Spring's) is none a shell can set, and one such line would stop the whole eval.
  const show = (database: string | null, env: Record<string, string>): void => {
    const settable = Object.entries(env).filter(([key]) => !key.includes("."));
    const lines = settable.map(([key, value]) => `export ${key}='${value.replaceAll("'", String.raw`'\''`)}'`);

    print(globals, io, { database, env }, lines.join("\n"));
  };

  const place = await locateRepo(folderOf(globals));

  if (place.identity.worksOnBase) {
    show(null, (await leftBehind({ ...globals, place }, io))?.env ?? {});

    return;
  }

  await withTarget({ ...globals, place }, io, async (target) => {
    const dbName = await decidedDb(target, io);

    show(dbName, await branchEnv(target, dbName, io));
  });
}
