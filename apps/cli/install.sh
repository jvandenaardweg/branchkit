#!/bin/sh
# Installs the Branchkit command line tool in your home folder. It never uses sudo.
#
#   curl -fsSL https://branchkit.dev/install.sh | sh
#
# What it does, in this order:
#   1. Downloads one file, branchkit.cjs, from Branchkit's releases on GitHub, and
#      stops if its checksum is not the one below.
#   2. Saves it in ~/.local/share/branchkit and links ~/.local/bin/branchkit to it.
#   3. Adds a skill for AI coding agents: a text file in ~/.claude/skills/branchkit,
#      linked from ~/.agents/skills, and from Codex and OpenCode if you have them.
#   4. Adds ~/.local/bin to PATH in your shell's startup file, if it isn't on PATH yet.
#
# Steps 1 and 2 only:  curl -fsSL https://branchkit.dev/install.sh | sh -s -- --cli-only
# How to undo it all:  https://github.com/jvandenaardweg/branchkit/tree/main/apps/cli#uninstall
set -eu

# The one version this copy installs. In the repository these two are blanks, which
# scripts/bundle.mjs fills in for each release.
VERSION="__VERSION__"
SHA256="__SHA256__"

# You can set BRANCHKIT_BIN_DIR to put the command in another folder. BRANCHKIT_INSTALL_URL is for testing.
RELEASES="${BRANCHKIT_INSTALL_URL:-https://github.com/jvandenaardweg/branchkit/releases}"
FILE="${XDG_DATA_HOME:-$HOME/.local/share}/branchkit/branchkit.cjs"
BIN_DIR="${BRANCHKIT_BIN_DIR:-$HOME/.local/bin}"
COMMAND="$BIN_DIR/branchkit"

fail() {
  echo "branchkit install: $*" >&2
  exit 1
}

check_computer() {
  node_major=$(node -p 'parseInt(process.versions.node)' 2>/dev/null) || node_major=0
  [ "$node_major" -ge 22 ] || fail "Node.js 22 or newer is required (https://nodejs.org), found: $(node --version 2>/dev/null || echo none)"

  # Never replace a `branchkit` that this script did not put there.
  if [ -e "$COMMAND" ] || [ -L "$COMMAND" ]; then
    [ "$(readlink "$COMMAND")" = "$FILE" ] ||
      fail "$COMMAND already exists and is not from this script, so nothing was changed. To use another folder, set BRANCHKIT_BIN_DIR."
  fi
}

install_command() {
  url="$RELEASES/download/v$VERSION/branchkit.cjs"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT

  echo "Downloading $url"
  curl -fsSL "$url" -o "$tmp/branchkit.cjs" || fail "the download failed, so nothing was changed."
  [ "$(checksum "$tmp/branchkit.cjs")" = "$SHA256" ] || fail "the download does not match its checksum, so nothing was changed."

  mkdir -p "$(dirname "$FILE")" "$BIN_DIR"
  chmod 755 "$tmp/branchkit.cjs"
  mv "$tmp/branchkit.cjs" "$FILE"
  ln -sf "$FILE" "$COMMAND"
  echo "Installed branchkit $VERSION at $COMMAND"
}

checksum() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

add_to_path() {
  case ":$PATH:" in *":$BIN_DIR:"*) return ;; esac

  line="export PATH=\"$BIN_DIR:\$PATH\""
  case "${SHELL:-}" in
    */zsh) startup_file="${ZDOTDIR:-$HOME}/.zshrc" ;;
    */bash)
      startup_file="$HOME/.bashrc"
      # On macOS, bash reads .bash_profile instead, or .profile when there is none.
      if [ "$(uname -s)" = Darwin ]; then
        startup_file="$HOME/.bash_profile"
        [ -f "$startup_file" ] || startup_file="$HOME/.profile"
      fi
      ;;
    */fish)
      startup_file="${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish"
      line="fish_add_path \"$BIN_DIR\""
      ;;
    *) startup_file="$HOME/.profile" ;;
  esac

  if ! grep -qsF "$line" "$startup_file"; then
    mkdir -p "$(dirname "$startup_file")"
    printf '\n# branchkit\n%s\n' "$line" >>"$startup_file"
  fi
  echo "$BIN_DIR is added to PATH in $startup_file. Open a new terminal to use it."
}

main() {
  case "${1:-}" in
    "" | --cli-only) ;;
    *) fail "unknown option: $1 (the only option is --cli-only)" ;;
  esac

  check_computer
  install_command
  if [ "${1:-}" = --cli-only ]; then
    echo "Left for you: add $BIN_DIR to your PATH, and run \`branchkit skill install\` for your AI agents."
  else
    "$FILE" skill install
    add_to_path
  fi

  command -v pg_dump >/dev/null || echo "Branchkit also needs pg_dump and pg_restore, in the same version as your Postgres server."
  echo "Next, in your project: branchkit init"
}

# On the last line, so a download that stops halfway runs nothing.
main "$@"
