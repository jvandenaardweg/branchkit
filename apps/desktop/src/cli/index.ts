/**
 * branchkit-desktop — the unified, Docker-free CLI over the same core operations the
 * desktop app runs, against the app-bundled pg binaries. Installed onto PATH as
 * a shim by the app ("Install command-line tool"); typed by humans and invoked
 * by editor/agent worktree hooks alike. All routing/help lives in ./program.
 */
import { runCli } from "./program";

/* v8 ignore start -- process bootstrap: exercised via runCli in tests, never under import */
// runCli never rejects by contract (it maps every error to an exit code).
void runCli(process.argv.slice(2)).then((code) => process.exit(code));
/* v8 ignore stop */
