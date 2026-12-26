export const REPO = "https://github.com/jvandenaardweg/branchkit";
export const SITE = "https://branchkit.dev";
export const INSTALL = `curl -fsSL ${SITE}/install.sh | sh`;
/** What a visitor pastes into their coding agent. */
export const PROMPT = `Install the branchkit CLI with \`${INSTALL}\`, then run \`branchkit skill\` and follow it whenever work touches the database. If this project uses Postgres, offer to give this branch its own copy now.`;

export type CopyKind = "prompt" | "install";
/** The two ways to install it. Every article offers both, in these words. */
export const INSTALLS: { kind: CopyKind; name: string; text: string; button: string }[] = [
  { kind: "prompt", name: "With your coding agent", text: PROMPT, button: "Copy install prompt" },
  { kind: "install", name: "In your terminal", text: INSTALL, button: "Copy install command" },
];
