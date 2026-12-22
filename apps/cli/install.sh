#!/bin/sh
# Install the standalone branchkit CLI: one Node bundle, checksum-verified.
#
#   curl -fsSL https://branchkit.dev/install.sh | sh                     # the CLI, the agent skill and a PATH line
#   curl -fsSL https://branchkit.dev/install.sh | sh -s -- --cli-only    # the CLI only, then prints next steps
#
# That address redirects to this file in the latest GitHub release (apps/www/public/_redirects).
#
# Layout: the bundle lives at $XDG_DATA_HOME/branchkit/branchkit.cjs and
# $BRANCHKIT_BIN_DIR/branchkit is a symlink to it. That symlink is how a later run
# recognises its own install — anything else named `branchkit` there (such as the
# command-line tool of an early Branchkit desktop app) is never replaced.
#
# Environment: BRANCHKIT_INSTALL_URL (in place of the address below; file:// works),
# BRANCHKIT_BIN_DIR (default ~/.local/bin).
set -eu

# Keep in step with `target` in scripts/bundle.mjs.
MIN_NODE_MAJOR=22
# Keep in step with RELEASES_URL in scripts/bundle.mjs, which checks it.
BASE_URL="${BRANCHKIT_INSTALL_URL:-https://github.com/jvandenaardweg/branchkit/releases}"
BIN_DIR="${BRANCHKIT_BIN_DIR:-$HOME/.local/bin}"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/branchkit"
BIN="$BIN_DIR/branchkit"
TARGET="$DATA_DIR/branchkit.cjs"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'branchkit install: %s\n' "$*" >&2
  exit 1
}

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -q "$1" -O "$2"
  else
    fail "curl or wget is required"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    fail "sha256sum or shasum is required to verify the download"
  fi
}

# A string field of latest.json, which has one field per line.
field() {
  sed -n "s/^  \"$1\": \"\([0-9A-Za-z.-]*\)\",\{0,1\}\$/\1/p" "$2" | head -n 1
}

# The shell startup file a PATH line belongs in, by login shell.
rc_file() {
  case "${SHELL:-}" in
    */zsh) say "${ZDOTDIR:-$HOME}/.zshrc" ;;
    */bash)
      # macOS opens login shells, which read the first of these and never .bashrc.
      if [ "$(uname -s)" = Darwin ]; then
        for rc in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
          if [ -f "$rc" ]; then
            say "$rc"
            return
          fi
        done
        say "$HOME/.bash_profile"
      else
        say "$HOME/.bashrc"
      fi
      ;;
    */fish) say "${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish" ;;
    *) say "$HOME/.profile" ;;
  esac
}

main() {
  cli_only=0
  for arg in "$@"; do
    case "$arg" in
      --cli-only) cli_only=1 ;;
      # What it asked for is the default now.
      -y | --yes) ;;
      *) fail "unknown option: $arg (the only option is --cli-only)" ;;
    esac
  done

  command -v node >/dev/null 2>&1 || fail "Node.js $MIN_NODE_MAJOR or newer is required (https://nodejs.org) — node is not on PATH"
  node_major=$(node -p 'process.versions.node.split(".")[0]')
  [ "$node_major" -ge "$MIN_NODE_MAJOR" ] || fail "Node.js $MIN_NODE_MAJOR or newer is required — found $(node --version)"

  # Never replace a `branchkit` this installer did not put there.
  if [ -e "$BIN" ] || [ -L "$BIN" ]; then
    if [ ! -L "$BIN" ] || [ "$(readlink "$BIN")" != "$TARGET" ]; then
      fail "$BIN already exists and was not installed by this script (an early build of the Branchkit desktop app put its command-line tool there; that one is now called branchkit-desktop). Nothing was changed. To install beside it, choose another directory on your PATH: BRANCHKIT_BIN_DIR=<dir>"
    fi
  fi

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  fetch "$BASE_URL/latest/download/latest.json" "$tmp/latest.json"
  version=$(field version "$tmp/latest.json")
  expected=$(field sha256 "$tmp/latest.json")
  [ -n "$version" ] && [ -n "$expected" ] || fail "$BASE_URL/latest/download/latest.json is not a Branchkit release file. Nothing was installed."
  say "Downloading branchkit $version from $BASE_URL"
  fetch "$BASE_URL/download/v$version/branchkit.cjs" "$tmp/branchkit.cjs"
  actual=$(sha256_of "$tmp/branchkit.cjs")
  [ "$expected" = "$actual" ] || fail "checksum mismatch — expected $expected, got $actual. Nothing was installed."

  mkdir -p "$DATA_DIR" "$BIN_DIR"
  chmod 755 "$tmp/branchkit.cjs"
  mv "$tmp/branchkit.cjs" "$TARGET"
  ln -sf "$TARGET" "$BIN"
  say "Installed branchkit $("$TARGET" --version) at $BIN"

  on_path=0
  case ":$PATH:" in *":$BIN_DIR:"*) on_path=1 ;; esac
  case "${SHELL:-}" in
    */fish) path_line="fish_add_path \"$BIN_DIR\"" ;;
    *) path_line="export PATH=\"$BIN_DIR:\$PATH\"" ;;
  esac

  if [ "$cli_only" -eq 0 ]; then
    # Through the new bundle's own path: `branchkit` on PATH may be another tool, or absent.
    "$TARGET" skill install
    if [ "$on_path" -eq 0 ]; then
      rc=$(rc_file)
      if [ -f "$rc" ] && grep -qF "$path_line" "$rc"; then
        say "$BIN_DIR is already added to PATH in $rc — open a new shell"
      else
        mkdir -p "$(dirname "$rc")"
        printf '\n# branchkit\n%s\n' "$path_line" >>"$rc"
        say "Added $BIN_DIR to PATH in $rc — open a new shell"
      fi
    fi
  else
    say ""
    say "Next steps (or re-run without --cli-only to do them for you):"
    [ "$on_path" -eq 1 ] || say "  $path_line        # add to $(rc_file)"
    say "  branchkit skill install        # teach Claude Code, Codex and OpenCode the CLI"
  fi

  command -v pg_dump >/dev/null 2>&1 || say "Note: pg_dump and pg_restore must be on PATH, in the same major version as your Postgres server."
  say ""
  say "Then, inside a git worktree of your project:  branchkit new"
}

# Everything runs from main, called on the last line: a download cut off mid-file runs nothing.
main "$@"
