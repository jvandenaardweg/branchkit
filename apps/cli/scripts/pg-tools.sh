#!/bin/sh
# Builds the pg_dump and pg_restore that go into the one-file CLI (scripts/one-file.mjs), from PostgreSQL's own source.
#
#   scripts/pg-tools.sh darwin-arm64 | darwin-x64     on a Mac, with Xcode's command line tools
#   scripts/pg-tools.sh linux-arm64 | linux-x64       anywhere with Docker
#
# They end up in out/pg-tools/<target>, about 1 MB each. They need no other library on the computer: only the system's own
# on a Mac, and none at all on Linux. What Branchkit has no use for is left out: compression, encrypted connections and
# translated messages. The newest version is enough, because pg_dump copies every older server too.
set -eu

VERSION=19.0
SHA256=a89fd70efbad6a08c7dbed8d4872e3af30170d9e5ca9dc7906523be95b4e692d
ALPINE=alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f

target=${1:?"which system? darwin-arm64, darwin-x64, linux-arm64 or linux-x64"}
here=$(cd "$(dirname "$0")" && pwd)
out=${OUT:-$here/../out/pg-tools/$target}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

download() {
  # Without --retry-all-errors, curl gives up when a connection is refused or breaks off.
  curl -fsSL --connect-timeout 20 --retry 5 --retry-all-errors "https://ftp.postgresql.org/pub/source/v$VERSION/postgresql-$VERSION.tar.bz2" -o "$work/source.tar.bz2"
  [ "$(sha256 "$work/source.tar.bz2")" = "$SHA256" ] || {
    echo "the source of PostgreSQL $VERSION does not match its checksum" >&2
    exit 1
  }
}

# Any arguments go to configure. The messages of a build that fails are at the end of build.log.
compile() {
  tar xjf "$work/source.tar.bz2" -C "$work"
  cd "$work/postgresql-$VERSION"
  {
    # One folder after the other: in parallel, two of them would build the same library at the same time.
    # Without OpenSSL they are small and need no library, but can't encrypt: ownToolsLackTls() in own-tools.ts keeps them
    # away from connections that ask for it.
    ./configure --without-readline --without-icu --without-zlib --without-openssl --disable-nls "$@" &&
      make -C src/backend generated-headers &&
      make -j4 -C src/common &&
      make -j4 -C src/port &&
      make -j4 -C src/interfaces/libpq &&
      make -j4 -C src/fe_utils &&
      make -j4 -C src/bin/pg_dump pg_dump pg_restore
  } >"$work/build.log" 2>&1 || {
    tail -30 "$work/build.log" >&2
    exit 1
  }
}

build_mac() {
  export MACOSX_DEPLOYMENT_TARGET=11.0
  case $target in
    darwin-x64) compile --host=x86_64-apple-darwin CC="clang -arch x86_64" CFLAGS=-Os ;;
    *) compile --host=aarch64-apple-darwin CC="clang -arch arm64" CFLAGS=-Os ;;
  esac
  # Once more, with libpq inside instead of as a library beside it.
  lib=$PWD/src
  rm src/bin/pg_dump/pg_dump src/bin/pg_dump/pg_restore
  make -s -C src/bin/pg_dump pg_dump pg_restore \
    libpq_pgport="-L$lib/common -lpgcommon_shlib -L$lib/port -lpgport_shlib $lib/interfaces/libpq/libpq.a -L$lib/common -lpgcommon -L$lib/port -lpgport" 2>>"$work/build.log"
  for tool in pg_dump pg_restore; do
    strip "src/bin/pg_dump/$tool"
    codesign --force --sign - "src/bin/pg_dump/$tool" 2>>"$work/build.log"
    if otool -L "src/bin/pg_dump/$tool" | tail -n +2 | grep -v /usr/lib/libSystem; then
      echo "$tool needs the library above, which not every Mac has" >&2
      exit 1
    fi
    cp "src/bin/pg_dump/$tool" "$out/$tool"
  done
}

# Runs in Alpine Linux, whose C library can be linked into a program.
build_linux() {
  apk add --no-cache bison build-base curl flex linux-headers perl >/dev/null
  download
  compile CFLAGS="-Os -ffunction-sections -fdata-sections"
  lib=$PWD/src
  cd src/bin/pg_dump
  # libpq.a calls a few functions by the name they have in the shared library.
  names=
  for name in pg_char_to_encoding pg_encoding_to_char pg_valid_server_encoding pg_valid_server_encoding_id pg_utf_mblen; do
    names="$names -Wl,--defsym=$name=${name}_private"
  done
  # What both use: all but the files of one of them, which are named in src/bin/pg_dump/Makefile.
  shared=
  for file in *.o; do
    case $file in pg_dump.o | common.o | pg_dump_sort.o | pg_restore.o) ;; *) shared="$shared $file" ;; esac
  done
  link_static pg_dump pg_dump.o common.o pg_dump_sort.o
  link_static pg_restore pg_restore.o
}

link_static() {
  tool=$1
  shift
  # shellcheck disable=SC2086 # lists of files and options
  gcc -static -s -Wl,--gc-sections $names "$@" $shared "$lib/fe_utils/libpgfeutils.a" -Wl,--start-group \
    "$lib/interfaces/libpq/libpq.a" "$lib/common/libpgcommon.a" "$lib/port/libpgport.a" -Wl,--end-group -lm -o "$out/$tool"
}

mkdir -p "$out"
case $target in
  darwin-*)
    download
    build_mac
    ;;
  linux-*)
    if [ -e /etc/alpine-release ]; then
      build_linux
    else
      # Which says itself what it built.
      arch=${target#linux-}
      docker run --rm --platform "linux/$([ "$arch" = x64 ] && echo amd64 || echo "$arch")" -e OUT=/out \
        -v "$here:/scripts:ro" -v "$(cd "$out" && pwd):/out" "$ALPINE" sh /scripts/pg-tools.sh "$target"
      exit
    fi
    ;;
  *)
    echo "unknown system: $target" >&2
    exit 2
    ;;
esac
echo "built $target: PostgreSQL $VERSION's pg_dump and pg_restore, $(du -k "$out/pg_dump" | cut -f 1) and $(du -k "$out/pg_restore" | cut -f 1) kB"
