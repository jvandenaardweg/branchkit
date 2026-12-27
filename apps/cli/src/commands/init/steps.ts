/**
 * The questions of the guided `init`: each one screen that changes one thing of the setup.
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { messageOf } from "@branchkit/core/errors";
import { formatSize } from "@branchkit/core/format-size";
import { connectionStringForDb } from "@branchkit/node/pg-client";

import { assertBaseUrl, type ConnectionCandidate, familyKey, savedBaseName } from "../../context";
import { plural, tilde } from "../../output/text";
import { hasOwnTools } from "../../own-tools";
import { installedToolMajors, localToolsIssue, majorOfTool, runInstall, toolDirsByMajor } from "../../pg-tools";
import { injectionProblem, SETTINGS_FILENAME } from "../../settings";
import { isEnter, type Terminal } from "../../terminal";
import type { InitOutcome } from "./init";
import { type Choice, summaryLines } from "./init-view";
import { type Screen, withProgress } from "./screen";
import { type Base, findLocalServer, type FoundServer, listBases, readServer, serverLabel, serverOnlyUrl } from "./server";
import { checkEnvFile, type Setup } from "./setup";

/** Make `next` the base, after saying what the saved one's databases become. False when the user kept the old one. */
async function switchBase(setup: Setup, screen: Screen, next: Base): Promise<boolean> {
  const left = await setup.leftBy(next);
  if (left !== null) {
    const old = setup.savedBase;
    const go = await screen.choose(
      `This leaves the databases of ${old} behind`,
      [left, "They stay on the server, but Branchkit no longer lists them.", `To come back to them, choose ${old} as the base again.`],
      [
        { label: "Switch and keep them", value: true },
        { label: "Cancel", note: `stay on ${old}`, value: false },
      ]
    );
    if (!go) {
      return false;
    }
    setup.switchAccepted = familyKey(next.url);
  }
  setup.draft.base = next;
  return true;
}

/** Pick one of the databases that the project's packages name. False when the user backed out, undefined for another one. */
async function pickFromPackages(setup: Setup, screen: Screen, candidates: ConnectionCandidate[]): Promise<boolean | undefined> {
  const picked = await screen.choose<ConnectionCandidate | null | undefined>(
    "Which database do your branches start from?",
    ["The env files of this project name several."],
    [
      ...candidates.map((candidate) => ({
        label: savedBaseName(candidate.url),
        note: `${serverLabel(candidate.url)}, from ${candidate.file}`,
        value: candidate,
      })),
      { label: "Another one", value: undefined },
    ]
  );
  return picked
    ? switchBase(setup, screen, await setup.check(picked.url, picked.source, picked.file))
    : picked === null
      ? false
      : undefined;
}

/** Pick a database from the server in use (a local one when nothing was found), or type a URL. False when the user backed out. */
async function pickBase(setup: Setup, screen: Screen): Promise<boolean> {
  const { base } = setup.draft;
  const inPackages = base === null ? setup.inPackages() : [];
  const fromPackages = inPackages.length > 0 ? await pickFromPackages(setup, screen, inPackages) : undefined;
  if (fromPackages !== undefined) {
    return fromPackages;
  }
  // A URL that can't connect is one to correct, not a reason to offer some other server.
  let found: FoundServer | null = base === null ? await findLocalServer() : base.server && { server: base.server, url: base.url };
  let typed = base?.url ?? (found ? connectionStringForDb(found.url, "") : "postgres://localhost:5432/");
  // Whether the list is of a server the user typed: a database there is their pick, even one named like the base.
  let typedServer = false;
  for (;;) {
    const server = found;
    const databases = server ? await listBases(server) : [];
    if (server && databases.length > 0) {
      const choices: Array<Choice<string | null>> = databases.map((db) => {
        const facts = [db.sizeBytes === null ? null : formatSize(db.sizeBytes), db.tables === null ? null : plural(db.tables, "table")];
        return { label: db.name, note: facts.filter(Boolean).join(", ") || undefined, value: db.name };
      });
      const picked = await screen.choose<string | null | undefined>(
        "Which database do your branches start from?",
        [`${server.server.major === null ? "Postgres" : `PostgreSQL ${server.server.major}`} on ${serverLabel(server.url)}`],
        [...choices, { label: "Another server, enter a URL", value: undefined }],
        databases.findIndex((db) => db.name === base?.name)
      );
      if (picked === null) {
        return false;
      }
      if (picked !== undefined) {
        const source = picked === base?.name && !typedServer ? base.source : "picked";
        const file = source === "picked" ? undefined : base?.file;
        if (await switchBase(setup, screen, await setup.check(connectionStringForDb(server.url, picked), source, file))) {
          return true;
        }
        continue;
      }
    }
    const answer = await askBaseUrl(setup, screen, typed);
    if (answer === null) {
      return false;
    }
    if (answer.base) {
      if (await switchBase(setup, screen, answer.base)) {
        return true;
      }
      continue;
    }
    found = answer.server;
    typed = answer.typed;
    typedServer = true;
  }
}

