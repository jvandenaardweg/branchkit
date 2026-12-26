# packages/node

What reads git, connects to Postgres and runs its tools, for both CLIs and the desktop app. It is bundled into both CLIs, so it
never imports Electron. Core doesn't import `pg` outside its tests: what needs that is here. Most files in `src/` say at the top
what they are for.

## Which function to use

- **Which database a checkout uses**: `settleCheckout` in `checkout.ts` for a command that acts on it, `readCheckout` for one that
  only looks, `judgeCheckout` when you have the lists already. Don't work it out from a branch, a token or a file. `worktreeDbAt` and
  `listedWorktreeDb` are only for the desktop app and its CLI.
- **Which databases are left over**: `leftOverDbs` to show them, also those that are pinned or in use. `judgeBranchDbs` leaves those
  out when you give it the open connections: the CLI goes by that one before it drops any.
- **Whether a worktree is gone**: `worktree-records.ts`, which throws on a record it can't read. The lists of `worktree-link.ts` go
  on without it, so don't conclude from those that a worktree is gone.
- **Running git**: `execGit`, or `askGit` for a question that may fail.
- **A context for core's operations**: `createWorktreeOpsContext`, so that the CLIs and the app are set up the same.

A sandbox can keep us from writing a token or an id to git. A command then goes on by the name of the branch. The exception is a
branch in the primary checkout: only git says which database it has, so `recordBranchDb` throws.

`snapshot-sync.ts`, `shared-counters.ts` and `merge/` are only for `apps/cli`. Don't import them in `worktree-ops-factory.ts`, which the
desktop app uses too: it would then bundle `pg-copy-streams` for nothing. Core has to work without them.

## Shared counters

Experimental, and off unless the user turned it on.

- An insert never fails because of them, and nothing of them shows up in a dump of the schema.
- The triggers run with the rights of whoever adds the row. What needs a superuser is in functions that touch no table of the project.

## Merge

A merge brings the changes of the source to the target. What changed is what differs from the start: the copy of the data that the
branch began with.

- An id never changes, and no row is written while a conflict is open.
- **A merge commits the target first, and then the start.** When it is cut short in between, the next one finishes it. An undo does
  it the other way around, so that it can be done again.
- **A row that the target can't take doesn't go into the start either.** Otherwise the next merge the other way deletes it in the
  source. A deletion that the target can't take does go in: that is how the source gets the row back.
- **A point says from when on rows can differ from the start**: `syncPoint` for those of the base, `startPoint` for those of the
  branch. Older rows count as unchanged. When something makes a point untrue, remove it: then all rows are compared.
- **An undo has to know every later merge into that database, from any branch.** `merges` in the database's comment names them, and
  the undo refuses when the start of one of them no longer keeps it.
- **`loose-ids.ts` guesses from names and numbers**, so it only warns and is never a conflict. Its warnings do count for `--plan`:
  a merge that was approved without one stops when it comes up.
- **A new rule goes into `testing/merge-oracle.ts` too.** That is a second merge that shares no code with this one, and
  `merge-random.integration.test.ts` compares the two. How to run that test for longer is at the top of it.
- Its SQL has to work on Postgres 13, the oldest version we support. CI tests that.
