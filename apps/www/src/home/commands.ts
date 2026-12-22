export const REPO = "https://github.com/jvandenaardweg/branchkit";
export const DOWNLOADS = `${REPO}/releases/latest/download`;
export const INSTALL = `curl -fsSL ${DOWNLOADS}/install.sh | sh -s -- --yes`;
export const SKILL_INSTALL = "branchkit skill install";
export const SITE = "https://branchkit.dev";
/** What a visitor pastes into their coding agent. */
export const PROMPT = `Install the branchkit CLI with \`${INSTALL}\`, then run \`branchkit skill\` and follow it whenever work touches the database.`;
