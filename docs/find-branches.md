# See which database belongs to which branch

`branchkit ls` lists every branch of your project with its database:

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

The first one is your dev database, the one your main branch uses. Every other database is under the one it was copied from, with its size, its branch,
what that branch is about and the folder it is in. A worktree without a database of its own is there too, here `add-login`. It says `not chosen yet`
when you haven't [decided](switch-branches.md#when-a-worktree-has-no-database-yet) which database it uses.

`shop_snapshot` is an idle copy of your dev database. New branch databases are made from that one, so your app can stay connected.

In place of the migrations, or behind the branch, a row can also say:

| Text | What it means |
|---|---|
| `is gone` | Its branch or its worktree was removed. `branchkit prune` [drops it](clean-up.md). |
| `left over` | Its branch was deleted, and the worktree goes on with another branch. |
| `other clone` or `unclear` | Nothing here uses it, but it may still be in use. Select it after `branchkit` to read why. |
| `forked from …` | The database it was copied from is dropped, so it is listed under your dev database. |

The colors are only there on a terminal. Set `NO_COLOR` to leave them out.

## Browse them and do something with one

```bash
branchkit
```

On its own, `branchkit` opens the same list on your whole screen. Select a database with the arrow keys, or `j` and `k`. The panel below shows its
connection string with the password, its folder, whether the env file there points to it, its migrations and its checkpoints.

Press `enter` to choose what to do with it. What you can choose has the name of the command that does the same:

| Row | What you can do |
|---|---|
| Your dev database | `new`, while this worktree or branch has no database · `copy url` · `back up` |
| A branch | `diff` · `sync` · `merge` · `checkpoint` · `reset` · `promote` · `new from this`, while this worktree has no database · `describe` · `copy url` · `write env file` · `protect` or `unprotect` · `rm` |
| A checkpoint or a backup | `restore` · `rm` |
| A worktree without a database | `new` · `use-base`, or `copy url` and `write env file` once you chose your dev database |

What loses data says so and asks `[y/N]`. `merge`, `sync` and `promote` first show what they change. You can't settle a conflict of a merge here: the
view shows the command that does. `diff` opens the tables that differ. Press `enter` on a table for its columns and rows, and on a row for its old and new values.
`Esc` goes back a step.

- `/` finds a database. Type some letters of its name in the right order, such as `adsa` for `shop_dev_add_sale`, or a word of its work. `Enter` goes to it.
- `?` lists all keys, `ctrl+r` reads the databases again, and `q` quits.
- `copy url` uses the clipboard of your computer, and falls back to the one of your terminal, which also works over SSH. `write env file` writes
  [the same file as `new`](env-files.md#which-env-file-it-writes-to).
- While something runs, you can go on with other databases. What needs the same database has to wait. `q` doesn't quit then. `ctrl+c` does, once a copy that
  can't stop halfway is finished.
- In a script, or with `--json`, `branchkit` prints the same as `branchkit ls`.

## Find a branch again

A branch that an agent made can have a name like `x7c2e91`, which says nothing after a week. If you remember a word of the work, look for it:

```bash
branchkit ls net_price
```

```text
● shop_dev_fix_tax  7.8 MB  fix-tax · rename price · ~/code/shop-fix-tax  ▲ 1 not on main
  found in: Rename price to net_price
```

It looks in the names, the descriptions, the titles of merged pull requests, the migrations and every commit of each branch. With several words, it lists only the
branches that have all of them.

### What a branch is about

The list says for each branch what it is about. That is the first of these that there is:

1. The description that you or your agent gave it.
2. The title of the pull request it was merged with, also when the branch is deleted.
3. Its newest migration that is not on your main branch, nor on the branch that its database was copied from. With Drizzle, which makes up the names of
   migrations, only when the branch has no commits.
4. Its first commit that is not on your main branch, nor on a branch that it was made from.

A branch without any of these says `no unmerged commits`. To give it a description, run this on the branch:

```bash
branchkit describe "Add a sale price"
```

For another branch, name it first: `branchkit describe add-sale "Add a sale price"`. You can also say it at the start, with `branchkit new --about "Add a sale price"`.
A description can have 200 characters. It is kept with the database, also through a `reset`, and an empty text takes it away.

Branchkit reads the rest from the git history on your computer. It asks GitHub nothing and fetches nothing, so it knows about a merge once you pulled it. The
title of a pull request is in the merge commit that GitHub or GitLab makes. After a squash or a rebase there is none, and it goes by the migration or the commit.

## See which branch is missing a migration

With Prisma (7 and 8) and Drizzle, the last column compares the migrations of each database with your main branch:

| It says | What it means |
|---|---|
| `✓ same migrations` | The database has the migrations of your main branch. |
| `▲ 1 not on main` | It has a migration that your main branch doesn't have. |
| `▼ 1 missing` | Your main branch has a migration that this database doesn't have. |
| `⚠ 1 pending` | The code in that folder has a migration that was not run on its database yet. |

For your dev database it says something only when a migration of your main branch was not run on it, or when it has one that isn't on main. That works while the folder
you cloned is on the main branch. With another migration tool, everything works except this column.

Branchkit never runs your migrations. Run them as you always do, on the database of the branch:

```bash
branchkit run -- npx prisma migrate dev
```

On Prisma 8 that is `branchkit run -- npx prisma db migrate`.

Your `prisma.config.ts`, `schema.prisma` or `drizzle.config.ts` has to read the connection from the environment, such as `process.env.DATABASE_URL`. With an address
that is typed into the file, your migrations go to that one.

## See how one database is doing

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

```bash
branchkit check
```

This asks Postgres which database your running app is connected to, so you don't have to trust the env file. It finds the program behind each connection, so it doesn't
matter which language your app is in. Here the app still runs on your dev database:

```text
✗ this worktree uses shop_dev, not shop_dev_add_sale — run `branchkit new` and restart the app, or start it with `branchkit run <command>`
  node (pid 60855)  1 connection  shop_dev
  DATABASE_URL in .env leads to shop_dev
```

And here it is right:

```text
✓ shop_dev_add_sale is what this worktree really uses
  node (pid 61081)  1 connection  shop_dev_add_sale
```

It exits with 0 only when the apps in this folder use the database of this branch. Some apps connect once they need the database, so open a page that does. `--wait 30`
gives an app 30 seconds to connect.

It has these limits:

- It sees open connections only, so a quick migration command can slip past it. Start those with `branchkit run`.
- On macOS it needs `lsof`, which comes with the system.
- It can't see apps that connect through a unix socket or run in a container.
- When Postgres runs in a container, the server doesn't see which program a connection belongs to. With several databases in use, `check` can then only tell for apps
  that you started with `branchkit run`, and says so for the others.
