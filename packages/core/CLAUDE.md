# packages/core — framework-agnostic source of truth

All naming, migration, and provisioning logic lives here and is imported by both the
standalone CLI and the desktop app, so neither can predict a database name or
promote-safety verdict that differs from what the actual DB operations do.

## Modules (`src/`)

- `worktree-ops.ts` — the **in-process** DB operations used by the app and the CLI: SQL
  goes through an injected `PgConnector`, dump/restore through an injected
  `PgToolRunner`, progress via `onEvent` (log lines plus `step:start`/`step:done`/
  `progress` events that renderers turn into checklists). Refuses to touch
  base/snapshot and honors pins — except `purgeProjectDbs` (delete-project cleanup),
  which deliberately drops the snapshot and pinned databases too, selecting by name
  prefix alone (no provenance check), so it only ever runs behind the delete-project
  confirm. Re-exports the split-out provenance/catalog modules,
  so importers keep one surface.
  A promote or restore makes both copies (`<snapshot>_next`, `<snapshot>_next_base`) while base stays
  in use, then `swapInBase` renames base to the backup and the copy to base. Keep that ONE query
  string: Postgres runs it as one transaction, so a failure or a kill can never leave no base.
  A branch or checkpoint is made the same way: `installCopy` finishes its copy in `<snapshot>_next` and renames it into place
  together with its record. Never copy straight into the name of a branch.
  Whatever builds, replaces or clones the snapshot runs inside `withSnapshotLock` (a Postgres
  advisory lock, so parallel agents take turns); it is not reentrant, so code inside calls
  the unlocked functions (`refreshSnapshotLocked`), never the exported ones. What copies or
  replaces a worktree DB holds `withBranchLock` too, always taken before the snapshot's.
  Also keeps **starting copies**, the data each branch began with (a merge compares against it).
  The snapshot is that copy until its data changes: then `keepStart` copies it, or
  `installSnapshot` renames it instead of dropping it, to `start_<base>_<id>`, but only while a
  branch or checkpoint refers to it (`start` = its `startId`). `dropUnusedStarts` runs after
  whatever removes a reference. Never change the snapshot's data without a new `startId`.
  A merge moves its branch's start on, so it gets it from `privateStart`, which first copies one that
  anything else began with too.
  Also owns **checkpoints** (`saveCheckpoint`/`restoreCheckpoint`/`dropCheckpoint`/
  `dropCheckpointsOf`) and **forks** (`forkWorktreeDb`) — TEMPLATE copies of a LIVE
  worktree DB, used by the standalone CLI only. Checkpoint databases are named
  `ckpt_<db>_<name>`, deliberately outside the dev prefix so no catalog query lists or
  sweeps them; ownership is provenance (`checkpointOf`), never the name.
- `db-meta.ts` — the `DbMeta` provenance model (JSON `COMMENT ON DATABASE`). A comment names the database's kind
  (`kindOf`; base, snapshot, branch, checkpoint, shadow or backup) and a version, and holds only that kind's fields:
  parse/sanitize/read/write, shared by the app's topology and the CLI.
- `db-catalog.ts` — read-only catalog enumeration (`listWorktreeDbs`,
  `listWorktreeDbsWithMeta`, `listManagedDbs`, `listStartCopies`) with LIKE-escaped prefixes.
- `db-grants.ts` — what a promote keeps of the base it replaces: owners and privileges, also those of the database itself.
  What the branch was granted beyond what it began with stays. What the role may not set becomes one warning. `cloneViaDump` uses it too.
- `db-settings.ts` — `copyDbSettings`, what `ALTER DATABASE … SET` put on a database. Neither TEMPLATE nor a dump copies
  it, so whatever makes a branch, checkpoint, backup or new base in `worktree-ops.ts` calls it too.
- `snapshot-freshness.ts` — whether base has rows written since the snapshot was taken:
  the snapshot records base's `pg_stat_database` row-write counter (`baseWrites`) when
  it is built, and `snapshotDataFreshness` compares it with base's current one (no
  connection to base). Advisory only, for `tree` and the app: the counter lags some seconds.
  What a clone gets is decided by `syncSnapshotBeforeClone` in `worktree-ops.ts`. With a
  `snapshotSync` in the context (the standalone CLI) it copies base's changed rows into the
  snapshot, else makes a full copy: base's files while nobody is connected, else a dump.
  Without one (the app) it repairs schema drift only, and data is refreshed on request.
  A refresh builds into `<snapshot>_next` and swaps it in, so a failed one keeps the old
  snapshot.
- `worktree-link.ts` — which database belongs to which worktree: a random token in the
  worktree's git admin dir (`git rev-parse --git-path branchkit-id`) matched against the
  `worktreeToken` in the database's provenance, so a branch rename or `git worktree move`
  keeps the database; a branch *switch* does not (a link is followed only while its
  recorded branch is current, renamed, gone without a word on which of the two, or HEAD is detached; after a delete it is no
  other branch's, see `branchDeleted`, which `seenFromClone` in node sets). `matchWorktreeDb` (linked → adopt the derived name, if its record says Branchkit made it → new; detached
  worktrees get `<prefix>wt_<dir>`) and `assignWorktreeDbs` (listings) are the only rules —
  never map a worktree to a database by `devDbNameForBranch` alone.
