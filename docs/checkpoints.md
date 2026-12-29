# Go back to an earlier state of your database

Save a checkpoint before a migration, a seed or a big update. If it goes wrong, you go back to that moment with one command. Everything on this page is about the database
of the branch you're on, so your dev database and other branches stay as they are.

## Save a checkpoint

```bash
branchkit checkpoint save before-rename
```

```text
saved checkpoint "before_rename" of shop_dev_fix_tax
```

The checkpoint is a full copy, kept beside the database. You can save as many as you like. `branchkit checkpoint ls` lists them, and so does `branchkit status`:

```text
NAME           SAVED
before_rename  just now
```

You don't have to keep your git commits and your checkpoints in step, but it helps to commit first. A checkpoint only has the database, not your code.

## Go back to a checkpoint

```bash
branchkit checkpoint restore before-rename
```

It asks first, because it replaces what is in the database now:

```text
restored shop_dev_fix_tax to checkpoint "before_rename"
```

The tables, the rows and the list of migrations that were run are all as they were. The checkpoint stays, so you can go back to it again. If you added a migration file in the meantime,
`branchkit status` says that it is pending. Change or delete the file, and run your migrations again.

A checkpoint takes the place of a whole reset when a migration fails. If Prisma wants to reset your database, read
[how to keep your data](https://branchkit.dev/blog/prisma-reset-keep-your-data).

## Drop a checkpoint

```bash
branchkit checkpoint rm before-rename
```

A checkpoint also goes when you drop the database of its branch, with `rm` or `prune`. A `reset` keeps it.

## Start again with a fresh copy

```bash
branchkit reset
```

This replaces the database of the branch with a new copy of your dev database. Everything the branch did to its data is gone after that, so it asks first. You get your dev database as it is
now, not as it was when the branch began.

For another branch, name it: `branchkit reset add-sale`. If you only want what is new in your dev database, and keep what the branch did, use
[`branchkit sync`](merge.md#bring-your-dev-databases-changes-into-a-branch) instead.

Branchkit normally [copies only the rows that changed](how-it-works.md#why-there-is-a-snapshot) since its last copy. `branchkit reset --fresh`, and `branchkit new --fresh`, copy all of your dev database again.

## Start from another branch

```bash
branchkit new --from add-sale
```

```text
created shop_dev_new_cart
  a copy of shop_dev_add_sale
```

The new branch then starts with the data of `add-sale`, and not with that of your dev database. It works for a branch that has no database yet.

## Go back with your dev database

Checkpoints are for the databases of branches. For your dev database there are backups:

- `branchkit promote` replaces your dev database, and makes a backup of it first. `branchkit promote --undo` [puts that back](merge.md#when-only-one-branch-has-data-to-keep).
- To make one yourself, run `branchkit`, press `enter` on your dev database and choose `back up`. To put a backup back, or to drop it, press `enter` on the backup.
- `branchkit merge --undo` [takes a merge back](merge.md#take-a-merge-back).

## Good to know

- Saving a checkpoint, going back to one and `new --from` close the connections to that database for a moment, as Postgres can't copy a database that is in use. An app that can't handle that stops,
  such as one with a `pg.Pool` without an `error` listener. Start it again. If something connects at that very moment and Postgres refuses, nothing has changed, and you can try again.
- A `reset` or a restore needs room for both copies for a moment. The new one is finished before the old one goes, so when it fails, your database is still as it was.
- A full copy takes room on your disk. On Postgres 18 with a disk that can [share files between copies](how-it-works.md#how-long-a-copy-takes), it takes none until something changes.
- The desktop app doesn't know about checkpoints. When you drop a branch there, its checkpoints stay behind. Drop them in the list that `branchkit` opens.
