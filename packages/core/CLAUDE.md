# packages/core

Names, migration checks and the operations on a database that both CLIs and the desktop app share. Most files in `src/` say at
the top what they are for.

## Which function to use

Each of these takes the place of a shorter way that looks right and isn't.

- **Which database of its own a worktree has**: `matchWorktreeDb`, or `assignWorktreeDbs` for a list. Not `devDbNameForBranch` on
  its own: a branch can be renamed, and then its database keeps the old name. One with a long name can also have the name that an older version gave it, which
  `dbNameOfBranch` knows. They don't know when a checkout works on the base:
  outside core, use `checkout.ts` in `packages/node`.
- **What the branch of a database is called now**: `branchNow`. Not `worktreeBranch` in its record, which is the name from when that
  was written.
- **Which databases may be dropped together**: `judgeOrphans`, which skips one when in doubt. `findOrphanDbNames` only says that no
  live worktree claims a database, and that can be wrong for a moment.
- **All databases of a project, to uninstall it**: `listProjectDbs`, and `dropProjectDbs` to drop them. `listManagedDbs` goes by the
  name alone for the snapshot and leaves out the checkpoints.
- **What kind of database it is**: compare with `baseDbName` and ask `isBackupDbName` first, as the base and a backup can have no
  record, or an old one. Then `kindOf`, and not the name: a database without a record can be the user's own.
- **Giving a worktree its database**: `provisionWorktreeDb`, also from a hook, so that they all do the same.
- **Whether a promote is allowed**: `assertPromoteSafe`. `readMigrationStatus` is for showing how the migrations stand, with the
  words and colors of `promote-presentation.ts`.
- **A guard that says no**: throw a `RefusalError`, and recognize one with `isRefusalError`. Never go by the text of a message.
- **Running git**: `gitProgram` with `gitEnv`, or `execGit` in `packages/node`. In a git hook, git's own variables would send the
  command to another repository, and Apple's `/usr/bin/git` makes every call take twice as long.

## Changing a database (`worktree-ops.ts`)

- **Never fill a database under the name that people use.** Finish the copy under a staging name, then rename it in one
  transaction, as `swapInBase` and `installCopy` do. When that fails or is killed, the old database is still there.
- **What copies or replaces a branch's database holds `withBranchLock`. What builds, replaces or clones the snapshot holds
  `withSnapshotLock`.** Take the branch's lock first and the snapshot's inside it: the other way around, two commands can wait for
  each other forever. Neither can be taken twice, so code inside one calls the functions without a lock, such as
  `refreshSnapshotLocked`.
- **The snapshot is also the data that branches began with**, and a merge compares with that. So when its data changes, it gets a new
  `startId`, and the old data is kept as `start_…` for as long as a branch or checkpoint refers to it. Call `dropUnusedStarts` after
  whatever removes such a reference. Other branches can have begun with the same data, so a merge changes it only through
  `privateStart`. Only the undo of a merge into the base changes it for all of them, with `withStartCopies`.
- **A copy doesn't have everything.** What `ALTER DATABASE … SET` put on a database is in no copy, and neither are its own owner and
  privileges. A dump also leaves out those of everything in it. `copyDbSettings` and `db-grants.ts` put them back.
- **What drops or replaces a branch's database leaves a pinned one alone, and refuses the names of the base and the snapshot.** Only
  `purgeProjectDbs` drops pinned ones too, after the user confirmed to delete the whole project from the app.

## What the app's window imports

The renderer has no Node. It imports `worktree-naming`, `injection-settings`, `promote-presentation` and `project-schema`, so these, and
what they import, don't use Node or a package. The one exception is zod in `project-schema`. From the other files the renderer takes
types only.
