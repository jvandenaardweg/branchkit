import antigravity from "./logos/antigravity.svg?inline";
import claudeCode from "./logos/claude-code.svg?inline";
import codex from "./logos/codex.svg?inline";
import github from "./logos/github.svg?inline";
import grokBuild from "./logos/grok-build.svg?inline";
import openCode from "./logos/opencode.svg?inline";

/** The agents in the row under the title. In the picture they take turns, after "your agent". Sizes make the logos look equally large. Never recolour or reshape a logo. */
export const AGENTS = [
  { name: "Claude Code", logo: claudeCode, width: 36, height: 36 },
  { name: "Codex", logo: codex, width: 35, height: 35 },
  { name: "Grok Build", logo: grokBuild, width: 32, height: 36 },
  { name: "Antigravity", logo: antigravity, width: 46, height: 46 },
  { name: "OpenCode", logo: openCode, width: 43, height: 43 },
  { name: "GitHub Copilot", logo: github, width: 34, height: 34 },
];
