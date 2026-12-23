# packages/node — electron-free Node infrastructure

Shared by the Electron main process, the app's own CLI (`branchkit-desktop`) and the
standalone CLI (`apps/cli`). Neither CLI may import from `apps/desktop/src/main`. **This package must stay electron-free** — it is bundled
into both CLIs (`bundle`, `build:cli`) and its smoke run fails on any electron leak; an
oxlint override also forbids `electron` imports here. Core stays free of the `pg`
runtime dependency; this package is where pg-composing infra lives.

## Modules (`src/`)

- `git.ts` — git porcelain wrappers (worktree list/branch resolution, stale-worktree
  detection, `lastFetchAt` FETCH_HEAD age, `gitCommonDir` shared-gitdir resolution,
  `fetchOrigin` — the one sanctioned `git fetch origin`, per-repoDir coalesced,
  optional non-interactive env + timeout, invalidates the fetch-staled caches on
  success; `invalidateRepoStateCaches` for externally-observed git activity — the
  app's gitdir watcher); owns `StaleWorktree`.
- `origin-migrations.ts` — `resolveOriginMigrations`: best-effort read of the
  migrations committed on origin's default branch (all-null on any failure), shared
  by the CLI and the app's promote path so the origin-aware promote guard sees
  identical state everywhere. It never fetches itself; freshness comes from the
  per-project opt-in background fetch, the app's Fetch now action, or the CLI's
  explicit `--fetch` — all via `fetchOrigin`.
- `pg-client.ts` — node-postgres `PgConnector` implementations (`createConnector`, `createPooledConnector`,
  catalog queries, connection testing); owns `TestConnectionResult`.
- `pg-tool-runner.ts` — `pg_dump | pg_restore` runner over bundled binaries
  (`resources/pg/<platform>-<arch>/<major>/`); electron-free path handling (the
  electron path resolution stays in `main/pg-tools.ts`).
- `snapshot-sync.ts` — core's `SnapshotSync`: finds the rows of base that changed since the
  snapshot was taken by their transaction id (`xmin`) and copies only those; its header says
  how and why that is exact. It refuses what it can't do right, and core makes a full copy.
  Only `apps/cli` passes it to the factory, so the app doesn't bundle `pg-copy-streams`.
- `pg-connection-url.ts` — `pgConnectionParams`: host/port/user/password from a
  postgres URL with the libpq defaults, shared by `pg-client` and `pg-tool-runner`.
- `pg-major.ts` — probed server version → bundled binary major.
- `migration-factory.ts` — `buildMigrationAdapter(settings)` mapping migration settings
  onto core's adapters.
- `integration-templates.ts` / `integration-config.ts` — agent-hook config templates +
  detect/merge logic (`.claude/settings.json`, `.cursor/worktrees.json`,
  `.codex/hooks.json`); owns `IntegrationTool`.
- `worktree-db-name.ts` — branch resolution shared by the app's actions and the desktop
  CLI (refuses detached HEAD with one shared error).
- `worktree-link.ts` — git/catalog side of core's worktree-link: reads/writes the token
  file and the clone's id (`.git/branchkit-repo-id`), `liveWorktreeTokens` (from `<common>/worktrees/*`, no git per worktree),
  `listWorktreesWithTokens`, `linkContextAt` (live tokens + branches, local branches),
  `worktreeLinkState`, `linkedDbFor`, `resolveWorktreeDb`, `listedWorktreeDb` (read-only,
  for the app's diffs). A token write that fails (read-only admin dir) degrades to unlinked.
- `worktree-records.ts` — the git side of core's `orphans`: every worktree git has a record of, also one whose
  folder is gone, and the clone's id. Throws on a record it can't read, where `worktree-link.ts` leaves it out.
- `worktree-ops-factory.ts` — the single factory composing core's `WorktreeOpsContext`
  (connector, pg tools, adapter) for both the app and the CLI.
- `cli-projects.ts` — the `cli-projects.json` contract types (`CliProjectEntry`,
  `CliProjectsFile`); the writer stays in the app (`main/cli-config.ts`).
- `testing/with-platform.ts` — test helper overriding `process.platform`.

Tests are co-located `*.test.ts`; `*.integration.test.ts` runs against a real
Postgres via testcontainers (auto-skipped when Docker is unavailable).
