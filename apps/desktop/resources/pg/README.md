# Bundled Postgres client binaries

`pg_dump` / `pg_restore` (+ their non-system dylibs, relocated to `@loader_path`) used by
the `refresh` / `backup` / `promote` actions. One bundle per Postgres major; at runtime the
app queries the server's version and picks the matching bundle (smallest bundled major >=
the server's — pg_dump refuses newer servers, and pg_restore >= 17 emits
`SET transaction_timeout`, which servers < 17 reject). Layout:

```
resources/pg/
  arm64/<major>/{bin,lib}/   # Apple Silicon — vendored on an arm64 host
  x64/<major>/{bin,lib}/     # Intel — vendored on an x64 host / CI runner
```

Bundled majors: **16** (servers <= 16) and **18** (servers 17-18).

Generate per-arch, per-major (on a host of that arch, with the source PostgreSQL installed):

```bash
pnpm --filter=@pg-worktrees/desktop vendor:pg                                          # from PATH
pnpm --filter=@pg-worktrees/desktop vendor:pg -- --from /opt/homebrew/opt/postgresql@16/bin
```

The script (`scripts/vendor-pg-binaries.mjs`) copies the source `pg_dump`/`pg_restore`
(output dir keyed by their major), pulls in every non-system dylib they transitively link,
rewrites all install names to `@loader_path`, ad-hoc re-signs each file, and verifies
`pg_dump --version` runs from the vendored location. The Homebrew source can be uninstalled
afterwards. PostgreSQL's license permits redistribution.
