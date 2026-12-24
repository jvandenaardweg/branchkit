export const REPO = "https://github.com/jvandenaardweg/branchkit";
export const SITE = "https://branchkit.dev";
export const INSTALL = `curl -fsSL ${SITE}/install.sh | sh`;
/** What a visitor pastes into their coding agent. The full path, because the agent's shell started before the install changed PATH. */
export const PROMPT = `Install the branchkit CLI with \`${INSTALL}\`, then run \`~/.local/bin/branchkit skill\` and follow it whenever work touches the database. If this project uses Postgres, offer to give this branch its own copy now.`;
