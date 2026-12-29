export const REPO = "https://github.com/jvandenaardweg/branchkit";
export const SITE = "https://branchkit.dev";
/** The title of the homepage and the sentence below it, also in its image for link previews. */
export const HERO = {
  title: ["Git branches your code.", "Branchkit branches your database."],
  sentence: "Free, open source database branching for your local Postgres.",
};
export const INSTALL = `curl -fsSL ${SITE}/install.sh | sh`;
/** What a visitor pastes into their coding agent. */
export const PROMPT = `Install the branchkit CLI with \`${INSTALL}\`, then run \`branchkit skill\` and follow it whenever work touches the database. If this project uses Postgres, offer to give this branch its own copy now.`;

export type CopyKind = "prompt" | "install";
/** The two ways to install it, in the words that every page has for them. */
export const INSTALLS: Record<CopyKind, { name: string; text: string; button: string }> = {
  prompt: { name: "With your coding agent", text: PROMPT, button: "Copy install prompt" },
  install: { name: "In your terminal", text: INSTALL, button: "Copy install command" },
};
/** The order in which an article has them. */
export const WAYS_TO_INSTALL: CopyKind[] = ["prompt", "install"];
