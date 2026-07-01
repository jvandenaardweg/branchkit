# Bundled Postgres client binaries

`pg_dump` / `pg_restore` (+ their non-system dylibs, relocated to `@loader_path`) used by
the `refresh` / `backup` / `promote` actions. Layout:

```
resources/pg/
  arm64/{bin,lib}/   # Apple Silicon — vendored on an arm64 host
  x64/{bin,lib}/     # Intel — vendored on an x64 host / CI runner
```

Generate per-arch (on a host of that arch, with a Homebrew PostgreSQL installed):

```bash
pnpm --filter=@pg-worktrees/desktop vendor:pg
```

The script (`scripts/vendor-pg-binaries.mjs`) copies the host's `pg_dump`/`pg_restore`, pulls
in every non-system dylib they transitively link, rewrites all install names to
`@loader_path`, ad-hoc re-signs each file, and verifies `pg_dump --version` runs from the
vendored location. PostgreSQL's license permits redistribution.
