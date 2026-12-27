/**
 * What `init` offers once the setup is there: the agent skill, a line in .gitignore, and moving old URLs out of the way.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, posix } from "node:path";

import { execGit } from "@branchkit/node/exec-git";

import { DAYS_KEPT } from "../../actions/left-over";
import { allowCommands, commandsAllowed, noteTargets, SAFE_COMMANDS, writeNote } from "../../agents";
import { plural, wrap } from "../../output/text";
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
    if (picked !== "all" && picked !== "skill") {
      return done;
    }
    done.skill = installSkill().path;
    if (picked === "all") {
      try {
        done.allowedIn = allowCommands();
      } catch {
        // Settings it can't read are left as they are; the commands just ask.
      }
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
          note: targets.some((target) => target.create) ? `creates ${files}` : "eight lines at the end",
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
  const path = (await execGit(git)).stdout.trim();
  const rule = `/${posix.normalize(file)}`;
  mkdirSync(dirname(path), { recursive: true });
  const rules = existsSync(path) ? readFileSync(path, "utf8") : "";
  appendFileSync(path, `${rules === "" || rules.endsWith("\n") ? "" : "\n"}${rule}\n`);
  return path;
}

/**
 * Offer to have branches take their ids from the base, once, and only when it has ids that count up. Returns whether they
 * will. No is what happens without an answer too, but then the next `init` asks again.
 */
export async function offerSharedIds(setup: Setup, screen: Screen): Promise<boolean> {
  if (setup.draft.sharedIds !== undefined || !(await setup.canShareIds())) {
    return false;
  }
  const base = setup.baseName;
  const about = [
    "Branches that add rows side by side give them the same ids, and a merge then leaves rows behind.",
    `With one branch at a time, \`branchkit promote\` is enough: it replaces ${base} with a copy.`,
    `This adds a hidden function to ${base}, and a role to your Postgres server that can only count.`,
  ];
  const picked = await screen.choose(
    "Give new rows ids that no other branch uses? (experimental)",
    about.flatMap((text) => wrap(text, screen.width - 1)),
    [
      { label: "No", note: "adds nothing, and `branchkit config set shared-ids on` turns it on later", value: false },
      { label: "Yes", note: `branches that you make from now on take their ids from ${base}`, value: true },
    ]
  );
  if (picked === null) {
    return false;
  }
  setup.draft.sharedIds = picked;
  setup.save();
  return picked;
}

/** Offer to have `new` drop the databases that are left over, once. Returns whether it will. Without an answer the next `init` asks again. */
export async function offerAutoPrune(setup: Setup, screen: Screen): Promise<boolean> {
  if (setup.draft.autoPrune !== undefined) {
    return false;
  }
  const about = [
    "When a worktree or branch is gone, its database stays behind and takes up space.",
    "A database that is dropped is gone for good: there is no backup.",
  ];
  const picked = await screen.choose(
    "Drop left-over databases automatically?",
    about.flatMap((text) => wrap(text, screen.width - 1)),
    [
      {
        label: "No",
        note: "`branchkit prune` drops them when you want, and `branchkit config set auto-prune on` turns this on later",
        value: false,
      },
      { label: "Yes", note: `\`branchkit new\` drops one when its worktree or branch has been gone for ${DAYS_KEPT} days`, value: true },
    ]
  );
  if (picked === null) {
    return false;
  }
  setup.draft.autoPrune = picked;
  setup.save();
  return picked;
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