/**
 * Ask for the base's URL. One that names no database, or only the server's own empty one, answers with
 * the server instead, to pick a database from. Null when the user backed out.
 */
async function askBaseUrl(
  setup: Setup,
  screen: Screen,
  initial: string
): Promise<{ base: Base; server?: undefined } | { base?: undefined; server: FoundServer; typed: string } | null> {
  let base: Base | null = null;
  let server: FoundServer | null = null;
  const typed = await screen.input("Base database URL", initial, async (value) => {
    base = null;
    server = null;
    const probe = serverOnlyUrl(value);
    let listed: FoundServer;
    if (probe === null) {
      const checked = await setup.check(value, "picked");
      if (checked.problem === null || checked.name !== "postgres" || checked.server === null) {
        base = checked;
        return checked.problem;
      }
      listed = { server: checked.server, url: value };
    } else {
      try {
        assertBaseUrl(probe, setup.allowsRemote("picked"));
        listed = { server: await readServer(probe), url: probe };
      } catch (error) {
        return messageOf(error);
      }
    }
    if ((await listBases(listed)).length === 0) {
      return "No database on this server can be a base yet. Create your app's database first, then name it in the URL.";
    }
    server = listed;
    return null;
  });
  if (typed === null) {
    return null;
  }
  return server === null ? base && { base } : { server, typed };
}

async function chooseEnvFile(setup: Setup, screen: Screen): Promise<boolean> {
  const detected = setup.envFileFound();
  const files = [".env.local", ".env.development.local", ".envrc"];
  const notes = await Promise.all(
    files.map(async (file) => {
      const { note, problem } = await checkEnvFile(setup.worktreePath, file);
      return problem === null ? note : "tracked by git or a link, can't be used";
    })
  );
  const { envFile } = setup.draft;
  // A file that is not in the list starts on "Another file": Enter must not drop it.
  const initial = envFile === null ? 0 : (files.includes(envFile) ? files.indexOf(envFile) : files.length) + 1;
  const picked = await screen.choose<string | null | undefined>(
    "Where should each worktree get its database URL?",
    [],
    [
      { label: "Detect it in each worktree", note: `${detected} here`, value: "" },
      ...files.map((file, index) => ({
        label: file,
        note: file === ".envrc" ? `for direnv, ${notes[index]}` : notes[index],
        value: file,
      })),
      { label: "Another file", value: undefined },
    ],
    initial
  );
  const file = picked === undefined ? await typeEnvFile(setup, screen) : picked;
  // Backed out: as it was. Nothing typed: find it in each worktree.
  setup.draft.envFile = file === null ? setup.draft.envFile : file || null;
  return file !== null;
}

const typeEnvFile = (setup: Setup, screen: Screen): Promise<string | null> =>
  screen.input(
    "Env file, relative to the worktree",
    setup.draft.envFile ?? "",
    async (value) => injectionProblem(value, setup.draft.envKey) ?? (await checkEnvFile(setup.worktreePath, value)).problem
  );

