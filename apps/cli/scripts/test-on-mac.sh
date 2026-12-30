#!/bin/sh
# Tests the program for a Mac that scripts/one-file.mjs made, on a Postgres server of its own: GitHub's Macs have no Docker.
#
#   scripts/test-on-mac.sh darwin-arm64 | darwin-x64 [test file...]     on a Mac of that kind, with out/pg-tools of that kind too
#   scripts/test-on-mac.sh download                                     only gets what the tests need from the internet
#
# Homebrew has no Postgres ready for Intel Macs any more. This one runs on both kinds, whatever its name says.
#
# The Intel Macs of GitHub are slow, and one day much slower than the other. The time limits in these tests leave room for that.
set -eu

POSTGRES=17.12.0
SHA256=aa639f96ffc1358a6191364835d93a8739289cee01d95ff1eab54ffe365625a8

target=${1:?"which program? darwin-arm64 or darwin-x64"}
shift
cd "$(dirname "$0")/.."

name=embedded-postgres-binaries-darwin-amd64
jar=out/$name-$POSTGRES.jar

# Without --retry-all-errors, curl gives up when a connection is refused or breaks off.
download() {
  curl -fsSL --connect-timeout 20 --retry 5 --retry-all-errors "$1" -o "$2.part"
  mv "$2.part" "$2"
}

mkdir -p out
[ -f "$jar" ] || download "https://repo1.maven.org/maven2/io/zonky/test/postgres/$name/$POSTGRES/$name-$POSTGRES.jar" "$jar"
echo "$SHA256  $jar" | shasum -a 256 --check --quiet

if [ "$target" = download ]; then
  # Where e2e/earlier-releases.test.ts looks for them. It checks them, and gets one that is not there itself.
  releases=node_modules/.cache/branchkit-releases
  mkdir -p "$releases"
  for version in $(sed -n 's/^  {.* sha256: .* version: "\([0-9.]*\)" },$/\1/p' src/e2e/earlier-releases.test.ts); do
    download "https://github.com/jvandenaardweg/branchkit/releases/download/v$version/branchkit.cjs" "$releases/$version.cjs"
  done
  exit
fi

[ $# -gt 0 ] || set -- one-file e2e/terminal e2e/killed e2e/earlier-releases
work=$(mktemp -d)
trap '"$work/bin/pg_ctl" --pgdata="$work/data" --mode=immediate stop; rm -rf "$work"' EXIT

unzip -p "$jar" '*.txz' | tar -xJ -C "$work"

export LC_ALL=en_US.UTF-8
"$work/bin/initdb" --username=postgres --auth=trust "$work/data" >/dev/null
"$work/bin/pg_ctl" --pgdata="$work/data" --options="-p 55432" --log="$work/log" --wait start

BRANCHKIT_BIN="out/$target/branchkit" BRANCHKIT_TEST_PG="${POSTGRES%%.*}" BRANCHKIT_TEST_URL=postgres://postgres@127.0.0.1:55432/postgres \
  pnpm exec vitest run "$@"
