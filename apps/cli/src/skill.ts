/**
 * The agent skill: a SKILL.md that teaches a coding agent this CLI. It ships INSIDE
 * the CLI so the skill and the binary can never be different versions — the
 * installer just runs `branchkit skill install`.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Injected by scripts/bundle.mjs (esbuild define) in the shipped bundle; dev runs
// read the file next to the sources.
declare const __BRANCHKIT_SKILL__: string | undefined;

export function skillMarkdown(): string {
  return typeof __BRANCHKIT_SKILL__ === "string"
    ? __BRANCHKIT_SKILL__
    : readFileSync(join(import.meta.dirname, "..", "skill", "SKILL.md"), "utf8");
}

export const skillPath = (home: string): string => join(home, ".claude", "skills", "branchkit", "SKILL.md");

/** Whether the installed skill is this CLI's own version of it. */
export function skillInstalled(home: string = homedir()): boolean {
  const path = skillPath(home);
  return existsSync(path) && readFileSync(path, "utf8") === skillMarkdown();
}

export interface SkillInstall {
  /** Other agents' skill directories now linked to {@link path}'s directory. */
  linked: string[];
  /** The installed SKILL.md (Claude Code's skill directory is the single source of truth). */
  path: string;
  /** Link targets left alone because something that is not a link already sits there. */
  skipped: string[];
}

/**
 * Write the skill for Claude Code and link the same directory into Codex's and
 * OpenCode's skill directories when those tools are installed. Idempotent; never
 * replaces a real file or directory at a link target.
 */
export function installSkill(home: string = homedir(), env: Record<string, string | undefined> = process.env): SkillInstall {
  const path = skillPath(home);
  const skillDir = dirname(path);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(path, skillMarkdown());

  const linked: string[] = [];
  const skipped: string[] = [];
  for (const agentHome of [env.CODEX_HOME || join(home, ".codex"), join(home, ".config", "opencode")]) {
    if (!existsSync(agentHome)) {
      continue;
    }
    const link = join(agentHome, "skills", "branchkit");
    if (existsSync(dirname(link)) && realpathSync(dirname(link)) === realpathSync(dirname(skillDir))) {
      // Its skills folder is Claude's own: the skill is there already, and a link would replace it with itself.
      linked.push(link);
      continue;
    }
    const existing = lstatSync(link, { throwIfNoEntry: false });
    if (existing && !existing.isSymbolicLink()) {
      skipped.push(link);
      continue;
    }
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { force: true });
    symlinkSync(skillDir, link);
    linked.push(link);
  }
  return { linked, path, skipped };
}
