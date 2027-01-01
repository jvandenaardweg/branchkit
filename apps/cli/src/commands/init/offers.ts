/**
 * What `init` does once the setup is saved: keep the env file out of git, and offer the agent skill and to move old URLs.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { isIgnored, reposNotIgnoring } from "@branchkit/core/env-injection";
import { messageOf } from "@branchkit/core/errors";
import { execGit } from "@branchkit/node/exec-git";

import { allowCommands, commandsAllowed, noteTargets, writeNote } from "../../agents";
import { plural, wrap } from "../../output/text";
import { installSkill, skillInstalled } from "../../skill";
import type { Moved } from "./init";
import { movedText } from "./init-view";
import type { Screen } from "./screen";
import type { Setup } from "./setup";

/** What was set up for coding agents. */
export interface AgentSetup {
  allowedIn: string | null;
  noteIn: string[];
  skill: string | null;
}

/** Offer the note alone, for `files`. Null when the user backed out. */
const offerNote = (targets: ReturnType<typeof noteTargets>, files: string, screen: Screen): Promise<boolean | null> =>
  screen.confirm(
    `Add a note to ${files}?`,
    [
      "Agents read it in every session, so they ask about the database even without the skill.",
      "It is a file you commit, so your team gets it too.",
      targets.some((target) => target.create) ? `This creates ${files}.` : "This adds eight lines at the end.",
    ],
    true
  );

/**
 * Offer the agent skill, with the commands agents may run without asking and the note in the project's agent instructions. Where
 * the first two are in place, which is for every repo, only the note is offered. Nothing is asked when that is there too.
 */
export async function offerAgentSetup(setup: Setup, screen: Screen): Promise<AgentSetup> {
  const done: AgentSetup = { allowedIn: null, noteIn: [], skill: null };
  const targets = noteTargets(setup.worktreePath);
  const files = targets.map((target) => target.file).join(" and ");

  if (!(skillInstalled() && commandsAllowed())) {
    const picked = await screen.choose<"all" | "no" | "skill">(
      "Do you use an AI coding agent?",
      // Wrapped, so that what a yes changes is never cut off.
      [
        "It then asks you before its work touches the database: a branched database, or the shared one?",
        `Yes installs the Branchkit skill and lets Claude Code run its safe commands without asking${files && `. It also puts a note in ${files}, for you to commit`}.`,
      ].flatMap((text) => wrap(text, screen.width - 1)),
      [
        { label: "Yes, set it up", value: "all" },
        { label: "Only the skill", note: "changes nothing in this project", value: "skill" },
        { label: "No", note: "`branchkit skill install` does it later", value: "no" },
      ]
    );

    if (picked !== "all" && picked !== "skill") {
      return done;
    }

    done.skill = installSkill().path;

    if (picked === "skill") {
      return done;
    }

    try {
      done.allowedIn = allowCommands();
    } catch {
      // Settings it can't read are left as they are; the commands just ask.
    }
  } else if (targets.length === 0 || !(await offerNote(targets, files, screen))) {
    return done;
  }

  done.noteIn = writeNote(setup.worktreePath);

  return done;
}

/**
 * Keep an env file that git would pick up out of it: the file gets a connection string. The rule goes into the repo's own
 * exclude file, which its worktrees share and no commit carries. Returns what to say about it, or null when nothing had to change.
 */
export async function ignoreEnvFile(setup: Setup): Promise<string | null> {
  const file = setup.envFileShown();
  const repos = reposNotIgnoring(setup.worktreePath, file);

  if (repos.length === 0) {
    return null;
  }

  const excludes: string[] = [];

  for (const { file: inRepo, repo } of repos) {
    const git = ["-C", repo, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"];
    const path = (await execGit(git)).stdout.trim();
    // A folder such as `[id]` is a pattern to git otherwise, and git reads a rule without the spaces at its end.
    const rule = `/${inRepo.replace(/[\\*?[\]]| (?= *$)/g, "\\$&")}`;

    mkdirSync(dirname(path), { recursive: true });
    const rules = existsSync(path) ? readFileSync(path, "utf8") : "";

    appendFileSync(path, `${rules === "" || rules.endsWith("\n") ? "" : "\n"}${rule}\n`);
    excludes.push(path);
  }

  // A rule in .gitignore that takes the file along goes before one in the exclude file.
  return isIgnored(setup.worktreePath, file)
    ? `Git now ignores ${file}, by a line in ${excludes.join(" and ")}`
    : `Git still does not ignore ${file}, which gets the connection string: a rule in .gitignore takes it along. Change that before you commit`;
}

/**
 * {@link ignoreEnvFile} for a run without questions, where nobody sees the summary first. A file that the project's own
 * `branchkit.json` names stays as it is: nobody here chose it, and `new` says to add it to `.gitignore` for everyone. What goes
 * wrong is said and not thrown: the setup is saved by then, and a script would take the error for a setup that failed.
 */
export async function ignoreEnvFileUnasked(setup: Setup): Promise<string | null> {
  if (setup.fromProject.envFile) {
    return null;
  }

  const unchanged = (error: unknown): string =>
    `Git does not ignore ${setup.envFileShown()} yet, which gets the connection string: ${messageOf(error)}. Add it to .gitignore before you commit`;

  return ignoreEnvFile(setup).catch(unchanged);
}

/**
 * After a switch of env file or variable: offer to move each worktree's connection string along, so the old
 * line does not stay behind. Asked every time; no is the answer that changes nothing.
 */
export async function offerMove(setup: Setup, screen: Screen): Promise<Moved | null> {
  const lines = await setup.oldEnvLines();

  if (lines.length === 0) {
    return null;
  }

  const { from, to } = movedText(lines);

  const go = await screen.confirm(
    `Remove the old ${from.replace(" in ", " line from ")}?`,
    [
      `${plural(lines.length, "worktree")} still ${lines.length === 1 ? "has" : "have"} it, from before this change.`,
      `${lines.length === 1 ? "It gets" : "Each gets"} ${to} first, so its app stays on its database.`,
      "A file that is empty after that is removed too.",
    ],
    true
  );

  const moved = go ? await setup.moveEnvLines(lines) : 0;

  return { kept: go ? lines.length - moved : 0, moved, to };
}
