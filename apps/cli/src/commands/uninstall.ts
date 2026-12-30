/**
 * `branchkit uninstall`: take away what Branchkit made for this project, and then Branchkit itself. Those are two questions, and
 * `--yes` alone only answers the first. All that can be refused is, before anything is removed.
 */
import { homedir } from "node:os";

import { codeOf, messageOf } from "@branchkit/core/errors";
import { assertBaseExists, step } from "@branchkit/core/worktree-ops";

import { notInBase } from "../actions/lost-rows";
import { type NotRemoved, type Part, removeParts } from "../actions/parts";
import { dropAll, findProjectDbs, partsInBase, partsInGit, type ProjectDbs, sharedInGit } from "../actions/uninstall";
import { isApp, listBackends } from "../connections";
import { type CliContext, locateRepo, type RepoPlace, withContext } from "../context";
import { installedParts } from "../installed";
import { confirmed, folderOf, type Globals, type Io, print, progress, silent } from "../io";
import { escaped, plural, tilde } from "../output/text";
import { painter } from "../output/text-width";
import {
  countDbs,
  databaseLines,
  envLinesAfter,
  envLinesBefore,
  projectLines,
  section,
  shortLines,
  shortParts,
} from "../output/uninstall-lines";
import { askAbout } from "./target";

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
  /** Those of the project. */
  parts: Part[];
  result: Result;
}

