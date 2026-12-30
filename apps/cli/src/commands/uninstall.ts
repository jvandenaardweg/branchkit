/**
 * `branchkit uninstall`: take away what Branchkit made for this project, and then Branchkit itself. Those are two questions, and
 * `--yes` alone only answers the first. All that can be refused is, before anything is removed.
 */
import { homedir } from "node:os";

import { codeOf } from "@branchkit/core/errors";
import { assertBaseExists } from "@branchkit/core/worktree-ops";

import { notInBase } from "../actions/lost-rows";
import { type NotRemoved, type Part, removeParts } from "../actions/parts";
import { dropAll, findProjectDbs, partsInBase, partsInGit, type ProjectDbs, sharedInGit } from "../actions/uninstall";
import { isApp, listBackends } from "../connections";
import { type CliContext, locateRepo, type RepoPlace, withContext } from "../context";
import { installedParts } from "../installed";
import { confirmed, folderOf, type Globals, type Io, print, progress } from "../io";
import { escaped, plural, tilde } from "../output/text";
import { countDbs, databaseLines, envLinesAfter, envLinesBefore, projectLines, section } from "../output/uninstall-lines";
import { askAbout, sayLost } from "./target";

export interface UninstallOptions {
  dryRun?: boolean;
  everything?: boolean;
  keepDatabases?: boolean;
}

/** What `--json` prints. */
interface Result extends ProjectDbs {
  base: string | null;
  dropped: string[];
  failed: NotRemoved[];
  /** What goes besides databases, as it was shown. */
  parts: string[];
  /** The folder of the project; null outside of one. */
  project: string | null;
  removed: string[];
}

interface Run {
  globals: Globals;
  io: Io;
  /** Branchkit itself; empty when that is not asked for. */
  itself: ReturnType<typeof installedParts>;
  opts: UninstallOptions;
  result: Result;
}

const say = (io: Io, lines: string[]): void => {
  for (const line of lines) {
    io.err(line);
  }
};

/** Take `parts` away, and note in `result` how that went. */
async function removeAll({ result }: Run, parts: Part[]): Promise<void> {
  const { failed, kept, removed } = await removeParts(parts);

  result.failed.push(...failed);
  result.kept.push(...kept);
  result.removed.push(...removed);
}

/** What its user said to the question about the project; `not asked` when there was nothing to ask. A dry run goes on as after a yes. */
type Answer = "no" | "not asked" | "yes";

/** What goes with Branchkit itself, and who still needs it. */
const itselfLines = ({ itself, result }: Run): string[] => [
  ...section(
    "Removes Branchkit itself from this computer:",
    itself.parts.map(({ name }) => name)
  ),
  ...section("Leaves:", itself.kept),
  ...projectLines(result.projects, homedir()),
];

/** Which apps lose their connection. */
async function sayConnected({ ctx }: CliContext, io: Io, names: string[]): Promise<void> {
  const open = (await listBackends(ctx.connector)).filter((backend) => names.includes(backend.database) && isApp(backend));

  const databases = [...new Set(open.map(({ database }) => database))].join(", ");

  say(io, open.length === 0 ? [] : [escaped(`warning: this closes ${plural(open.length, "open connection")} to ${databases}`)]);
}

type Ask = (question: string, flags: string) => Promise<boolean>;

const askOnlySetup =
  ({ globals, io }: Run): Ask =>
  (question, flags) =>
    confirmed(globals, io, question, flags);

/** Says who and what is hit when the databases go. Returns how to ask about them, which refuses when they are others by the time of the answer. */
async function askShown({ globals, io, result: { databases } }: Run, context: CliContext): Promise<Ask> {
  const names = databases.map(({ name }) => name);
  const ask = await askAbout(context, globals, io, names);

  await sayConnected(context, io, names);

  for (const { name } of databases.filter(({ kind }) => kind === "branch")) {
    await sayLost(globals, io, () => notInBase(context, name, null));
  }

  return ask;
}

/** The part of the project at `place`; without a `context` its databases stay. */
async function uninstallProject(run: Run, place: RepoPlace, context: CliContext | null): Promise<Answer> {
  const { io, opts, result } = run;
  const home = homedir();
  const project = tilde(place.mainWorktreeRoot, home);
  const base = context?.naming.baseDbName ?? null;

  if (context !== null) {
    Object.assign(result, await findProjectDbs(context, place.identity));
  }

  const { databases, envFiles } = result;
  const names = databases.map(({ name }) => name);
  const parts = [...(context === null ? [] : await partsInBase(context)), ...(await partsInGit(place))];

  Object.assign(result, { base, project: place.mainWorktreeRoot });
  result.parts.push(...parts.map(({ name }) => name));
  result.kept.push(...(await sharedInGit(place)));

  if (names.length + parts.length === 0) {
    say(io, [`Branchkit has nothing to remove in ${escaped(project)}`]);

    return "not asked";
  }

  say(io, [
    `Takes Branchkit out of ${escaped(project)}`,
    ...databaseLines(databases, String(base), home, Date.now()),
    ...section("Removes:", result.parts),
    ...envLinesBefore(envFiles, home),
    ...section("Leaves this for you:", result.kept),
    ...(opts.everything ? itselfLines(run) : []),
    "",
  ]);

  if (opts.dryRun) {
    return "yes";
  }

  const ask = await (context === null ? askOnlySetup(run) : askShown(run, context));
  const what = names.length === 0 ? "This removes Branchkit's setup of this project" : `This DROPS ${countDbs(databases)}`;
  const stays = base === null ? "The databases stay on your server." : `${base} stays as it is.`;
  const alsoItself = opts.everything ? " It also removes Branchkit itself, for all your projects." : "";
  const question = `${what}. ${names.length === 0 ? "" : "That can't be undone. "}${stays}${alsoItself}`;
  const flags = opts.everything ? "--everything --yes" : "--yes";

  if (!(await ask(question, flags))) {
    return "no";
  }

  if (context !== null) {
    const { dropped, failed } = await dropAll(context, place.identity, names);

    result.dropped.push(...dropped);
    result.failed.push(...failed);
  }

  // What is left is needed to try again.
  if (result.failed.length === 0) {
    await removeAll(run, parts);
  }

  return "yes";
}