async function chooseEnvKey(setup: Setup, screen: Screen): Promise<boolean> {
  const key = await screen.input("Variable name", setup.draft.envKey, (value) => injectionProblem(null, value));
  setup.draft.envKey = key ?? setup.draft.envKey;
  return key !== null;
}

/** Which pg_dump/pg_restore: the ones found, or a folder of the user's. False when the user backed out. */
async function chooseTools(setup: Setup, screen: Screen): Promise<boolean> {
  const anywhere = setup.toolsFrom();
  const { serverMajor } = anywhere;
  const found = installedToolMajors(anywhere);
  const picked = await screen.choose<"folder" | "found">(
    "Which pg_dump and pg_restore?",
    serverMajor === null ? [] : [`Snapshots need version ${serverMajor}, the server's, or a newer one.`],
    [
      {
        label: hasOwnTools(anywhere.url) ? "The ones inside Branchkit" : "The ones on this machine",
        note: found.length > 0 ? `version ${found.join(", ")}` : "none found",
        value: "found",
      },
      { label: "Tools from another folder", note: setup.draft.pgBinDir, value: "folder" },
    ],
    setup.draft.pgBinDir ? 1 : 0
  );
  if (picked === "found") {
    setup.draft.pgBinDir = undefined;
    return true;
  }
  const dir =
    picked &&
    (await screen.input("Folder with pg_dump and pg_restore", setup.draft.pgBinDir ?? "", (value) => toolsFolderProblem(value, setup)));
  if (dir) {
    setup.draft.pgBinDir = toolsFolder(dir);
  }
  return Boolean(dir);
}

/** Whether the base may be on another machine. False when the user backed out. */
async function chooseRemote(setup: Setup, screen: Screen): Promise<boolean> {
  const allow = await screen.choose(
    "May the base database be on another machine?",
    ["Branchkit creates, replaces and drops databases on the base's server.", "Allow it only for a server whose data you can lose."],
    [
      { label: "No, refuse remote hosts", note: "the default", value: false },
      { label: "Yes, allow a remote host for this repo", value: true },
    ],
    setup.allowsRemote(setup.draft.base?.source ?? "picked") ? 1 : 0
  );
  if (allow === null) {
    return false;
  }
  await setup.chooseRemote(allow);
  return true;
}

/** What can be changed, by its place in the steps of {@link changeSomething}: all but what the project's file says. */
function changeChoices(setup: Setup, tools: string): Array<Choice<number>> {
  const { base, envFile, envKey } = setup.draft;
  const { fromProject } = setup;
  return [
    { label: "Base database", note: base?.name ?? "not found", value: 0 },
    ...(fromProject.envFile ? [] : [{ label: "Env file", note: envFile ?? `detected, ${setup.envFileShown()} here`, value: 1 }]),
    ...(fromProject.envKey ? [] : [{ label: "Variable", note: envKey, value: 2 }]),
    { label: "pg tools", note: tools, value: 3 },
    { label: "Remote hosts", note: setup.allowsRemote(base?.source ?? "picked") ? "allowed" : "refused", value: 4 },
  ];
}

async function changeSomething(setup: Setup, screen: Screen): Promise<void> {
  let last = 0;
  for (;;) {
    const { pgBinDir } = setup.draft;
    const steps = [pickBase, chooseEnvFile, chooseEnvKey, chooseTools, chooseRemote];
    const found = installedToolMajors(setup.toolsFrom(pgBinDir));
    const tools = process.env.BRANCHKIT_PG_DIR
      ? "from $BRANCHKIT_PG_DIR"
      : `${found.length > 0 ? `version ${found.join(", ")}` : "none found"}${pgBinDir ? `, with ${tilde(pgBinDir, homedir())}` : ""}`;
    const { envFile, envKey } = setup.fromProject;
    const choices = [...changeChoices(setup, tools), { label: "Done", value: steps.length }];
    const picked = await screen.choose<number>(
      "What do you want to change?",
      envFile || envKey ? [`What is from ${SETTINGS_FILENAME} is for everyone who works on this project: change it in that file.`] : [],
      choices,
      choices.map(({ value }) => value).indexOf(last)
    );
    if (picked === null || picked === steps.length) {
      return;
    }
    // Changed: on to Done. Backed out: stay where they were.
    const changed = await steps[picked](setup, screen);
    setup.changed ||= changed;
    last = changed ? steps.length : picked;
  }
}

