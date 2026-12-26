# packages/core

Names, migration checks and everything that is done to a database, once for both CLIs and the desktop app. Most files
in `src/` say at the top what they are for.

## Which function to use

Each of these takes the place of a shorter way that looks right and isn't.

- **Which database a worktree has**: `matchWorktreeDb`, or `assignWorktreeDbs` for a list. Not `devDbNameForBranch` on its own:
  a branch can be renamed, and then its database keeps the old name.
- **What the branch of a database is called now**: `branchNow` or `branchById`. Not `worktreeBranch` in its record, which is the
  name from when that was written.
- **Which databases may be dropped together**: `judgeOrphans`, which skips one when in doubt. `findOrphanDbNames` only says that no
  live worktree claims a database, and that can be wrong for a moment.
- **What kind of database it is**: `kindOf`. Not its name.
- **Giving a worktree its database**: `provisionWorktreeDb`, also from a hook, so that they all do the same.
- **Whether a promote is safe**: `readMigrationStatus` decides, and `promote-presentation.ts` has the words and colors for it.
- **A guard that says no**: throw a `RefusalError`, and recognize one with `isRefusalError`. Never go by the text of a message.
- **Running git**: with `gitEnv`. In a git hook, git's own variables would send the command to another repository.

Give `matchWorktreeDb`, `assignWorktreeDbs` and `judgeOrphans` a list that went through `seenFromClone` in `packages/node`. It marks
the databases that another clone still uses, or whose branch was deleted.

## Changing a database (`worktree-ops.ts`)

- **Never fill a database under the name that people use.** Finish the copy under a staging name, then rename it in one
  transaction, as `swapInBase` and `installCopy` do. When that fails or is killed, the old database is still there.
- **There are two locks, and `withBranchLock` always comes first**, with `withSnapshotLock` inside it. What copies or replaces a branch's
  database holds the first, what builds, replaces or clones the snapshot the second. The other way around, two commands can wait
  for each other forever. Neither can be taken twice, so code inside one calls the functions without a lock, such as
  `refreshSnapshotLocked`.
- **The snapshot is also the data that branches began with**, and a merge compares with that. So when its data changes, it gets a new
  `startId`, and the old data is kept for as long as a branch or checkpoint refers to it. Call `dropUnusedStarts` after
  whatever removes such a reference, and let a merge write only to what `privateStart` gives it.
- **A copy doesn't have everything.** What `ALTER DATABASE … SET` put on a database is in no copy, so call `copyDbSettings` too. A
  dump also leaves out owners and privileges, which `db-grants.ts` puts back.
- **What destroys a branch's database refuses one that is pinned, and the names of the base and the snapshot.** Only `purgeProjectDbs`
  drops pinned ones and the snapshot, after the user confirmed to delete the whole project from the app.

## What the app's window imports

The renderer has no Node. It imports `worktree-naming`, `injection-settings`, `promote-presentation` and `project-schema`, so these, and
what they import, don't use Node or a package. `migration-sql` stays like that too. Only `project-schema` uses zod. From the other
files the renderer takes types only.
