/**
 * What `branchkit --help` shows: the commands in the order of a branch's life, short enough for one screen. `branchkit help
 * <command>` has the options.
 */
export const HELP = `Branchkit gives a git branch its own copy of your dev database (the base).

Start
  init                set up this project, once
  new                 give the branch you are on its own database
  run -- <command>    start your app on the branch's database
Look
  status              which database this branch uses, and how it is doing
  ls, tree            every branch and its database
  diff [branch]       what differs from the base
Go back
  checkpoint          save the database under a name, or go back to a save
  reset               start again with a fresh copy of the base
Bring data over
  merge [name]        bring what a branch changed into the base, or back
  promote             replace the whole base with this branch's database
Clean up
  rm                  drop this branch's database
  prune               drop those of branches that are gone

More: use-base env check protect unprotect config hook skill update
      changelog feedback
Every command takes --json and --worktree <path>; --yes skips the question.
branchkit help <command> explains one. branchkit alone lets you browse them all.`;
