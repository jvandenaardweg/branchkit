#!/bin/sh
# Installs Branchkit in your home folder. No sudo.
#
#   1. Downloads Branchkit for your system from GitHub and verifies its checksum
#   2. Links it as ~/.local/bin/branchkit
#   3. Adds a skill for your AI agents
#   4. Adds ~/.local/bin to your PATH
#
# Uninstall: https://github.com/jvandenaardweg/branchkit/blob/main/apps/cli/README.md#uninstall
set -eu

# The one version this copy installs, and the checksums of its files. In the repository these
# two are blanks, which scripts/bundle.mjs fills in for each release.
VERSION="__VERSION__"
CHECKSUMS="__CHECKSUMS__"

# You can set BRANCHKIT_BIN_DIR to put the command in another folder. BRANCHKIT_INSTALL_URL is for testing.
RELEASES="${BRANCHKIT_INSTALL_URL:-https://github.com/jvandenaardweg/branchkit/releases}"
DIR="${XDG_DATA_HOME:-$HOME/.local/share}/branchkit"
BIN_DIR="${BRANCHKIT_BIN_DIR:-$HOME/.local/bin}"
COMMAND="$BIN_DIR/branchkit"

fail() {
  echo "branchkit install: $*" >&2
  exit 1
}

# Never replace a `branchkit` that this script did not put there.
check_command() {
  if [ -e "$COMMAND" ] || [ -L "$COMMAND" ]; then
    case "$(readlink "$COMMAND")" in
      "$DIR/branchkit" | "$DIR/branchkit.cjs") ;;
      *) fail "$COMMAND already exists and is not from this script, so nothing was changed. To use another folder, set BRANCHKIT_BIN_DIR." ;;
    esac
  fi
}

# Nothing for a system that has no program.
find_system() {
  case "$(uname -s) $(uname -m)" in
    "Darwin arm64") echo darwin-arm64 ;;
    "Darwin x86_64")
      # What an ARM Mac says too, in a terminal that runs in Rosetta.
      if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then echo darwin-arm64; else echo darwin-x64; fi
      ;;
    # The programs for Linux need glibc, which Alpine Linux does not have. This is where they look for it.
    "Linux x86_64") [ ! -e /lib64/ld-linux-x86-64.so.2 ] || echo linux-x64 ;;
    "Linux aarch64" | "Linux arm64") [ ! -e /lib/ld-linux-aarch64.so.1 ] || echo linux-arm64 ;;
  esac
}

expected_checksum() {
  echo "$CHECKSUMS" | sed -n "s/^\([0-9a-f]*\)  $1\$/\1/p"
}

