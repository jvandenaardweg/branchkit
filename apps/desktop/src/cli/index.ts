/**
 * pg-worktrees — the unified, Docker-free CLI over the same core operations the
 * desktop app runs, against the app-bundled pg binaries. Installed onto PATH as
 * a shim by the app ("Install command-line tool"); typed by humans and invoked
 * by editor/agent worktree hooks alike. All routing/help lives in ./program.
 */
import { runCli } from "./program";

/* v8 ignore start -- process bootstrap: exercised via runCli in tests, never under import */
runCli(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    // runCli never rejects by contract; this is a belt-and-braces crash report.
    process.stderr.write(`pg-worktrees: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
);
/* v8 ignore stop */
