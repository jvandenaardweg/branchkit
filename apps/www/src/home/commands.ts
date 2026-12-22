export const REPO = "https://github.com/jvandenaardweg/branchkit";
export const SITE = "https://branchkit.dev";
export const INSTALL = `curl -fsSL ${SITE}/install.sh | sh`;
export const SKILL_INSTALL = "branchkit skill install";
/** What a visitor pastes into their coding agent. */
export const PROMPT = `Install the branchkit CLI with \`${INSTALL}\`, then run \`branchkit skill\` and follow it whenever work touches the database.`;
