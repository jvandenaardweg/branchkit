# packages/node

What reads git, connects to Postgres and runs its tools, for both CLIs and the desktop app. It is bundled into both CLIs, so it
never imports Electron. Core doesn't import `pg`: what needs that is here. Most files in `src/` say at the
top what they are for.

## Which function to use

- **Which database a checkout uses**: `settleCheckout` in `checkout.ts` for a command that acts on it, `readCheckout` for one that
  only looks, `judgeCheckout` when you have the lists already. Don't work it out from a branch, a token or a file.
- **Which databases are left over**: `leftOverDbs`. Before you give a list of databases to core's `matchWorktreeDb`,
  `assignWorktreeDbs` or `judgeOrphans`, put it through `seenFromClone`: that marks the ones that another clone still uses,
  or whose branch was deleted.
- **Which worktrees there are**: `worktree-records.ts` when something gets dropped, as it throws on a record it can't read. The
  listings in `worktree-link.ts` leave such a worktree out, so they are only for showing.
- **Running git**: `execGit`, or `askGit` for a question that may fail.
- **A context for core's operations**: `createWorktreeOpsContext`, so that the CLIs and the app are set up the same.

Only a command that links a database gives a branch an id. One that only looks writes none.

No command fails because a token or an id can't be written to git: then the branch's name decides. `branch.<name>.branchkitdb`
is the exception, as a branch in the primary checkout has no other link to its database.

`snapshot-sync.ts`, `shared-counters.ts` and `merge/` are only used by `apps/cli`. Core has to work without them, as it does in the app.

## Shared counters

Experimental, and off unless the user turned it on.

- An insert never fails because of them, and nothing of them shows up in a dump of the schema.
- The triggers run with the rights of whoever adds the row. What needs a superuser is in functions that touch no table of the project.

## Merge

- An id never changes, and nothing is written while a conflict is open.
- **The target commits before the start does.** A merge that is cut short in between is finished by the next one.
- **What the target can't take doesn't go into the start either.** Otherwise the next merge the other way deletes it in the source.
- **Rows from before `syncPoint` in the start or `startPoint` on the branch are taken to be unchanged, without reading them.** When
  something makes that untrue, remove the point: then all rows are compared.
- **An undo has to know every later merge into that database, from any branch.** `merges` in the database's comment names them, and
  the undo refuses when the start of one of them no longer keeps it.
- **A new rule goes into `testing/merge-oracle.ts` too.** That is a second merge that shares no code with this one, and
  `merge-random.integration.test.ts` compares the two. How to run that test for longer is at the top of it.
- Its SQL has to work on Postgres 13, the oldest version we support. CI tests that.
