# Every Branchkit command

This page lists every command and option, by what you want to do. The links go to the pages that explain them. The ones that
can lose data say so.

`branchkit help <command>` explains one command in your terminal. In what Branchkit prints, "the base" is your dev database,
the one your main branch uses.

## Start

| Command | What it does |
|---|---|
| `init` | [Set up this project](settings.md#set-up-your-project), once: your dev database, the env file, the variable and the first copy. |
| `new [branch]` | Make the database of the branch when it isn't there yet, and [point the env files to it](env-files.md#what-new-changes-in-your-env-files). Drops data only with [`auto-prune`](clean-up.md#let-new-clean-up-by-itself). |
| `new --from <branch>` | The same, but [start with a copy](checkpoints.md#start-from-another-branch) of another branch's database. |
| `run <command>` | [Start a command](env-files.md) on the database of this branch, with or without a `--` before it. In the folder you cloned it [starts again](switch-branches.md#switch-to-another-branch) when you switch branches. |
| `use-base [branch]` | Keep this worktree on [your dev database](switch-branches.md#when-a-worktree-has-no-database-yet), and remember that. In the folder you cloned, it does that [for the branch](switch-branches.md#branches-that-dont-need-a-database). |
| `env [branch]` | Print the variables of the database for a shell: `eval "$(branchkit env)"`. |

## Look

| Command | What it does |
|---|---|
| `status [branch]` | [Which database the branch uses](find-branches.md#see-how-one-database-is-doing), what it was copied from, its migrations, the database [your app really uses](find-branches.md#check-which-database-your-app-really-uses) and its checkpoints. |
| `ls` | [Every branch and its database](find-branches.md), what it is about, its size and its migrations. `tree` is the same. |
| `ls <word>…` | Only the branches with [all of these words](find-branches.md#find-a-branch-again) in their name, description or work. |
| `diff [branch]` | [Which tables differ](compare-databases.md) from your dev database. |
| `diff [branch] <table>` | What differs in one table. |
| `diff [branch] <table> <id>` | What differs in one row. |
| `describe [branch] "<text>"` | Say [what a branch is for](find-branches.md#what-a-branch-is-about). |

## Go back

| Command | What it does |
|---|---|
| `checkpoint save <name>` | [Save the database](checkpoints.md) as it is now. |
| `checkpoint restore <name>` | Go back to that moment. **Drops data.** |
| `checkpoint ls [branch]` | List the checkpoints. |
| `checkpoint rm <name>` | Drop a checkpoint. **Drops data.** |
| `reset [branch]` | [Start again](checkpoints.md#start-again-with-a-fresh-copy) with a fresh copy of your dev database. **Drops data.** |

## Bring data over

| Command | What it does |
|---|---|
| `merge [branch]` | Experimental. [Bring the rows that a branch changed](merge.md) into your dev database, and keep the rest of it. **Can replace or delete rows.** |
| `sync [branch]` | Experimental. Bring what changed in your dev database [into the branch](merge.md#bring-your-dev-databases-changes-into-a-branch), and keep what the branch changed. **Can replace or delete rows.** |
| `promote [branch]` | [Replace your dev database](promote.md) with a copy of the branch's database, after a backup. **Drops data.** |
| `undo [branch]` | Take back the last [merge or sync](merge.md#take-a-merge-back) or [promote](promote.md#take-a-promote-back). It says which one it is, and asks first. **Can replace or delete rows, or all of your dev database.** |

## Clean up

| Command | What it does |
|---|---|
| `rm [branch]` | [Drop the database of a branch](clean-up.md#drop-the-database-of-one-branch) and its checkpoints. The branch itself stays. **Drops data.** |
| `prune [database…]` | [Drop the databases](clean-up.md) of worktrees and branches that are gone, and [what a stopped command left](clean-up.md#when-a-command-was-stopped), or only the ones you name. **Drops data.** |
| `protect [branch]` | [Keep a database](clean-up.md#keep-a-database-whatever-happens) from being dropped or replaced. |
| `unprotect [branch]` | Allow that again. |

## Settings, updates and the rest

| Command | What it does |
|---|---|
| `config` | [Show the setup](settings.md#see-the-setup) and where each value comes from. `config show` is the same. |
| `config set <setting> <on\|off>` | Turn [`auto-prune`](clean-up.md#let-new-clean-up-by-itself) or [`shared-ids`](shared-ids.md) on or off. |
| `config share` | Write the settings that [your team can share](settings.md#share-the-settings-with-your-team) to `branchkit.json`. |
| `hook install` | Add [the git hook](switch-branches.md#what-the-git-hook-does) that has the env file follow when you switch branches. |
| `hook remove` | Take it out again. |
| `skill` | Print the [skill for coding agents](ai-agents.md). |
| `skill install` | Install the skill for the agents that you have. |
| `update` | [Install the newest Branchkit](install.md#update-branchkit) and show what changed. |
| `uninstall` | [Take Branchkit out of this project](install.md#uninstall-branchkit), with every database that it made, and then remove Branchkit itself. **Drops data.** |
| `feedback [message]` | Write a GitHub issue and open it in your browser. |

`feedback` sends nothing itself. You see the whole text first, and submit it on GitHub. It has what you typed, and the
versions of Branchkit, Node, your system and Postgres.

`branchkit` without a command opens [the list of all databases](find-branches.md#do-it-all-from-one-screen), where you can do
most of this with the arrow keys.

## Options for every command

| Option | What it does |
|---|---|
| `--worktree <branch>` | Work on [another branch](#name-another-branch) than the one you're on. Give its folder, or its name. |
| `--url <url>` | Use this dev database, instead of [the one it finds](settings.md#how-it-finds-your-dev-database). |
| `--allow-remote` | Accept [a server on another computer](settings.md#a-server-on-another-computer). |
| `--json` | Print the result as [one JSON object](json-output.md). |
| `--yes`, `-y` | Don't ask before something is dropped or replaced. |
| `--help`, `-h` | Explain the command. |
| `--version`, `-v` | Print the version. |

A command that drops or replaces data asks first on a terminal. Anywhere else, or with `--json`, it refuses without `--yes`.

## Options of one command

| Option | Command | What it does |
|---|---|---|
| `--about <text>` | `new` | Say what the branch is for, as `describe` does. |
| `--from <branch>` | `new` | Copy another branch's database. |
| `--fresh` | `new`, `reset` | Copy all of your dev database again first, and not only what changed. |
| `--env-key <name>` | `init` | The variable that your app reads. |
| `--env-path <path>` | `init` | The env file that each worktree gets its URL in. |
| `--no-snapshot` | `init` | Leave the first copy to the first `new`. |
| `--table <name>` | `diff` | The table, when a branch has the same name. |
| `--wait <seconds>` | `status` | Give an app this long to connect. It fails when none does, or when one [uses another database](find-branches.md#check-which-database-your-app-really-uses). |
| `--dry-run` | `merge`, `sync`, `prune`, `uninstall` | Only show what it would do. |
| `--take <side>` | `merge`, `sync` | [Say who wins a conflict](merge.md#when-both-sides-changed-a-row): `base` or `branch`. |
| `--skip <tables>` | `merge`, `sync` | [Leave these tables alone](merge.md#leave-tables-out). |
| `--plan <code>` | `merge`, `sync` | Do only [what was shown with this code](merge.md#look-first-and-merge-later). |
| `--list` | `undo` | [Show what can be undone](merge.md#take-back-an-older-one). |
| `--even-if-used` | `rm`, `reset` | With `--yes`, also drop or replace a database that [another clone of the project](clean-up.md#drop-the-database-of-one-branch) still uses. |
| `--check` | `update` | Show what a newer version changes, without installing it, or what your last update changed. |
| `--everything` | `uninstall` | Remove Branchkit itself too. On a terminal it asks about that. |
| `--keep-databases` | `uninstall` | [Only remove the setup](install.md#when-your-postgres-is-gone), without connecting to Postgres. |

## Name another branch

A command works on the branch you're on. Where it says `[branch]`, you can name another one and stay where you are:
`branchkit status add-sale`. After `run`, `checkpoint save`, `checkpoint restore` and `checkpoint rm` comes another word, so write the
branch as an option there:

```bash
branchkit checkpoint save before-rename --worktree add-sale
```

In `diff`, the branch can also come after the table: `branchkit diff products add-sale`.

`merge <branch>` is the exception. It has to run on your main branch, or with `--worktree main`.

For most commands, the branch you name has to be checked out in a folder. These also work without that: `status`, `diff`,
`describe`, `merge`, `sync`, `undo`, `protect`, `unprotect`, `rm` and `checkpoint ls`.

## Exit codes

| Code | What it means |
|---|---|
| `0` | It worked. |
| `1` | It failed. |
| `2` | It was typed wrong, or Branchkit refused, for example because it needs a yes. |

A few commands have [a meaning of their own](json-output.md#when-something-goes-wrong) for 1 and 2, such as a conflict in a
merge. `run` gives the exit code of the command that it started.

## If you know git

A command has git's name where it does to your data what git does to your code, and its own name elsewhere:

| git | Branchkit | What is different |
|---|---|---|
| `git worktree add`, `git checkout -b` | `new` | Git makes the branch, Branchkit its database. Run it in the new worktree, or on the new branch. |
| `git status` | `status` | |
| `git diff main` | `diff`, `diff main` | On your main branch: `diff <branch>`. |
| `git merge <branch>`, on main | `merge <branch>`, or `merge` on the branch | It goes into your dev database. Only `merge main` on a branch goes into the branch, as `sync` does. `undo` takes it back. |
| `git merge main`, `git pull`, `git rebase main` | `sync` | It always goes into the branch. `undo` takes it back. |
| `git stash`, `git commit` | `checkpoint save <name>` | A database has no history. Only a checkpoint can bring back what was in it. |
| `git restore`, `git stash apply` | `checkpoint restore <name>` | |
| `git reset --hard main` | `reset` | You get your dev database as it is now, not as it was when the branch began. |
| `git branch` | `ls` | |
| `git branch -D <branch>` | `rm <branch>` | The branch itself stays. Only its database goes. |
| `git worktree prune` | `prune` | It drops the databases of worktrees and branches that are gone. |
| `git config` | `config` | It shows the setup. `config set` changes two settings, and `init` the rest. |

### Words that mean the same

If you type another word that can only mean one command, Branchkit runs that one and says so:

| You type | It runs |
|---|---|
| `create` | `new`, or after `checkpoint`: `save` |
| `list` | `ls` |
| `delete`, `drop` or `remove` | `rm` |
| `pull` | `sync` |
| `upgrade` | `update` |
| `hooks` | `hook` |

For another word of git, such as `checkout`, it says what to use.