/** The summary, until it is accepted (`saved`: the caller does that) or left. */
export async function confirmSummary(setup: Setup, terminal: Terminal, screen: Screen, firstRun: boolean): Promise<InitOutcome> {
  for (;;) {
    const summary = { ...(await setup.summary()), leave: firstRun ? "skip" : "cancel" };
    screen.draw(summaryLines(summary, screen.color, screen.width));
    const key = await terminal.readKey();
    // Not Esc: it means "back" in the menus above this, and one too many must not drop the changes.
    if (key.name === "q" || (key.ctrl && key.name === "c")) {
      return key.ctrl ? "interrupted" : "skipped";
    }
    if (key.name === "e") {
      await changeSomething(setup, screen);
    } else if (isEnter(key)) {
      const { base } = setup.draft;
      if (base === null) {
        await pickBase(setup, screen);
      } else if (base.problem !== null) {
        setup.draft.base = await setup.check(base.url, base.source, base.file);
      } else if (summary.envFileProblem === null) {
        // A base that --url switched to has not been through the change menu: say what it leaves, once.
        if (await switchBase(setup, screen, base)) {
          return "saved";
        }
      } else {
        await chooseEnvFile(setup, screen);
      }
    }
  }
}

/** Offer a fix while the installed pg tools can't serve the server. False when the user skipped it. */
export async function fixTools(setup: Setup, terminal: Terminal, screen: Screen): Promise<boolean> {
  let failed: string | null = null;
  for (let issue = setup.toolsIssue(); issue !== null; issue = setup.toolsIssue()) {
    const { found, install, serverMajor } = issue;
    const picked: "folder" | "install" | "skip" | null = await screen.choose<"folder" | "install" | "skip">(
      `Snapshots need pg_dump and pg_restore ${serverMajor} or newer`,
      [`${found[0].toUpperCase()}${found.slice(1)}. The server is ${serverMajor}.`, ...(failed === null ? [] : [failed])],
      [
        ...(install ? [{ label: "Install it now", note: install, value: "install" as const }] : []),
        { label: "Use tools from another folder", value: "folder" },
        { label: "Skip, set up without a snapshot", value: "skip" },
      ]
    );
    if (picked === "install" && install) {
      screen.draw([""]);
      terminal.leave();
      try {
        await withProgress(terminal, install, (onEvent) => runInstall(install, onEvent));
        failed = null;
      } catch (error) {
        failed = messageOf(error);
      } finally {
        terminal.enter();
      }
    } else if (picked === "folder") {
      const dir = await screen.input("Folder with pg_dump and pg_restore", "", (value) => toolsFolderProblem(value, setup));
      if (dir !== null) {
        setup.draft.pgBinDir = toolsFolder(dir);
        setup.save();
      }
    } else {
      return false;
    }
  }
  return true;
}

/** The directory that holds the tools: the one given, or its `bin`. */
const toolsFolder = (dir: string): string | undefined =>
  [...toolDirsByMajor([resolve(dir), join(resolve(dir), "bin")], majorOfTool).values()].at(0);

function toolsFolderProblem(dir: string, setup: Setup): string | null {
  const found = toolsFolder(dir);
  if (found === undefined) {
    return "There is no working pg_dump and pg_restore in that folder.";
  }
  const issue = localToolsIssue(setup.toolsFrom(found));
  return issue && `Those are version ${majorOfTool(join(found, "pg_dump"))}, and the server is ${issue.serverMajor}.`;
}
