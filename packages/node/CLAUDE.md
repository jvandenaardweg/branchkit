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
- `exec-git.ts` — `execGit`, the one place that starts git here, with core's `gitEnv`. `askGit` in `git.ts` is the same for
  a question that may fail.
- `origin-migrations.ts` — `resolveOriginMigrations`: best-effort read of the
  migrations committed on origin's default branch (all-null on any failure), shared
  by the CLI and the app's promote path so the origin-aware promote guard sees
  identical state everywhere. It never fetches itself; freshness comes from the
  per-project opt-in background fetch, the app's Fetch now action, or the CLI's
  explicit `--fetch` — all via `fetchOrigin`. `promoteRequest` puts it into what the guard gets, for all three.
- `pg-client.ts` — node-postgres `PgConnector` implementations (`createConnector`, `createPooledConnector`,
  catalog queries, connection testing); owns `TestConnectionResult`.
- `pg-tool-runner.ts` — `pg_dump | pg_restore` runner over bundled binaries
  (`resources/pg/<platform>-<arch>/<major>/`); electron-free path handling (the
  electron path resolution stays in `main/pg-tools.ts`).
- `snapshot-sync.ts` — core's `SnapshotSync`: finds the rows of base that changed since the
  snapshot was taken by their transaction id (`xmin`) and copies only those; its header says
  how and why that is exact. It refuses what it can't do right, and core makes a full copy.
  Only `apps/cli` passes it to the factory, so the app doesn't bundle `pg-copy-streams`.
- `shared-counters.ts` — experimental, and only when the user turned it on: has the branches of a project take their ids from the
  base's counters, through hidden triggers whose SQL is in `shared-counters-sql.ts`. Core calls it on a new copy
  (`ctx.shareCounters`) and on a new base (`ctx.keepCounters`), and only `apps/cli` passes it. Rules to keep: an insert never fails
  over it; nothing of it is in a schema dump; the triggers run with the rights of whoever adds the row, and what needs a superuser
  is in functions that touch no table of the project; the rows of a migration keep the branch's own numbers. `merge/` goes by `readShared`: past that number a counter says nothing about a row.
- `merge/` — `branchkit merge` (only `apps/cli` uses it). `merge.ts` is the way in and runs inside core's
  `withBranchLock`; `changes.ts` loads what the source changed since the start into temp tables of the
  target, `stays.ts` takes out the new rows whose number is taken, `classify.ts` and `checks.ts` find the
  conflicts, `write.ts` writes, `undo.ts` moves the start on and can take the merge back, by merging what was there
  before it, `start-schema.ts` runs new migrations on the start, and `migrated-rows.ts` finds out which rows those
  added are the same everywhere. Rules to keep: an id never changes; nothing is written while a conflict is open;
  the target commits before the start, so a merge that is cut short is finished by the next one; a row older
  than the start's `syncPoint` or the branch's `startPoint` is the same as in the start, or that point is
  removed; and what the target can't take does not go into the start, or the next merge the other way deletes it in the
  source. `known_rows` in the start remembers such a row, so that it is asked about once (`left-out.integration.test.ts`).
  An undo has to know what every later merge into that database brought, from any branch: `merges` in the database's comment
  has them all, also one that wrote nothing, and when one's start no longer keeps it the undo refuses.
  `loose-ids.ts` only warns: it goes by names and numbers, so it must never stop a merge.
  `merge-random.integration.test.ts` compares random merges with
  `testing/merge-oracle.ts`, a second merge that shares no code with this one: a new rule goes into both. It runs on
  Postgres 13, the oldest version there is support for.
  `changes.integration.test.ts` counts how many rows a merge reads, as reading too many changes nothing else.
  `MERGE_RANDOM_SECONDS` makes it run longer, and `MERGE_TEST_URL` on a server of your own.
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
- `checkout.ts` — which database a checkout uses, decided here for both CLIs and the app: `own`, the `base` it chose,
  `undecided`, or `primary` (the primary checkout, whose branch has none of its own). `settleCheckout` for a command that
  acts on it (it records what ties the database to the checkout), `readCheckout` for one that only looks, `judgeCheckout`
  with lists at hand, `findBranchDb` for a branch by name, `refusalAt` for why `new` would refuse; `worktreeLinkState`, `worktreeDbAt` and `listedWorktreeDb` are
  the app's. Don't work this out from a branch, a token or a file in new code.
- `worktree-link.ts` — reads and writes what Branchkit keeps in git: the token file, the choice for
  the base, the clone's id (`.git/branchkit-repo-id`) and the branches' records in the git config. `listWorktreesWithTokens`
  and `linkContextAt` (live tokens + branches, local branches) read `<common>/worktrees/*`, with no git per worktree.
  A token write that fails (read-only admin dir) degrades to unlinked.
  `listLocalBranches` reads the branches' ids, and only linking a database writes one.
  Best effort: git doesn't wait for its config lock, so a write is tried again, and no command fails over it.
  `branch.<name>.branchkitdb` is the exception: a branch in the primary checkout has no other link to its database.
- `worktree-records.ts` — the git side of core's `orphans`: every worktree git has a record of, also one whose
  folder is gone and with its token, and the clone's id. Throws on a record it can't read, where `worktree-link.ts` leaves it out.
  `seenFromClone` marks the databases that another clone still uses, or whose branch was deleted. Core's `matchWorktreeDb`,
  `assignWorktreeDbs` and `judgeOrphans` go by those marks, so give them a list that went through it.
- `left-over.ts` — `leftOverDbs`, which databases no worktree uses and why one may still be in use: what the CLI, the app
  and `branchkit-desktop` all go by before they call a database an orphan or sweep it.
- `worktree-ops-factory.ts` — the single factory composing core's `WorktreeOpsContext`
  (connector, pg tools, adapter) for both the app and the CLI.
- `cli-projects.ts` — the `cli-projects.json` contract types (`CliProjectEntry`,
  `CliProjectsFile`); the writer stays in the app (`main/cli-config.ts`).
- `testing/with-platform.ts` — test helper overriding `process.platform`.

Tests are co-located `*.test.ts`; `*.integration.test.ts` runs against a real
Postgres via testcontainers (auto-skipped when Docker is unavailable).
