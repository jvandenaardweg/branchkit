/**
 * The agent skill: a SKILL.md that teaches a coding agent this CLI. It ships INSIDE
 * the CLI so the skill and the binary can never be different versions — the
 * installer just runs `branchkit skill install`.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Injected by scripts/bundle.mjs (esbuild define) in the shipped bundle; dev runs
// read the file next to the sources.
declare const __BRANCHKIT_SKILL__: string | undefined;

export function skillMarkdown(): string {
  return typeof __BRANCHKIT_SKILL__ === "string"
    ? __BRANCHKIT_SKILL__
    : readFileSync(join(import.meta.dirname, "..", "skills", "branchkit", "SKILL.md"), "utf8");
}

export const skillPath = (home: string): string => join(home, ".claude", "skills", "branchkit", "SKILL.md");

/** Whether the installed skill is this CLI's own version of it. */
export function skillInstalled(home: string = homedir()): boolean {
  const path = skillPath(home);

  return existsSync(path) && readFileSync(path, "utf8") === skillMarkdown();
}

interface SkillInstall {
  /** The shared and other agents' skill directories now linked to {@link path}'s directory. */
  linked: string[];
  /** The installed SKILL.md (Claude Code's skill directory is the single source of truth). */
  path: string;
  /** Link targets left alone because something that is not a link already sits there. */
  skipped: string[];
}

/**
 * Write the skill for Claude Code and link the same directory into `~/.agents/skills`,
 * the folder Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot share. That one
 * is always linked: none of them has to have created it. Codex's and OpenCode's own
 * folders are linked too when those tools are installed; agents that read both show the
 * skill once. Idempotent; never replaces a real file or directory at a link target.
 */
export function installSkill(home: string = homedir(), env: Record<string, string | undefined> = process.env): SkillInstall {
  const path = skillPath(home);
  const skillDir = dirname(path);

  if (!existsSync(skillDir) && lstatSync(skillDir, { throwIfNoEntry: false })) {
    // A link to a folder that is gone, such as one into a removed ~/.agents: nothing can be made there.
    unlinkSync(skillDir);
  }

  mkdirSync(skillDir, { recursive: true });
  writeFileSync(path, skillMarkdown());

  const linked: string[] = [];
  const skipped: string[] = [];
  const agentHomes = [env.CODEX_HOME || join(home, ".codex"), join(home, ".config", "opencode")].filter((dir) => existsSync(dir));

  for (const agentHome of [join(home, ".agents"), ...agentHomes]) {
    const link = join(agentHome, "skills", "branchkit");

    if (existsSync(link) && realpathSync(link) === realpathSync(skillDir)) {
      // Already the same directory, whichever of the two is the link: replacing it could link it to itself.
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