- `branch-id.ts` — what the branch recorded on a database is called now (`branchNow`, `branchById`): the branch's id in
  the git config (`branch.<name>.branchkitid`, moved by `git branch -m`) matched against `worktreeBranchId` in the
  provenance. Never compare `worktreeBranch` with a branch's name directly. In the primary checkout, which has no token,
  a branch has a database of its own once `branch.<name>.branchkitdb` names it, and its id is the token. `holdersOf` tells
  that branch from one that only got the record from `git branch -c`.
- `orphans.ts` — `judgeOrphans`, which databases may be dropped together without a look at each (the CLI's
  `prune`, and what its `tree` calls an orphan): stricter than `findOrphanDbNames`, which only says that no live worktree claims a database.
  In doubt it skips one, with the reason. Never sweep on `findOrphanDbNames` alone in new code.
- `errors.ts` — `RefusalError`/`isRefusalError`, the typed guard-refusal contract:
  guards throw it, the CLI maps it to exit 2 by type (never by message text).
- `worktree-naming.ts` — the naming contract: `NamingConfig`, `defaultNamingForBase`,
  `slugifyBranch`, `devDbNameForBranch`, backup naming, slug-collision detection.
- `worktree-migrations.ts` — drift assessment, pure but for `readMigrationStatus` (`assessMigrationStatus`,
  `missingFrom`, `basePendingMigrations`, `mainCheckoutDrift`) that decides
  promote-safety; optional `originMigrations` input adds the origin-aware verdicts
  (`aheadMergedUpstream`, `behindOrigin`). `readMigrationStatus` reads what it needs and
  judges that: the promote guard and everything that shows its verdict go through it.
- `format-size.ts` — how a database's size is written.
- `migration-sql.ts` — pure quote/comment-aware SQL statement splitter + DDL risk
  classifier + per-worktree diff assembly from an assessment.
- `data-diff.ts` — exact data diff of a worktree DB vs the current base (per-table
  fingerprint short-circuit + PK-matched row buckets), powering the pre-promote review
  in the app and CLI. Advisory only — it never gates promote.
- `table-rows.ts` — the rows behind that diff's counts: which ones and in which columns, or one row as each side has it.
- `schema-diff.ts` — the schema of a worktree DB vs the current base (columns, constraints,
  indexes, enums), read from the catalogs of both; the CLI's `diff`. Never writes DDL.
- `migration-runner.ts` — spawns the project's migrate command with streamed output.
- `process-tree.ts` — `killProcessGroup`, the whole-tree SIGKILL both shell runners
  (migrate + injection command) use on cancel/timeout.
- `git-env.ts` — `gitEnv`, the environment for every git command we run: without the variables by which git tells a hook
  which repository it is in, as those go before `-C`. In node and the apps, use `execGit` or `askGit` from `packages/node`, which have it.
- `worktree-provision.ts` — `provisionWorktreeDb`, the single ensure-or-create +
  optional-shadow + always-inject-env orchestrator. **Every provisioning surface (app
  actions, CLI, hooks) must go through it** so none can provision differently.
- `env-injection.ts` — env-file injector (`setEnvKey`, `injectConnection`, shadow
  `SHADOW_<key>` support) that writes a branch's `DATABASE_URL` into `.env.local`.
- `injection-settings.ts` — the injection settings contract, split from the injector.
- `project-schema.ts` — zod project-input schema shared by the renderer form and the
  main process's `ConfigStore.validate`. The only module that imports zod.
- `adapters/` — the `MigrationAdapter` port (`adapter.ts`, with the shared repo-scan BFS
  and `RefTreeReader`) and one module per adapter (`prisma.ts`, `prisma-8.ts`, `drizzle.ts`, `none.ts`);
  each adapter owns its detection probe, dir/tag pattern, migrate commands, and
  applied-migration naming (Drizzle maps hash rows back to journal tags via `journalDirs`).
  `pg-ports.ts` — the `PgConnector`/`PgToolRunner` port interfaces the app injects into
  `worktree-ops`.
- `promote-presentation.ts` — pure `MigrationStatus → label/tone/verdict` functions
  (`promoteSafety`, `snapshotDriftStatus`, `migrationPillLabel`) so every UI renders the
  same promote-safety story. No React.
- `testing/` — shared test fakes (`fake-pg.ts`).

## Rules

- **Renderer-safe modules must stay dependency-free / node-free**: `worktree-naming`,
  `injection-settings`, `migration-sql`, `promote-presentation`, `project-schema` are
  imported from the sandboxed renderer — never add node-only imports to them.
  `env-injection` and `worktree-ops` are node-only; never import them from the renderer.
- Tests are co-located `*.test.ts`; `worktree-ops.integration.test.ts` runs against a
  real Postgres via testcontainers (part of `pnpm test`, auto-skipped when Docker is
  unavailable).
