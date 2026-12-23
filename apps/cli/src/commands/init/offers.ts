/**
 * What `init` offers once the setup is there: the agent skill, a line in .gitignore, and moving old URLs out of the way.
 */
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, posix } from "node:path";
import { promisify } from "node:util";

import { allowCommands, commandsAllowed, noteTargets, SAFE_COMMANDS, writeNote } from "../../agents";
import { plural } from "../../output/text";
import { installSkill, skillInstalled } from "../../skill";
import type { Moved } from "./init";
import { movedText } from "./init-view";
import type { Screen } from "./screen";
import { checkEnvFile, type Setup } from "./setup";

/** What was set up for coding agents. */
export interface AgentSetup {
  allowedIn: string | null;
  noteIn: string[];
  skill: string | null;
}

/**
 * Offer the agent skill, with the commands agents may run without asking, unless both are in place;
 * then the note in the project's agent instructions, unless it is there.
 */
export async function offerAgentSetup(setup: Setup, screen: Screen): Promise<AgentSetup> {
  const done: AgentSetup = { allowedIn: null, noteIn: [], skill: null };
  if (!(skillInstalled() && commandsAllowed())) {
    const picked = await screen.choose<"all" | "skill" | "skip">(
      "Do you use an AI coding agent?",
      ["The Branchkit skill tells it to ask you before its work touches the database:", "a branched database, or the shared one?"],
      [
        {
          label: "Install the skill and allow its safe commands",
          note: `in every repo, Claude Code may run ${SAFE_COMMANDS.join(", ")} without asking`,
          value: "all",
        },
        {
          label: "Install the skill only",
          note: "for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot",
          value: "skill",
        },
        { label: "Skip", note: "`branchkit skill install` does it later", value: "skip" },
      ]
    );
    if (picked === "all" || picked === "skill") {
      done.skill = installSkill().path;
    }
    if (picked === "all") {
      try {
        done.allowedIn = allowCommands();
      } catch {
        // Settings it can't read are left as they are; the commands just ask.
      }
    }
    if (picked !== "all" && picked !== "skill") {
      return done;
    }
  }
  const targets = noteTargets(setup.worktreePath);
  if (targets.length > 0) {
    const files = targets.map((target) => target.file).join(" and ");
    const add = await screen.choose(
      `Add a note to ${files}?`,
      [
        "Agents read it in every session, so they ask about the database even without the skill.",
        "It is a file you commit, so your team gets it too.",
      ],
      [
        {
          label: "Yes, add it",
          note: targets.some((target) => target.create) ? `creates ${files}` : "seven lines at the end",
          value: true,
        },
        { label: "No", value: false },
      ]
    );
    if (add) {
      done.noteIn = writeNote(setup.worktreePath);
    }
  }
  return done;
}

/**
 * Offer to keep an env file that git would pick up out of it: the file gets a connection string. The rule goes
 * into the repo's own exclude file, which its worktrees share and no commit carries. Returns that file.
 */
export async function offerIgnore(setup: Setup, screen: Screen): Promise<string | null> {
  const file = setup.envFileShown();
  const { ignored, problem } = await checkEnvFile(setup.worktreePath, file);
  if (ignored || problem !== null) {
    return null;
  }
  const add = await screen.choose(
    `Keep ${file} out of git?`,
    ["It will hold your database URL, and git does not ignore it yet."],
    [
      { label: "Yes, ignore it in this repo", note: "one line in .git/info/exclude, nothing to commit", value: true },
      { label: "No, leave it", note: "add it to .gitignore yourself", value: false },
    ]
  );
  if (!add) {
    return null;
  }
  const git = ["-C", setup.worktreePath, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"];
  const path = (await promisify(execFile)("git", git)).stdout.trim();
  const rule = `/${posix.normalize(file)}`;
  mkdirSync(dirname(path), { recursive: true });
  const rules = existsSync(path) ? readFileSync(path, "utf8") : "";
  appendFileSync(path, `${rules === "" || rules.endsWith("\n") ? "" : "\n"}${rule}\n`);
  return path;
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
  const go = await screen.choose(
    `Remove the old ${from.replace(" in ", " line from ")}?`,
    [
      `${plural(lines.length, "worktree")} still ${lines.length === 1 ? "has" : "have"} it, from before this change.`,
      `${lines.length === 1 ? "It gets" : "Each gets"} ${to} first, so its app stays on its database.`,
    ],
    [
      { label: "Yes, move it", note: "write the new line, then remove the old one, and a file it leaves empty", value: true },
      { label: "No, leave it", note: "nothing in the worktrees changes", value: false },
    ]
  );
  const moved = go ? await setup.moveEnvLines(lines) : 0;
  return { kept: go ? lines.length - moved : 0, moved, to };
}
