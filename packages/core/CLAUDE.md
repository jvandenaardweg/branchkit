# packages/core — framework-agnostic source of truth

All naming, migration, and provisioning logic lives here and is imported by both the
Docker CLI and the desktop app, so neither can predict a database name or
promote-safety verdict that differs from what the actual DB operations do.

## Modules (`src/`)

- `worktree-db.ts` — the Docker/psql **CLI** that mutates databases (refresh / backup /
  drop-backup / create / ensure / drop / promote / list). `tsx`-run, self-documenting header.
- `worktree-ops.ts` — the **in-process** equivalent used by the app: same operations, but
  SQL goes through an injected `PgConnector`, dump/restore through an injected
  `PgToolRunner`, progress via `onEvent`. Both this and `worktree-db.ts` share the
  naming/migration guards and refuse to touch base/snapshot.
- `worktree-naming.ts` — the naming contract: `BASE_DB`, `SNAPSHOT_DB`, `DEV_DB_PREFIX`,
  `slugifyBranch`, `devDbNameForBranch`, backup naming, slug-collision detection.
- `worktree-migrations.ts` — drift assessment (`assessMigrationStatus`, `migrationsBehind`,
  `listOnDiskMigrations`) that decides promote-safety.
- `migration-sql.ts` — pure quote/comment-aware SQL statement splitter + DDL risk
  classifier + per-worktree diff assembly from an assessment.
- `migration-runner.ts` — spawns the project's migrate command with streamed output.
- `worktree-provision.ts` — `provisionWorktreeDb`, the single ensure-or-create +
  optional-shadow + always-inject-env orchestrator. **Every provisioning surface (app
  actions, CLI, hooks) must go through it** so none can provision differently.
- `env-injection.ts` — env-file injector (`setEnvKey`, `injectConnection`, shadow
  `SHADOW_<key>` support) that writes a branch's `DATABASE_URL` into `.env.local`.
- `injection-settings.ts` — the injection settings contract, split from the injector.
- `project-schema.ts` — zod project-input schema shared by the renderer form and the
  main process's `ConfigStore.validate`. The only module that imports zod.
- `migration-adapter.ts` / `pg-ports.ts` — the `MigrationAdapter` (Prisma/none) and the
  `PgConnector`/`PgToolRunner` port interfaces the app injects into `worktree-ops`.
- `promote-presentation.ts` — pure `MigrationStatus → label/tone/verdict` functions
  (`promoteSafety`, `snapshotDriftStatus`, `migrationPillLabel`) so every UI renders the
  same promote-safety story. No React.
- `testing/` — shared test fakes (`fake-pg.ts`, `fake-shell.ts`).

## Rules

- **Renderer-safe modules must stay dependency-free / node-free**: `worktree-naming`,
  `injection-settings`, `migration-sql`, `promote-presentation`, `project-schema` are
  imported from the sandboxed renderer — never add node-only imports to them.
  `env-injection` and `worktree-ops` are node-only; never import them from the renderer.
- Tests are co-located `*.test.ts`; `worktree-ops.integration.test.ts` runs against a
  real Postgres via testcontainers (part of `pnpm test`, auto-skipped when Docker is
  unavailable).
