# apps/cli

The `branchkit` CLI. What each command does for its user is in `README.md`, what an agent is told in `skill/SKILL.md`. Most
files say at the top what they are for.

## What goes where

- `commands/` reads the options, asks, calls an action and prints. `commands/target.ts` has what most commands start with: the
  database this checkout uses.
- `actions/` changes something, for the commands and the view alike. An action never prints or asks: it returns what it did, and
  reports steps and `warning:`/`note:` lines as events.
- `view/` is bare `branchkit`. All but `execute.ts` and `view.ts` are pure.
- `output/` writes things as lines of text. It never reads a database, a file or git.
- `program.ts` is the one place that ends the program with an exit code. It imports a command only when it runs, so `--help` stays fast.
- What only one app needs stays in that app. What the desktop app needs too goes to `packages/node` or `packages/core`.

`output` and `actions` don't import from `commands` or `view`, and `commands` and `view` don't import from each other. No check
looks at that.

## Rules

- A new command or flag goes into `README.md` in the same change, and into `docs/commands.md` when people use it every day.
- Which database a checkout uses is decided in `@branchkit/node/checkout`. What has to work without the server goes by the
  branch's record in git instead: the git hook (`commands/follow.ts`), and `run` and `env` while the primary checkout is on the base.
- After a question, check that the database is still the one that was shown: another terminal can have replaced it. `askAbout` in
  `commands/target.ts` does that, with `actions/same-db.ts`.
- With `--json`, stdout is one object, `database` is the name of the database it is about, and nothing is asked: `runCli` sees to
  that. "JSON output" in `README.md` has the keys of the commands that a script reads, and the integration tests fail when a
  result has others.
- An error that can reach a user is a `RefusalError` or a `CodedError` with a code of `ERROR_CODES` in core's `errors.ts`. A script
  goes by it, so a code keeps its name and meaning. "Error codes" in `README.md` has them all, and `error-codes.test.ts` checks that.
- Anyone who can push a branch can change a project's `branchkit.json`, so it only has facts about the code. Nothing in it may
  connect to another server, drop anything or run a command, and the base is looked up with the main branch's copy.
- The program that people install runs on Bun, and the file for systems without one on Node 22, which CI checks. The tests run on Node
  too, so what only Bun understands stays in `scripts/one-file.mjs`.
- Most tests call the commands in their own process. `e2e/` is for what only shows in a shell or a real terminal, and only
  `test:e2e` runs it.
