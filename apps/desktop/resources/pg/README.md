# Bundled Postgres client binaries

`pg_dump` / `pg_restore` (+ their non-system shared libraries, made relocatable) used by
the `refresh` / `backup` / `promote` actions. One bundle per Postgres major; at runtime the
app queries the server's version and picks the matching bundle (smallest bundled major >=
the server's — pg_dump refuses newer servers, and pg_restore >= 17 emits
`SET transaction_timeout`, which servers < 17 reject). Layout:

```
resources/pg/<platform>-<arch>/<major>/{bin,lib}/   # platform ∈ {darwin,linux}, arch ∈ {arm64,x64}
  e.g. resources/pg/darwin-arm64/18/bin/pg_dump
       resources/pg/linux-x64/16/lib/libpq.so.5
```

The same keyed path is used in the repo, in dev, and packaged
(`<Resources>/pg/<platform>-<arch>/…`); each shipped artifact carries only its own
`<platform>-<arch>` subtree. Each bundle contains a `manifest.json`
(`{major, version, platform, arch, source, vendoredAt}`) recording provenance for
debugging (nothing consumes it programmatically).

Bundled majors: **16** (servers <= 16) and **18** (servers 17-18).

**Every shipped bundle is vendored in CI at release time
(`.github/workflows/release-desktop.yml`)** — uniform provenance and automatic
openssl/krb5 CVE pickup on every release. The `darwin-arm64` tree is additionally
**committed as a dev seed** so clones and fresh git worktrees can run
refresh/backup/promote without setup; it never ships — the mac release leg deletes the
whole committed `darwin-*` tree before re-vendoring, so a stale committed major fails
the bundle-existence assert instead of shipping. Dev on any other platform+arch needs a
one-time vendor per bundled major (on a matching host, with the source PostgreSQL
installed):

```bash
pnpm --filter=@branchkit/desktop vendor:pg                                          # from PATH
pnpm --filter=@branchkit/desktop vendor:pg -- --from /opt/homebrew/opt/postgresql@16/bin
```

The script (`scripts/vendor-pg-binaries.mjs`) copies the source `pg_dump`/`pg_restore`
(output dir keyed by their major) plus every non-system shared library they transitively
link, then makes the bundle relocatable and verifies both tools run (`--version`) from
the vendored location:

- **darwin**: deps via `otool -L`, install names rewritten to `@loader_path`, each file
  ad-hoc re-signed (requires the Xcode command line tools). An unresolvable ref is a
  hard error.
- **linux**: deps via `ldd`, rpaths set to `$ORIGIN` with `patchelf` (must be installed);
  glibc/loader/gcc-runtime libs are never bundled, any `=> not found` ldd line is a hard
  error.

On both platforms the verify step asserts every bundled dep resolves from the bundle's
`lib/` rather than the build host (the `--version` run alone can't catch that — the
build host still has the source install).

**macOS floor caveat**: Homebrew bottles target the OS release of the machine they were
built for, so the mac bundles inherit the CI runner's deployment target (the release
workflow prints each bundle's `LC_BUILD_VERSION minos` for inspection). Users on an
older macOS than that floor keep create/drop/list/topology but get a clear bundled-tool
error from refresh/backup/promote.

The source PostgreSQL install can be removed afterwards.

## Licenses

The bundles contain unmodified builds of other projects (only their library paths are
rewritten). Their license texts are in [`licenses/`](licenses), which also ships in the app:

| Files | Project | License |
|---|---|---|
| `pg_dump`, `pg_restore`, `libpq` | [PostgreSQL](https://www.postgresql.org/ftp/source/) | PostgreSQL License |
| `libcrypto`, `libssl` | [OpenSSL](https://github.com/openssl/openssl) | Apache-2.0 |
| `libkrb5`, `libk5crypto`, `libkrb5support`, `libgssapi_krb5`, `libcom_err` | [MIT Kerberos](https://kerberos.org/dist/) | MIT and others, see the text |
| `liblz4` | [LZ4](https://github.com/lz4/lz4) | BSD-2-Clause |
| `libzstd` | [Zstandard](https://github.com/facebook/zstd) | BSD-3-Clause |
| `libintl` | [GNU gettext](https://ftp.gnu.org/gnu/gettext/) | LGPL-2.1-or-later |

A Linux bundle can hold more libraries than these: check its `lib/` before a release.