checksum() {
  if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

download() {
  url="$RELEASES/download/v$VERSION/$1"
  echo "Downloading $url"
  curl -fsSL "$url" -o "$tmp/$1" || fail "the download failed, so nothing was changed."
  [ "$(checksum "$tmp/$1")" = "$(expected_checksum "$1")" ] || fail "the download does not match its checksum, so nothing was changed."
}

# What an install or update left here that was killed. Only when it is over a day old, as another one can be busy, and has
# nothing in it but what those put there.
remove_leftovers() {
  # shellcheck disable=SC2010 # only looks for names that are not ours, and those can have anything in them
  for left in "$DIR"/new[.-]??????; do
    if [ -n "$(find "$left" -prune -type d -mtime +1 2>/dev/null)" ] &&
      ! ls -A "$left" 2>/dev/null | grep -qvx -e 'branchkit.*' -e 'LICENSES\.txt'; then
      rm -rf "$left" 2>/dev/null || :
    fi
  done
}

install_command() {
  mkdir -p "$DIR" "$BIN_DIR"
  [ -w "$BIN_DIR" ] || fail "$BIN_DIR can't be written, so nothing was changed. To use another folder, set BRANCHKIT_BIN_DIR."
  remove_leftovers
  # In the same folder, so that the last step is a rename: a Branchkit that runs now is not disturbed.
  tmp=$(mktemp -d "$DIR/new.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  # Not every shell does that by itself when you stop it.
  trap 'exit 130' INT TERM HUP

  FILE=
  why="there is no ready-made Branchkit for this system"
  archive="branchkit-$(find_system).tar.gz"
  if [ -n "$(expected_checksum "$archive")" ]; then
    download "$archive"
    # -o: for root, tar would keep the owner that the files had where they were made.
    if tar -xzof "$tmp/$archive" -C "$tmp" && "$tmp/branchkit" --version >/dev/null 2>&1; then
      FILE="$DIR/branchkit"
      mv -f "$tmp/LICENSES.txt" "$DIR/LICENSES.txt"
      mv -f "$tmp/branchkit" "$FILE"
      # What an older version of this script put here. Something can still lead to it.
      [ ! -e "$DIR/branchkit.cjs" ] || ln -sf branchkit "$DIR/branchkit.cjs"
    else
      why="the ready-made Branchkit does not start on this system"
    fi
  fi
  [ -n "$FILE" ] || install_for_node

  ln -sf "$FILE" "$COMMAND"
  echo "Installed branchkit $VERSION at $COMMAND"
}

# The same Branchkit without a program around it, for the systems that have none.
install_for_node() {
  # A string and not a number: Node can print a number in color.
  node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null) || node_major=0
  [ "$node_major" -ge 22 ] ||
    fail "$why. Branchkit can run on Node.js 22 or newer here (https://nodejs.org), found: $(node --version 2>/dev/null || echo none)"
  download branchkit.cjs
  chmod 755 "$tmp/branchkit.cjs"
  FILE="$DIR/branchkit.cjs"
  mv -f "$tmp/branchkit.cjs" "$FILE"
  command -v pg_dump >/dev/null || echo "On this system Branchkit also needs pg_dump and pg_restore, of the version of your Postgres server or a newer one."
}

# Adds one line to your shell's startup file, unless the folder is on PATH already.
add_to_path() {
  case ":$PATH:" in *":$BIN_DIR:"*) return ;; esac

  line="export PATH=\"$BIN_DIR:\$PATH\""
  case "${SHELL:-}" in
    */zsh) startup_file="${ZDOTDIR:-$HOME}/.zshrc" ;;
    */bash)
      startup_file="$HOME/.bashrc"
      # On macOS, bash reads the first one of these that there is instead.
      if [ "$(uname -s)" = Darwin ]; then
        startup_file="$HOME/.bash_profile"
        [ -f "$startup_file" ] || startup_file="$HOME/.bash_login"
        [ -f "$startup_file" ] || startup_file="$HOME/.profile"
      fi
      ;;
    */fish)
      startup_file="${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish"
      line="fish_add_path \"$BIN_DIR\""
      ;;
    *) startup_file="$HOME/.profile" ;;
  esac

  if ! grep -qsxF "$line" "$startup_file"; then
    if ! { mkdir -p "$(dirname "$startup_file")" && printf '\n# branchkit\n%s\n' "$line" >>"$startup_file"; } 2>/dev/null; then
      printf '%s\n  %s\n' "$startup_file can't be changed, so $BIN_DIR is not on your PATH yet. Add this line to your shell's startup file:" "$line" >&2
      return
    fi
  fi
  echo "$BIN_DIR is added to PATH in $startup_file. Open a new terminal to use it."
}

main() {
  case "${1:-}" in
    "" | --cli-only) ;;
    *) fail "unknown option: $1 (the only option is --cli-only)" ;;
  esac

  check_command
  install_command
  if [ "${1:-}" = --cli-only ]; then
    echo "Left for you: add $BIN_DIR to your PATH, and run \`branchkit skill install\` for your AI agents."
  else
    # A text file in ~/.claude/skills, linked from ~/.agents/skills, and from Codex and OpenCode if you have them.
    "$FILE" skill install || echo "Adding the skill for your AI agents failed. To try again, run \`branchkit skill install\`." >&2
    add_to_path
  fi
  cat <<'EOT'

Get started, in your project:
  branchkit init                set it up, once per project
  git checkout -b add-sale      start a branch, or a worktree
  branchkit new                 give it its own database
EOT
}

# On the last line, so a download that stops halfway runs nothing.
main "$@"
