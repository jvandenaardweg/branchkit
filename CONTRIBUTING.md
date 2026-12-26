# Contributing to Branchkit

Branchkit is a database-branching tool for local Postgres. The CLI is the main product; there
is also a desktop app in beta. This document covers the repo layout, building from source and
releasing. For what the tool _does_ and how to use it, see the [README](README.md).

## Send a change

- For a bug or a small fix, open a pull request right away. For a new feature or a larger
  change, [open an issue](https://github.com/jvandenaardweg/branchkit/issues) first, so you
  don't build something that doesn't fit.
- Add a test that fails without your change, and run the [checks](#develop).
- Give the pull request a [Conventional Commits](#releasing) title: it becomes a line in the
  changelog.
- Your contribution is released under the project's license, [Apache-2.0](LICENSE).

Found a security problem? Report it [in private](SECURITY.md).

## Repo layout

A pnpm + Turborepo monorepo. The critical rule: **all naming and migration logic lives in
`packages/core` and is imported by both the CLI and the desktop app**, so they can never
disagree on a database name or a migration verdict. The two never import each other.

- **`apps/cli`** — the `branchkit` CLI. Uses only core and node.
- **`apps/desktop`** — the desktop app (beta): Electron main + preload + React 19 renderer,
  plus its own CLI, `branchkit-desktop`. Injects its Postgres connector and bundled
  `pg_dump` / `pg_restore` runner into core, renders the live topology graph, and hosts the
  menu-bar tray.
- **`apps/www`** — the website.
- **`packages/core`** — framework-agnostic source of truth:
  - `worktree-naming.ts` — the naming contract (`BASE_DB`, `SNAPSHOT_DB`, `DEV_DB_PREFIX`,
    `slugifyBranch`, `defaultNamingForBase`, slug-collision detection).
  - `worktree-migrations.ts` — migration drift assessment (`assessMigrationStatus`).
  - `worktree-ops.ts` — the in-process DB operations the app and CLI run (refresh /
    backup / create / ensure / drop / promote / list).
  - `worktree-provision.ts` — the single ensure-or-create + env-inject orchestrator.
  - `env-injection.ts` — writes `DATABASE_URL` (+ optional shadow) into a worktree's
    `.env.local`.
  - `promote-presentation.ts` — pure `MigrationStatus → label / tone / verdict`.
- **`packages/node`** — git, the Postgres connection, `pg_dump` handling and agent-hook
  templates, shared by the CLI and the app. Never imports Electron.
- **`packages/ui`** — the design system of the desktop app and the website.

## Prerequisites

- Node ≥ 24 (`nvm use` reads `.nvmrc`)
- pnpm
- A local PostgreSQL server
- Chrome, for the tests of the website
- Docker, for the integration tests that start a real Postgres, and to build the CLI for Linux
- Python 3, for the tests that use Branchkit in a terminal

## Develop

```bash
nvm use
pnpm install
pnpm --filter=@branchkit/cli exec tsx src/index.ts tree --worktree <path>   # the CLI, from source

cp .env.example .env      # desktop app only: point DATABASE_URL at your local Postgres
pnpm desktop              # run the desktop app in dev (electron-vite dev)
```

Checks:

```bash
pnpm type-check    # tsc --noEmit across workspaces
pnpm lint          # oxlint --fix (ultracite presets)
pnpm format        # oxfmt
pnpm test          # vitest (core, node, cli, desktop and www)
```

Single test:

```bash
pnpm --filter=@branchkit/core exec vitest run src/worktree-naming.test.ts
pnpm --filter=@branchkit/core exec vitest run -t "assessMigrationStatus"   # by name
pnpm --filter=@branchkit/desktop exec vitest run src/main/actions.test.ts
```

## Build the CLI

`node apps/cli/scripts/one-file.mjs` makes the program for your computer, and
`pnpm --filter=@branchkit/cli bundle` writes `apps/cli/dist`, laid out like a release. To
install from it, see the [CLI README](apps/cli/README.md#install).

## Build & package the desktop app

The app is built and packaged from `apps/desktop`, not via the Turbo `build` task:

```bash
pnpm --filter=@branchkit/desktop vendor:pg   # vendor per-arch pg_dump/pg_restore binaries
pnpm --filter=@branchkit/desktop compile     # build:cli + electron-vite build
pnpm --filter=@branchkit/desktop pack:dir    # unsigned local app bundle (no signing needed)
pnpm --filter=@branchkit/desktop dist        # produce the signed .dmg + .zip (electron-builder)
```

`notarize: true` is set in `apps/desktop/electron-builder.yml`, but it **skips gracefully**
when the `APPLE_*` creds are absent — so `pack:dir` / `dist` still produce a working local
build without any signing setup. Provide `CSC_LINK` / `CSC_KEY_PASSWORD` +
`APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` to sign + notarize.

## Releasing

Releases are automated end-to-end (see `.github/workflows/`):

- **Conventional Commits are required on `main`.** [release-please](https://github.com/googleapis/release-please)
  derives the next version and the changelog from commit prefixes: `fix:` → patch, `feat:` →
  minor, `feat!:` / a `BREAKING CHANGE:` footer → major, or minor while the version is 0.x.
  A `Release-As: X.Y.Z` footer forces a version, and `1.0.0` comes only from that. `chore:` / `docs:` / `refactor:` /
  `test:` / `deps:` don't bump the version. A commit that doesn't move a version is fine — just
  keep the prefix.
- Releases are those of the standalone CLI (`apps/cli`). Commits that only touch
  `apps/desktop`, `apps/www` or `packages/ui` release nothing.
- release-please maintains a rolling **release PR**; merging it tags `vX.Y.Z`, publishes a
  GitHub Release whose body is the changelog, and triggers `release-cli.yml` to publish the
  CLI (see [its README](apps/cli/README.md#releasing)). Never hand-edit the version.
- **The desktop app (beta) has its own channel** and never touches the CLI's releases. To put
  out a version, set it in `apps/desktop/package.json` on `main` (plain `X.Y.Z`), push the tag
  `desktop-vX.Y.Z`, and run the **Release Desktop** workflow with that tag. It signs and builds
  for macOS and Linux; with _publish_ on, it uploads everything to the one `desktop-beta`
  prerelease, which people download from and the app updates from. It needs the five signing
  secrets listed above. Leave _publish_ off for a trial build.

## The desktop app's own CLI

`branchkit-desktop` lives in `apps/desktop/src/cli/`, ships inside the app and is what its
agent hooks call. It is separate from the `branchkit` CLI in `apps/cli`. Run it from source
with:

```bash
pnpm --filter=@branchkit/desktop exec tsx src/cli/index.ts <command>
```

## Architecture invariants

- **Never guess database names or reimplement migration logic in the app** — import from
  `@branchkit/core`. This is the single most important rule.
- **Promote is guarded identically in `branchkit`, the desktop app and `branchkit-desktop`** via `assessMigrationStatus`,
  compared against the primary worktree.
- **DB names are string-interpolated into SQL**, so every name must pass
  `assertSafeIdentifier` / originate from `slugifyBranch`, and destructive ops must refuse
  the base/snapshot names.
- **Provenance lives in the databases** as a JSON `COMMENT ON DATABASE` — there is no
  datastore and no migrations for the tool itself.

The rules for the whole repo are in [CLAUDE.md](CLAUDE.md). Each app and package has one of its own with
the details, such as [that of core](packages/core/CLAUDE.md).
