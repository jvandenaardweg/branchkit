# Share ids between branches

Many tables count their ids: 1, 2, 3. A branch is a copy, so it goes on counting from the same number as your dev database,
the one your main branch uses. When both add a row, both rows get the same id, and [a merge can't bring the second one
over](merge.md#when-new-rows-have-the-same-id).

With shared ids, a branch takes every new id from the counter of your dev database. No two databases give out the same one,
so all new rows can be merged:

```text
branch add-sale   adds a product   gets id 8
branch new-cart   adds a product   gets id 9
your dev database adds a product   gets id 10
```

You need this when several branches add rows to the same tables, and you want to merge that data. Tables with UUIDs don't
need it.

## Turn it on

**This is experimental**, and off until you turn it on:

```bash
branchkit config set shared-ids on
```

It works for the branch databases that you make from then on. For one that you have already, `branchkit reset` makes a new
copy, without the changes of the branch.

You don't have to change your code. It works for the `serial` and identity columns that are also in your dev database, and
not for those of a table that only the branch has.

## What you notice

In each database the ids skip numbers, as other branches took those. The ids of a branch that you drop are not used again. An
insert takes a fraction of a millisecond longer.

An insert never fails because the branch can't reach your dev database. The branch then counts for itself, and your dev
database can give out the same id. `branchkit status` warns you when a branch counts for itself while the setting is on.

## Turn it off

```bash
branchkit config set shared-ids off
```

This goes for the branch databases that you make after that. What it added to your server stays until you [remove
it](install.md#uninstall-branchkit).

## Details

### What your server needs

Your Postgres role has to be a superuser, and the server needs `dblink`, one of the extensions that come with Postgres. If
either is missing, `branchkit new` says so and the branch counts for itself.

### What it adds to your server

- A role called `branchkit_counter`, which can only move the counters of your dev database forward.
- One function in your dev database.
- Two triggers in each branch database for every column that counts, and the functions they use.

None of it shows up in a schema dump, or in a migration that Prisma or Drizzle makes.

### Who can use the counters

The password of `branchkit_counter` is random, but every role on your server can read it. Somebody who uses it can use up
numbers, even all of them, but can't see or change data.

Every role can also call the functions in a branch database. Somebody who does can use up ids, make the branch count for
itself, or make an insert there fail. They can't see or change data either.

### Which counters are shared

A counter is only shared when all of this is true:

- It only fills columns with whole numbers.
- It fills no more than one column in the same table.
- The column doesn't decide in which partition a row goes.

A table that only the branch has counts for itself. So does every table after `prisma migrate reset`, and a column that gets
another name or another counter in the branch.

### Rows that a migration adds

They keep the ids that the branch counts itself, so that the same migration gives the same ids everywhere. That works with
Prisma and Drizzle, and with any tool that changes tables in the same transaction. If another tool's migration only adds
rows, Branchkit doesn't see that they come from a migration.

The same can happen in a branch database that you made with an older version of Branchkit, if you use Drizzle Kit 1.0 or your
`drizzle.config.ts` gives [the table for the migrations another name](prisma-and-drizzle.md#another-table-for-drizzles-migrations).
The rows then get other ids there, and a merge can add them to your dev database a second time. So before you run a migration
on such a branch:

1. Bring the rows of the branch to your dev database with `branchkit merge`.
2. Run `branchkit reset` on the branch. That makes a new copy of your dev database, and drops what you didn't merge.
