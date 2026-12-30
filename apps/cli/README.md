# The Branchkit CLI

`branchkit` gives every git branch or worktree its own copy of your local Postgres database. This folder has its code.

**How to use it is on [branchkit.dev/docs](https://branchkit.dev/docs).** The text of those pages is in [`docs/`](../../docs).

- [Get started](https://branchkit.dev/docs): install it, and give a branch its own database
- [Every command](https://branchkit.dev/docs/commands), with its options
- [Env files](https://branchkit.dev/docs/env-files) and [settings](https://branchkit.dev/docs/settings): point your app to the right database
- [Checkpoints and reset](https://branchkit.dev/docs/checkpoints), [compare](https://branchkit.dev/docs/compare-databases) and [merge](https://branchkit.dev/docs/merge)
- [How it works](https://branchkit.dev/docs/how-it-works), with the known limits

The next five headings are short because their text moved to those pages. Older links still lead here.

## Branches without worktrees

Work in one folder, and your env file follows when you [switch branches](https://branchkit.dev/docs/switch-branches).

## Settings for your team

What a `branchkit.json` in your repo can say is in [Share the settings with your team](https://branchkit.dev/docs/settings#share-the-settings-with-your-team).

## Agent skill

What your agent does by itself, and when it asks you, is in [AI agents](https://branchkit.dev/docs/ai-agents).

## JSON output

What each command prints with `--json`, and every error code, is in [JSON output and error codes](https://branchkit.dev/docs/json-output).

## Uninstall

Run `branchkit uninstall` in each project. It drops the databases that Branchkit made there, and then removes Branchkit itself if you want. [What it removes and leaves](https://branchkit.dev/docs/install#uninstall-branchkit) has the details.

## Run it

```bash
pnpm --filter=@branchkit/cli exec tsx src/index.ts ls --worktree <path>
pnpm --filter=@branchkit/cli test        # real Postgres via testcontainers + real git worktrees
pnpm --filter=@branchkit/cli test:e2e    # typed in a shell and a terminal, with the real Prisma and Drizzle
pnpm --filter=@branchkit/cli bundle      # dist/, laid out as it is served, smoke-tested
```

### Build the program

```bash
node apps/cli/scripts/one-file.mjs       # apps/cli/out/<system>/branchkit, for this computer
BRANCHKIT_BIN="$PWD/apps/cli/out/darwin-arm64/branchkit" BRANCHKIT_TEST_PG=16 \
  pnpm --filter=@branchkit/cli exec vitest run integration     # the tests on a real Postgres, with that build
```

The first build also makes `pg_dump` and `pg_restore`, from PostgreSQL's source ([pg-tools.sh](scripts/pg-tools.sh)): that takes
half a minute and needs Xcode's command line tools on a Mac, or Docker for Linux. `bundle` adds every build that is in `out/`
to `dist/`.

### Install from a checkout

To install what is in a checkout instead: `node apps/cli/scripts/one-file.mjs` and
`pnpm --filter=@branchkit/cli bundle`, then
`BRANCHKIT_INSTALL_URL="file://$PWD/apps/cli/dist" sh apps/cli/dist/latest/download/install.sh`.

## Releasing

Merging the release-please pull request tags `vX.Y.Z` and runs `release-cli.yml`, which
attaches seven files to that GitHub Release: Branchkit for each of the four systems (`branchkit-<system>.tar.gz`), `branchkit.cjs`,
`install.sh` and `latest.json` (the version, the checksums, its notes and the changelog). `branchkit.cjs` has to stay:
`branchkit update` in 0.2.0 and older knows no other file. The bundle script writes the version and checksums into
`install.sh`. `build-cli.yml` builds it all, and does that on `main` for every change to the CLI, with the tests on each system.
A pull request tests only the program for Linux on x64 (`test-program.yml`), unless it changes how the programs are built.

A release doesn't wait for the test on Apple silicon, as GitHub often has no such Mac free. When that test fails, `release-cli.yml`
makes the version before it the latest again, and the broken one stays as a prerelease. Who already installed it keeps it until the
next version. A job that got no computer is started again by `restart-lost-jobs.yml`.

The files for the Mac are not signed by Apple, which only matters for a file that a browser downloads. `https://branchkit.dev/install.sh` redirects to the
latest `install.sh`, so the website must be live for the install line to work. The version is the CLI's: commits that only touch
the desktop app, its UI package or the website release nothing.
