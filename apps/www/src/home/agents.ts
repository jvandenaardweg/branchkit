import antigravity from "./logos/antigravity.svg?inline";
import claudeCode from "./logos/claude-code.svg?inline";
import codex from "./logos/codex.svg?inline";
import github from "./logos/github.svg?inline";
import grokBuild from "./logos/grok-build.svg?inline";
import openCode from "./logos/opencode.svg?inline";

/**
 * A logo goes on the live site once its owner allows it: replace its `waiting` with `true`. Until
 * then the picture keeps its own icon there and only the name changes. `pnpm dev` shows them all.
 * Never recolour or reshape a logo.
 */
const waiting = import.meta.env.DEV;

/** The agents that take turns in the picture, after "your agent". Sizes make the logos look equally large. */
export const AGENTS = [
  { name: "Claude Code", logo: waiting && claudeCode, width: 36, height: 36 },
  { name: "Codex", logo: waiting && codex, width: 35, height: 35 },
  { name: "Grok Build", logo: waiting && grokBuild, width: 32, height: 36 },
  { name: "Antigravity", logo: waiting && antigravity, width: 46, height: 46 },
  { name: "OpenCode", logo: waiting && openCode, width: 43, height: 43 },
  { name: "GitHub Copilot", logo: waiting && github, width: 34, height: 34 },
];
