# apps/cli

The `branchkit` CLI. What each command does for its user is in `README.md`, what an agent is told in `skill/SKILL.md`.

## Where things are

- `program.ts`: the verbs and their options, and the one place that ends the program with an exit code. It imports a command only when it runs, so `--help` stays fast.
- `commands/<verb>.ts`: mostly a file per verb (`env` is in `run.ts`; `program.ts` has `skill` and `hook` itself). It
  reads its options, asks, calls an action and prints. `commands/target.ts` has what most of them start with: the database this
  checkout uses. `commands/init/` is the guided setup, one file per part.
- `actions/`: what changes something (create, reset, drop, promote, stay on the base, write the env file). The commands and the view
  both call these. An action never prints or asks: it returns what it did and reports steps and `warning:`/`note:` lines as events.
  `same-db.ts` is for what asks first: whether a database is still the one that was shown. A command gets that from `askAbout`
  in `commands/target.ts`.
- `view/`: bare `branchkit`. `actions.ts` has what a row offers, `execute.ts` does it, `frame.ts` and `details.ts` lay it out, and
  `view.ts` is the loop. All but `execute.ts` and `view.ts` are pure.
- `output/`: how things are written, as lines of text. It never reads a database, a file or git.
- `project-tree.ts`: every database of the project with its worktree and migrations, for `tree`, `status` and the view.
- The other files at the top each know one thing: the connection (`context.ts`), what can be set and how that is saved
  (`settings.ts`), which settings hold in a checkout (`checkout-settings.ts`: the project's own `branchkit.json` over what
  `init` saved), env files (`env-refs.ts`), the migration folders that are not checked (`migration-folders.ts`), the pg tools
  (`pg-tools.ts`), and so on.
- `testing/`: what the tests share. Most tests call the commands in their own process. Those in `e2e/` run them as a user does,
  typed in a shell or in a real terminal, for what only shows there. Only `test:e2e` runs those.
- `scripts/`: `one-file.mjs` makes the program that people install, one per system, with Bun and with pg tools of its own
  (`own-tools.ts`). `bundle.mjs` makes the file for Node, for systems without a program and for updates from 0.2.0, and lays
  out the release. That file has to run on Node 22, which CI checks. What only Bun understands stays in `one-file.mjs`, as the
  tests and the file for Node run on Node.
  `test-on-mac.sh` is how CI tests a program on a Mac, without Docker.

`output` and `actions` don't import from `commands` or `view`, and `commands` and `view` don't import from each other.

## Rules

- A new command or flag goes into `README.md` in the same change, and into `docs/commands.md` when people use it every day.
- Which database a checkout uses is decided in `@branchkit/node/checkout`. What has to work without the server goes by the
  branch's record in git instead: the git hook (`commands/follow.ts`), and `run` and `env` while the primary checkout is on the base.
- With `--json`, stdout is one object, `database` is the name of the database it is about, and nothing is asked: `runCli` sees to
  that. "JSON output" in `README.md` has the keys of the commands that a script reads, and the integration tests fail when a
  result has others.
- An error that can reach a user is a `RefusalError` or a `CodedError` with a code of `ERROR_CODES` in core's `errors.ts`. A script
  goes by it, so a code keeps its name and meaning. "Error codes" in `README.md` has them all, and `error-codes.test.ts` checks that.
- Anyone who can push a branch can change a project's `branchkit.json`, so it only has facts about the code. Nothing in it may
  connect to another server, drop anything or run a command, and the base is looked up with the main branch's copy.
- What only one app needs stays in that app. What the desktop app needs too goes to `packages/node` or `packages/core`.