/** {@link uninstallProject} with the databases, when those can be found. */
async function uninstallWithDatabases(run: Run, place: RepoPlace): Promise<Answer> {
  let isConnected = false;

  try {
    return await withContext({ ...run.globals, place }, progress(run.io), async (context) => {
      await assertBaseExists(context.ctx);
      isConnected = true;

      return uninstallProject(run, place, context);
    });
  } catch (error) {
    if (isConnected || !(error instanceof Error)) {
      throw error;
    }

    // Never used here, or taken out before: then the env file can still name a database that is gone.
    if (["NO_BASE", "NO_CONNECTION_STRING"].includes(codeOf(error)) && (await partsInGit(place)).length === 0) {
      return uninstallProject(run, place, null);
    }

    error.message +=
      "\nNothing is removed. `branchkit uninstall --keep-databases` only removes the setup, and leaves the databases on the server";

    throw error;
  }
}

/** Remove Branchkit itself, for all projects: asked apart, unless `--everything` already had it in the first question. */
async function uninstallItself(run: Run, answer: Answer): Promise<void> {
  const { globals, io, itself, opts, result } = run;
  const isAgreed = opts.everything && answer === "yes";

  if (itself.parts.length > 0 && !isAgreed) {
    say(io, [...itselfLines(run), ""]);

    // Not `confirmed`: a no here is no reason to call off what is done.
    if (!(
      opts.dryRun ||
      globals.yes ||
      (await io.confirm("This removes Branchkit for all your projects.", undefined, "--everything --yes"))
    )) {
      return;
    }
  }

  result.parts.push(...itself.parts.map(({ name }) => name));
  result.kept.push(...itself.kept);

  if (!opts.dryRun) {
    await removeAll(run, itself.parts);
  }
}

function summaryOf({ base, dropped, envFiles, failed, kept, removed }: Result, opts: UninstallOptions): string {
  if (opts.dryRun) {
    return "nothing is removed: this only shows what would be";
  }

  const done = dropped.length + removed.length;

  return [
    done === 0 ? "removed nothing" : "removed:",
    ...[...dropped, ...removed].map((name) => `  ${escaped(name)}`),
    ...section(
      "Not removed:",
      failed.map(({ error, name }) => `${name}: ${error}`)
    ),
    ...(dropped.length === 0 ? [] : envLinesAfter(envFiles, String(base), homedir())),
    ...section("Left for you:", kept),
  ].join("\n");
}

/** Resolves to the exit code: 1 when something could not be removed. */
export async function runUninstall(globals: Globals, io: Io, opts: UninstallOptions): Promise<number> {
  const result: Result = {
    base: null,
    databases: [],
    dropped: [],
    envFiles: [],
    failed: [],
    kept: [],
    parts: [],
    project: null,
    projects: [],
    removed: [],
  };

  const asksLater = io.interactive === true && !globals.yes && !opts.dryRun;
  const itself = opts.everything || asksLater ? installedParts(homedir(), process.env) : { kept: [], parts: [] };
  const run: Run = { globals, io, itself, opts, result };
  let answer: Answer = "not asked";

  try {
    const place = globals.place ?? (await locateRepo(folderOf(globals)));

    answer = await (opts.keepDatabases ? uninstallProject(run, place, null) : uninstallWithDatabases(run, place));
  } catch (error) {
    // Outside of a project there is still Branchkit itself.
    if (codeOf(error) !== "NO_REPOSITORY" || !(opts.everything || asksLater)) {
      throw error;
    }
  }

  if (answer === "no") {
    return 0;
  }

  // Branchkit is needed to try again.
  if (result.failed.length === 0) {
    await uninstallItself(run, answer);
  }

  print(globals, io, result, summaryOf(result, opts));

  if (result.failed.length > 0) {
    io.err(`error: ${plural(result.failed.length, "thing")} could not be removed. Try again with \`branchkit uninstall\``);

    return 1;
  }

  if (!(opts.everything || opts.dryRun || asksLater)) {
    io.err("note: Branchkit itself is still on this computer. `branchkit uninstall --everything` removes that too");
  }

  return 0;
}