/** Prints `lines`, with the headings among them in bold: those are what somebody scans. */
const say = (io: Io, lines: string[]): void => {
  for (const line of lines) {
    io.err(/^\S.*:$/.test(line) ? painter(io.color)("bold", line) : line);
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
const itselfLines = ({ itself, opts, result }: Run): string[] => [
  ...(opts.dryRun
    ? [
        ...section(
          "Removes Branchkit itself from this computer:",
          itself.parts.map(({ name }) => name)
        ),
        ...section("Leaves:", itself.kept),
      ]
    : section("Removes Branchkit itself from this computer:", itself.parts.length === 0 ? [] : [shortParts(itself.parts)])),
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

/** What to say of the rows that only the databases of branches have, to who still has to say yes: with `--yes` nobody reads it. */
async function findLost({ globals, result: { base, databases } }: Run, context: CliContext): Promise<string[]> {
  const names = databases.filter(({ kind }) => kind === "branch").map(({ name }) => name);

  if (globals.yes || names.length === 0) {
    return [];
  }

  // One step for all of them: a line for each would push the list off the screen.
  const quiet = { ...context, ctx: { ...context.ctx, onEvent: silent } };

  return step(context.ctx, "compare", `compare ${plural(names.length, "database")} with ${base}`, async () => {
    const lost: string[] = [];

    for (const name of names) {
      const text = await notInBase(quiet, name, null);

      lost.push(...(text === null ? [] : [escaped(text)]));
    }

    return lost;
  });
}

/** Shows in short what goes, and who and what is hit. Returns how to ask about it, which refuses when the databases are others by the time of the answer. */
async function askShown(run: Run, title: string, parts: Part[], context: CliContext | null): Promise<Ask> {
  const {
    globals,
    io,
    opts,
    result: { databases, envFiles },
  } = run;

  const names = databases.map(({ name }) => name);
  const ask = await (context === null ? askOnlySetup(run) : askAbout(context, globals, io, names));
  const lost = context === null ? [] : await findLost(run, context);

  say(io, [
    title,
    ...shortLines(databases, parts, envFiles, String(context?.naming.baseDbName), homedir()),
    ...(opts.everything ? itselfLines(run) : []),
    ...(lost.length === 0 ? [] : ["", ...lost.map((line) => painter(io.color)("yellow", line))]),
    "",
  ]);

  if (context !== null) {
    await sayConnected(context, io, names);
  }

  return ask;
}

/** All of it by name, for a dry run. */
function sayAll(run: Run, title: string): void {
  const { io, opts, result } = run;
  const home = homedir();

  say(io, [
    title,
    ...databaseLines(result.databases, String(result.base), home, Date.now()),
    ...section("Removes:", result.parts),
    ...envLinesBefore(result.envFiles, home),
    ...section("Leaves this for you:", result.kept),
    ...(opts.everything ? itselfLines(run) : []),
    "",
  ]);
}

/** The part of the project at `place`; without a `context` its databases stay. */
async function uninstallProject(run: Run, place: RepoPlace, context: CliContext | null): Promise<Answer> {
  const { io, opts, result } = run;
  const project = escaped(tilde(place.mainWorktreeRoot, homedir()));
  const base = context?.naming.baseDbName ?? null;

  if (context !== null) {
    Object.assign(result, await findProjectDbs(context, place.identity));
  }

  const { databases } = result;
  const names = databases.map(({ name }) => name);
  const parts = [...(context === null ? [] : await partsInBase(context)), ...(await partsInGit(place))];

  Object.assign(result, { base, project: place.mainWorktreeRoot });
  run.parts = parts;
  result.parts.push(...parts.map(({ name }) => name));
  result.kept.push(...(await sharedInGit(place)));

  if (names.length + parts.length === 0) {
    say(io, [`Branchkit has nothing to remove in ${project}`]);

    return "not asked";
  }

  const title = `Takes Branchkit out of ${project}`;

  if (opts.dryRun) {
    sayAll(run, title);

    return "yes";
  }

  const ask = await askShown(run, title, parts, context);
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

/** `5 databases and 1 backup, the git hook, Branchkit itself`: what is gone, in short. */
function doneText({ itself, parts, result: { databases, dropped, removed } }: Run): string {
  const gone = databases.filter(({ name }) => dropped.includes(name));
  const isRemoved = ({ name }: Part): boolean => removed.includes(name);
  const ofItself = itself.parts.filter(isRemoved);
  const isWhole = ofItself.length === itself.parts.length && itself.kept.length === 0;

  return [
    ...(gone.length > 0 ? [countDbs(gone)] : []),
    ...(parts.some(isRemoved) ? [shortParts(parts.filter(isRemoved))] : []),
    ...(ofItself.length > 0 ? [isWhole ? "Branchkit itself" : shortParts(ofItself)] : []),
  ].join(", ");
}

function summaryOf(run: Run): string {
  const {
    opts,
    result: { base, dropped, envFiles, failed, kept, removed },
  } = run;

  if (opts.dryRun) {
    return "nothing is removed: this only shows what would be";
  }

  return [
    dropped.length + removed.length === 0 ? "removed nothing" : escaped(`removed ${doneText(run)}`),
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
  const run: Run = { globals, io, itself, opts, parts: [], result };
  let answer: Answer = "not asked";

  try {
    const place = globals.place ?? (await locateRepo(folderOf(globals)));

    answer = await (opts.keepDatabases ? uninstallProject(run, place, null) : uninstallWithDatabases(run, place));
  } catch (error) {
    // Outside of a project there is still Branchkit itself. A folder that was named is meant to have one.
    if (codeOf(error) !== "NO_REPOSITORY" || globals.worktree !== undefined || !(opts.everything || asksLater)) {
      throw error;
    }

    io.err(`note: no project is cleaned up, so its databases stay: ${messageOf(error)}`);
  }

  if (answer === "no") {
    return 0;
  }

  // Branchkit is needed to try again.
  if (result.failed.length === 0) {
    await uninstallItself(run, answer);
  }

  print(globals, io, result, summaryOf(run));

  if (result.failed.length > 0) {
    io.err(`error: ${plural(result.failed.length, "thing")} could not be removed. Try again with \`branchkit uninstall\``);

    return 1;
  }

  if (!(opts.everything || opts.dryRun || asksLater)) {
    io.err("note: Branchkit itself is still on this computer. `branchkit uninstall --everything` removes that too");
  }

  return 0;
}
