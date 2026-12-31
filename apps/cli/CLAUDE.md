# apps/cli

The `branchkit` CLI. What each command does for its user is in `docs/`, at the top of the repo, what an agent is told in
`skills/branchkit/SKILL.md`. Most files say at the top what they are for.

## What goes where

- `commands/` reads the options, asks, calls an action and prints. `commands/target.ts` has what most commands start with: the
  database this checkout uses.
- `actions/` has what the commands and the view both do, when that is more than one call to core. An action never prints or asks: it
  returns what it did, and reports its steps as events.
- All of `view/`, which is bare `branchkit`, is pure but `execute.ts`, `plans.ts` and `view.ts`.
- `output/` never reads a database, a file or git.
- `program.ts` decides the exit code. It imports a command only when it runs, so `--help` stays fast.
- What the desktop app needs too goes to `packages/node` or `packages/core`. The engine of `merge` is in `packages/node` as well.

`output` and `actions` don't import from `commands` or `view`, and `commands` and `view` don't import from each other. Lint checks
that.

## Rules

- A new command or flag goes into `docs/commands.md` in the same change, and into the page in `docs/` about what it does.
  `docs.test.ts` fails when `commands.md` misses one, or when a page names one that doesn't exist.
- Which database a checkout uses is decided in `@branchkit/node/checkout`. What has to work without the server goes by the
  branch's record in git instead: the git hook (`commands/follow.ts`), and `run` and `env` while the primary checkout is on the base.
- After a question, check that the database is still the one that was shown: another terminal can have replaced it. Ask with
  `askAbout` in `commands/target.ts`, which does that, or call `assertSameDbs`. `prune` and `merge` have a check of their own.
- Every question looks the same: `io.confirm` for a yes or no, `io.choose` for a pick, and `output/question.ts` for one that is drawn
  another way. A yes or no is never a list of choices.
- With `--json`, nothing is asked and stdout is one object. When that is about one database, `database` is its name. `docs/json-output.md`
  has the keys of the commands that a script reads, and the integration tests fail when a result has others.
- An error that a script can get is a `RefusalError` or a `CodedError` with a code of `ERROR_CODES` in core's `errors.ts`. A script
  goes by it, so a code keeps its name and meaning. `docs/json-output.md` has them all, and `error-codes.test.ts` checks that.
- Anyone who can push a branch can change a project's `branchkit.json`, so it only has facts about the code. Nothing in it may
  connect to another server, drop anything or run a command, and the base is looked up with the main branch's copy.
- The program that people install runs on Bun, and the file for systems without one on Node 22, which CI checks. The tests run on Node
  too, so what only Bun understands stays in `scripts/one-file.mjs`.
- Most tests call `runCli` and start no program. `e2e/` is for what only shows in a shell or a real terminal: `test:e2e` runs it, and
  `test` doesn't.
