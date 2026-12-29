# Every Branchkit command

A command works on the branch you're on. Where it says `[branch]`, you can name another branch and stay where you are: `branchkit status add-sale`. Only `merge <branch>` has to run on your main branch, or with `--worktree main`. For `run`, `env`, `use-base` and
`checkpoint`, write that as `--worktree add-sale`. When no folder has the branch checked out, you can still name it for `status`, `diff`, `describe`, `merge`, `sync`, `protect`, `unprotect` and `rm`.

`branchkit help <command>` explains one command. In what Branchkit prints, "the base" is your dev database.

## Start

| Command | What it does | Drops data |
|---|---|---|
| `init` | [Set up this project](env-files.md#change-the-setup), once: your dev database, the env file, the variable and the first copy. | no |
| `new [branch]` | Make the database of the branch when it isn't there yet, and [point the env files to it](env-files.md#what-new-changes-in-your-env-files). | only with [`auto-prune`](clean-up.md#let-new-clean-up-by-itself) |
| `new --from <branch>` | The same, but [start with a copy](checkpoints.md#start-from-another-branch) of another branch's database. | no |
| `run <command>` | [Start a command](env-files.md) on the database of this branch, with or without a `--` before it. In the folder you cloned it [starts again](switch-branches.md#switch-to-another-branch) when you switch branches. | no |
| `use-base` | Keep this worktree on [your dev database](switch-branches.md#when-a-worktree-has-no-database-yet), and remember that. | no |
| `env` | Print the variables of the database for a shell: `eval "$(branchkit env)"`. | no |

## Look

| Command | What it does | Drops data |
|---|---|---|
| `status [branch]` | [Which database the branch uses](find-branches.md#see-how-one-database-is-doing), what it was copied from, its migrations, your app and its checkpoints. | no |
| `ls` | [Every branch and its database](find-branches.md), what it is about, its size and its migrations. `tree` is the same. | no |
| `ls <word>…` | Only the branches with [all of these words](find-branches.md#find-a-branch-again) in their name, description or work. | no |
| `diff [branch]` | [Which tables differ](compare-databases.md) from your dev database. | no |
| `diff [branch] <table>` | What differs in one table. | no |
| `diff [branch] <table> <id>` | What differs in one row. | no |
| `check [branch]` | Ask Postgres [which database your running app uses](find-branches.md#check-which-database-your-app-really-uses). | no |
| `describe [branch] "<text>"` | Say [what a branch is for](find-branches.md#what-a-branch-is-about). | no |

## Go back

| Command | What it does | Drops data |
|---|---|---|
| `checkpoint save <name>` | [Save the database](checkpoints.md) as it is now. | no |
| `checkpoint restore <name>` | Go back to that moment. | yes |
| `checkpoint ls` | List the checkpoints. | no |
| `checkpoint rm <name>` | Drop a checkpoint. | yes |
| `reset [branch]` | [Start again](checkpoints.md#start-again-with-a-fresh-copy) with a fresh copy of your dev database. | yes |

## Bring data over

| Command | What it does | Drops data |
|---|---|---|
| `merge [branch]` | Experimental. [Bring the rows that a branch changed](merge.md) into your dev database, and keep the rest of it. | yes |
| `sync [branch]` | Experimental. Bring what changed in your dev database [into the branch](merge.md#bring-your-dev-databases-changes-into-a-branch), and keep what the branch changed. | yes |
| `promote [branch]` | [Replace your dev database](merge.md#when-only-one-branch-has-data-to-keep) with a copy of the branch's database, after a backup. | yes |

## Clean up

| Command | What it does | Drops data |
|---|---|---|
| `rm [branch]` | [Drop the database of a branch](clean-up.md#drop-the-database-of-one-branch) and its checkpoints. The branch itself stays. | yes |
| `prune [database…]` | [Drop the databases](clean-up.md) of worktrees and branches that are gone, or only the ones you name. | yes |
| `protect [branch]` | [Keep a database](clean-up.md#keep-a-database-whatever-happens) from being dropped or replaced. | no |
| `unprotect [branch]` | Allow that again. | no |

## Settings, updates and the rest

| Command | What it does | Drops data |
|---|---|---|
| `config` | [Show the setup](env-files.md#see-the-setup) and where each value comes from. `config show` is the same. | no |
| `config set <setting> <on\|off>` | Turn [`auto-prune`](clean-up.md#let-new-clean-up-by-itself) or [`shared-ids`](merge.md#share-ids-between-branches) on or off. | no |
| `config share` | Write the settings that [your team can share](env-files.md#share-the-settings-with-your-team) to `branchkit.json`. | no |
| `hook install` | Add [the git hook](switch-branches.md#about-the-git-hook) that has the env file follow when you switch branches. | no |
| `hook remove` | Take it out again. | no |
| `skill` | Print the [skill for coding agents](ai-agents.md). | no |
| `skill install` | Install the skill for the agents that you have. | no |
| `update` | [Install the newest Branchkit](install.md#update-branchkit) and show what changed. | no |
| `changelog [version]` | Show what the last update brought, or what changed after the version you name. | no |
| `feedback [message]` | Write a GitHub issue and open it in your browser. | no |

`feedback` sends nothing itself. You see the whole text first, and submit it on GitHub. It has what you typed, and the versions of Branchkit, Node, your system and Postgres.

`branchkit` without a command opens [the list of all databases](find-branches.md#browse-them-and-do-something-with-one), where you can do most of this with the arrow keys.

## Options for every command

| Option | What it does |
|---|---|
| `--worktree <path>` | Work in another folder, or on the branch you name here. |
| `--url <connection-string>` | Use this dev database, instead of [the one it finds](env-files.md#how-it-finds-your-dev-database). |
| `--allow-remote` | Accept [a server on another computer](env-files.md#a-server-on-another-computer). |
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
| `--wait <seconds>` | `check` | Give an app this long to connect. |
| `--dry-run` | `merge`, `sync`, `prune` | Only show what it would do. |
| `--take <side>` | `merge`, `sync` | [Say who wins a conflict](merge.md#when-both-sides-changed-a-row): `base` or `branch`. |
| `--skip <tables>` | `merge`, `sync` | [Leave these tables alone](merge.md#leave-tables-out). |
| `--plan <code>` | `merge`, `sync` | Do only [what was shown with this code](merge.md#look-first-and-merge-later). |
| `--list` | `merge`, `sync` | Show what can be undone. |
| `--undo` | `merge`, `sync`, `promote` | [Take it back](merge.md#take-a-merge-back). |
| `--check` | `update` | Show what changed, without installing it. |

## Exit codes

| Code | What it means |
|---|---|
| `0` | It worked. |
| `1` | It failed. |
| `2` | It was typed wrong, or Branchkit refused, for example because it needs a yes. Also for a conflict in a merge, and for an update that breaks something. |

`run` gives the exit code of the command that it started.

## If you know git

A command has git's name where it does to your data what git does to your code, and its own name elsewhere:

| git | Branchkit | What is different |
|---|---|---|
| `git worktree add`, `git checkout -b` | `new` | Git makes the branch, Branchkit its database. Run it in the new worktree, or on the new branch. |
| `git status` | `status` | |
| `git diff main` | `diff`, `diff main` | On your main branch: `diff <branch>`. |
| `git merge <branch>`, on main | `merge <branch>`, or `merge` on the branch | It goes into your dev database. Only `merge main` on a branch goes into the branch, as `sync` does. `merge --undo` takes it back. |
| `git merge main`, `git pull`, `git rebase main` | `sync` | It always goes into the branch. `sync --undo` takes it back. |
| `git stash`, `git commit` | `checkpoint save <name>` | A database has no history. Only a checkpoint can bring back what was in it. |
| `git restore`, `git stash apply` | `checkpoint restore <name>` | |
| `git reset --hard main` | `reset` | You get your dev database as it is now, not as it was when the branch began. |
| `git branch` | `ls` | |
| `git branch -D <branch>` | `rm <branch>` | The branch itself stays. Only its database goes. |
| `git worktree prune` | `prune` | It drops the databases of worktrees and branches that are gone. |
| `git config` | `config` | It shows the setup. `config set` changes two settings, and `init` the rest. |

A word that can only mean one command runs that one, and says so: `create` is `new`, `list` is `ls`, `delete`, `drop` and `remove` are `rm`, `pull` is `sync`, `upgrade` is `update`, and `hooks` is `hook`. After
`checkpoint`, `create` is `save`. If you type another word of git, such as `checkout`, it says what to use.
