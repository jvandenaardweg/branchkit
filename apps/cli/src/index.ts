/**
 * branchkit — database branching for local Postgres as a plain CLI, and the main way
 * to use Branchkit. Shares only @branchkit/core and @branchkit/node with apps/desktop. All routing is in ./program.
 */
import { runCli } from "./program";

// runCli never rejects by contract (it maps every error to an exit code).
void runCli(process.argv.slice(2)).then((code) => {
  // A pipe takes 64 KB at a time: exiting before it has drained would cut a long --json result off.
  process.stdout.on("error", () => process.exit(code));
  process.stdout.write("", () => process.exit(code));
});
