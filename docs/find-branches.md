# See which database belongs to which branch

When you work on several branches, or let agents do that, you lose track of which database is whose. Two commands tell you:
`ls` lists all of them, and `status` looks at one branch, also at which database your running app really uses.

## List every branch with its database

```bash
branchkit ls
```

```text
shop  ·  localhost:5432  ·  PostgreSQL 18  ·  6 databases, 1 checkpoint  ·  54.6 MB

● shop_dev              7.8 MB  main · ~/code/shop
├─ ● shop_dev_add_sale  7.8 MB  add-sale · Add a sale price · ~/code/shop-add-sale      ✓ same migrations
├─ ● shop_dev_fix_tax   7.8 MB  fix-tax · rename price · ~/code/shop-fix-tax            ▲ 1 not on main  ← here
│  └─ ◆ before_rename   7.8 MB  checkpoint · just now
├─ ● shop_dev_new_cart  7.8 MB  new-cart · no unmerged commits · ~/code/shop-new-cart   ▼ 1 missing
└─ ○ add-login               -  uses shop_dev · no unmerged commits · ~/code/shop-add-login

Not listed: shop_snapshot and 1 more copy (15.6 MB), which Branchkit needs for new databases and merges
```

The first one is your dev database, the one your main branch uses. Every other database is under the one it was copied from.
Behind its name you see its size, its branch, [what that branch is about](#what-a-branch-is-about) and the folder it is in.
The last column [compares its migrations](#see-which-branch-is-missing-a-migration) with your main branch.

A worktree without a database of its own is in the list too, here `add-login`. It says `not chosen yet` when you haven't
[decided](switch-branches.md#when-a-worktree-has-no-database-yet) which database it uses.

## See how one database is doing

Run this on the branch:

```bash
branchkit status
```

```text
This worktree has its own database: shop_dev_fix_tax

  Branch       fix-tax
  About        rename price
  Copied from  shop_dev, just now
  Migrations   ▲ 1 not on main
  App          none connected
  Checkpoints  before_rename (just now)
```

For another branch, name it: `branchkit status add-sale`.

## Check which database your app really uses

An env file only says which database an app should use. An app that you started earlier can still be on another one, so
`status` asks Postgres itself. Here the app still runs on your dev database, and the `App` line says what to do about it:

```bash
branchkit status
```

```text
  App          ✗ node (pid 10600) uses shop_dev, not shop_dev_add_sale: run `branchkit new` and restart it, or start it with `branchkit run <command>`
```

After you ran `branchkit new` and started the app again, it is right:

```text
  App          ✓ node (pid 13939) uses shop_dev_add_sale
```

`status` finds the program behind each connection, so it doesn't matter which language your app is in. Some apps connect only
once they need the database. Then open a page that does, or give the app 30 seconds:

```bash
branchkit status --wait 30
```

With `--wait` it exits with 0 only when the apps in this folder use the database of this branch, so you can use it in a
script. There are [a few things it can't see](#what-status-cant-see).

## Find a branch again

A branch that an agent made can have a name like `x7c2e91`, which says nothing after a week. If you remember a word of the
work, look for that:

```bash
branchkit ls net_price
```

```text
● shop_dev_fix_tax  7.8 MB  fix-tax · rename price · ~/code/shop-fix-tax  ▲ 1 not on main
  found in: Rename price to net_price
```

It looks in the names, the descriptions, the titles of merged pull requests, the migrations and every commit of each branch.
With several words, it lists only the branches that have all of them.

### What a branch is about

To make a branch easy to find later, give it a description. You can do that when you make its database:

```bash
branchkit new --about "Add a sale price"
```

Your coding agent does this by itself, with a few words about its task. You can also add or change one at any later moment,
on the branch or from elsewhere with its name:

```bash
branchkit describe "Add a sale price"
branchkit describe add-sale "Add a sale price"
```

A branch without a description shows the first of these that there is:

1. The title of the pull request it was merged with, also when the branch is deleted.
2. Its newest migration that is not on your main branch.
3. Its first commit that is not on your main branch.

If there is nothing either, it says `no unmerged commits`.

## See which branch is missing a migration

With Prisma (7 and 8), Drizzle, Alembic and Django, the last column of `branchkit ls` compares the migrations of each database with your main
branch:

| It says | What it means |
|---|---|
| `✓ same migrations` | The database has the migrations of your main branch. |
| `▲ 1 not on main` | It has a migration that your main branch doesn't have. |
| `▼ 1 missing` | Your main branch has a migration that this database doesn't have. |
| `⚠ 1 pending` | The code in that folder has a migration that was not run on its database yet. |

Branchkit never runs your migrations. So when one is missing or pending, get it into the branch with git if it isn't there,
and run your migrations as you always do, on the database of the branch:

```bash
branchkit run -- npx prisma migrate dev
```

Prisma 8 and Drizzle have [other commands](prisma-and-drizzle.md#get-the-migration-on-your-other-branches), and so do
[Alembic](alembic.md#get-the-migration-on-your-other-branches) and [Django](django.md#get-the-migration-on-your-other-branches). Those pages also say what to do when both branches have a
migration. With another migration tool, this column stays empty, and [some other
commands do less](prisma-and-drizzle.md).

This only works when your migration tool [reads the address from the
environment](prisma-and-drizzle.md#check-your-config-once).

## Do it all from one screen

`branchkit` on its own opens the same list on your whole screen, where you can also do something with a database:

```bash
branchkit
```

Select a database with the arrow keys. The panel below shows its folder, its migrations, its checkpoints, whether the env
file points to it, and its connection string with the password. Press `enter` to choose what to do with it. Most choices have
the name of the command that does the same:

| Row | What you can do |
|---|---|
| Your dev database | `new` · `copy url` · `back up` |
| A branch | `diff` · `sync` · `merge` · `checkpoint` · `reset` · `promote` · `new from this` · `describe` · `copy url` · `write env file` · `protect` or `unprotect` · `rm` |
| A checkpoint or a backup | `restore` · `rm` |
| A worktree without a database | `new` · `use-base` · `copy url` · `write env file` |

What loses data says so and asks first. `merge`, `sync` and `promote` first show what they change.

These keys help you around:

| Key | What it does |
|---|---|
| `/` | Finds a database, by some letters of its name in the right order or by a word of its work. |
| `enter` | Opens what is selected. In a `diff`, that is a table, and then a row with its old and new values. |
| `Esc` | Goes back a step. |
| `v` | Shows a newer version of Branchkit, and asks to install it. |
| `i` | Installs the [Postgres tools](install.md#pg_dump-and-pg_restore) with Homebrew, when you need those. |
| `?` | Lists all keys. |
| `ctrl+r` | Reads the databases again. |
| `q` | Quits. |

## Details

### Other words in the list

In place of the migrations, or behind the branch, a row can also say:

| Text | What it means |
|---|---|
| `is gone` | Its branch or its worktree was removed. `branchkit prune` [drops it](clean-up.md). |
| `left over` | Its branch was deleted, but the worktree is still there, on another branch. `branchkit prune` drops it only when you name it. |
| `other clone` or `unclear` | Nothing here uses it, but it may still be in use. Select it after `branchkit` to read why. |
| `forked from …` | The database it was copied from is dropped, so it is listed under your dev database. |

`shop_snapshot` is an idle copy of your dev database, which new branch databases are made from. [How it
works](how-it-works.md#why-there-is-a-snapshot) explains why. `tree` does the same as `ls`.

The colors are only there on a terminal. Set `NO_COLOR` to leave them out.

### What `status` can't see

- Connections that are closed again, such as those of a quick migration command. Start those with `branchkit run`.
- Apps that connect through a unix socket or run in a container.
- Which program a connection belongs to, when Postgres itself runs in a container.

In the last case, `status` can only tell for sure when one database is in use, or for apps that you started with
`branchkit run`. It says so for the others. On macOS it needs `lsof`, which comes with the system.

### How descriptions work

A description can have 200 characters. It is kept with the database, also through a `reset`, and an empty text takes it away.

Branchkit reads everything else from the git history on your computer. It asks GitHub nothing and fetches nothing, so it
knows about a merge once you pulled it. The title of a pull request comes from the merge commit that GitHub or GitLab makes.
After a squash or a rebase there is none, and the migration or the commit is shown.

Drizzle makes up the names of migrations, so there a migration only counts when the branch has no commits. When a branch was
made from another branch, only what that one doesn't have counts.

### When migrations are compared

For your dev database, the list says something only when a migration of your main branch was not run on it, or when it has
one that isn't on main. That works while the folder you cloned is on the main branch.

### More about the full screen

You can also move with `j` and `k`. The search takes letters that are not next to each other: `adsa` finds
`shop_dev_add_sale`.

`new` and `new from this` are only there while the worktree or branch you are in has no database. A worktree without a
database has `copy url` and `write env file` once you chose your dev database for it. A conflict in a merge can't be settled
here, but the view shows the command that does.

`copy url` uses the clipboard of your computer, or else the one of your terminal, which also works over SSH. `write env file`
writes [the same file as `new`](env-files.md#which-env-file-it-writes-to).

While something runs, you can go on with other databases, but what needs the same database has to wait. `q` doesn't quit
then. `ctrl+c` does, once a copy that can't stop halfway is finished.

In a script, or with `--json`, `branchkit` prints the same as `branchkit ls`.
