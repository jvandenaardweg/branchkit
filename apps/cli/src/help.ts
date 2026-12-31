/**
 * What `branchkit --help` shows: the commands in the order of a branch's life, short enough for one screen. `branchkit help
 * <command>` has the options.
 */
export const HELP = `Branchkit gives a git branch its own copy of your dev database (the base).

A command works on the branch you're on. Name another branch to work on that
one, from any folder: branchkit status add-sale

Start
  init                set up this project, once
  new [branch]        give a branch its own database
  run <command>       start your app on the branch's database
Look
  status [branch]     which database a branch uses, and how it is doing
  ls [word]           every branch and its database, or those about a word
  diff [branch]       what differs from the base
Go back
  checkpoint          save the database under a name, or go back to a save
  reset [branch]      start again with a fresh copy of the base
Bring data over
  sync [branch]       bring what changed in the base into a branch
  merge [branch]      bring what a branch changed into the base
  promote [branch]    replace the whole base with a branch's database
  undo [branch]       take back the last of these three
Clean up
  rm [branch]         drop a branch's database
  prune               drop those of branches that are gone

More: use-base env check describe protect unprotect config hook skill
      update changelog feedback
Every command takes --json and --worktree <path>; --yes skips the question.
branchkit help <command> explains one. branchkit alone lets you browse them all.`;
