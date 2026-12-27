export const REPO = "https://github.com/jvandenaardweg/branchkit";
export const SITE = "https://branchkit.dev";
export const INSTALL = `curl -fsSL ${SITE}/install.sh | sh`;
/** What a visitor pastes into their coding agent. */
export const PROMPT = `Install the branchkit CLI with \`${INSTALL}\`, then run \`branchkit skill\` and follow it whenever work touches the database. If this project uses Postgres, offer to give this branch its own copy now.`;

export type CopyKind = "prompt" | "install";
/** The two ways to install it, in the words that every page has for them. */
export const INSTALLS: Record<CopyKind, { name: string; text: string; button: string }> = {
  prompt: { name: "With your coding agent", text: PROMPT, button: "Copy install prompt" },
  install: { name: "In your terminal", text: INSTALL, button: "Copy install command" },
};
/** The ways that an article offers: both, or `only` one. */
export const waysToInstall = (only?: CopyKind): CopyKind[] => (only ? [only] : ["prompt", "install"]);
