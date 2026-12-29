#!/bin/bash
# Records the session that terminal.png shows, in session.ansi, with the `branchkit` on your PATH (or the one in $BRANCHKIT).
# Everything happens in a temporary folder and a Postgres in Docker, which are gone afterwards. Needs Docker and tmux.
# Then draw the picture: node marketing/draw-terminal.mjs
#
#   marketing/record-session.sh [port]    # the port is in the picture. 5432, unless you give another.
set -euo pipefail

OUT="$(cd "$(dirname "$0")" && pwd)/session.ansi"
BRANCHKIT="$(command -v "${BRANCHKIT:-branchkit}")"
PORT="${1:-5432}"
NAME="branchkit-picture-$$"
TEMP="$(cd "$(mktemp -d)" && pwd -P)"

term() { tmux -L "$NAME" -f /dev/null "$@"; }
sql() { docker exec -i "$NAME" psql -U postgres -v ON_ERROR_STOP=1 -qc "$2" "$1"; }

clean_up() {
  term kill-server 2>/dev/null || true
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$TEMP"
}
trap clean_up EXIT

docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=postgres -p "127.0.0.1:$PORT:5432" postgres:18 >/dev/null
# Over TCP, because the server that only sets up the database listens on the socket alone.
for _ in $(seq 60); do
  docker exec "$NAME" pg_isready -q -h 127.0.0.1 && break
  sleep 0.5
done

# Your own settings stay out of it, and the folder is ~/code/shop in the picture.
mkdir -p "$TEMP/bin" "$TEMP/home/code/shop"
ln -s "$BRANCHKIT" "$TEMP/bin/branchkit"
export HOME="$TEMP/home" PATH="$TEMP/bin:$PATH" BRANCHKIT_NO_UPDATE_CHECK=1
unset DATABASE_URL
git config --global user.name "Shop"
git config --global user.email "shop@example.com"

sql postgres "create database shop_dev"
sql shop_dev "create table products (id int primary key, name text not null, price numeric(10,2) not null, stock int not null);
  insert into products values (1, 'Pencil', 1.50, 120), (2, 'Notebook', 15.00, 40), (3, 'Stapler', 8.00, 25), (4, 'Tape', 2.00, 80)"

cd "$HOME/code/shop"
git init -q -b main
echo "DATABASE_URL=postgresql://postgres:postgres@localhost:$PORT/shop_dev" >.env
echo .env >.gitignore
git add .
git commit -qm "start the shop"
branchkit init --yes >/dev/null 2>&1
branchkit hook install >/dev/null 2>&1

other_branch() {
  git worktree add -q -b "$1" "../shop-$1" main
  cp .env "../shop-$1/.env"
  (cd "../shop-$1" && branchkit new >/dev/null 2>&1 && branchkit describe "$2" >/dev/null)
}
other_branch fix-tax "prices without tax"
other_branch new-cart "adds up the cart"

term new-session -d -x 100 -y 50 -s picture "env COLORTERM=truecolor PS1='\$ ' bash --norc --noprofile"
run() {
  term send-keys -t picture "$1" Enter
  sleep "$2"
}
sleep 1
run "clear" 0.5
run "git checkout -b add-sale" 1
run "branchkit new        # its own copy of your database" 6
sql shop_dev_add_sale "update products set price = 12 where id = 2; update products set price = 6 where id = 3;
  insert into products values (5, 'Marker', 2.50, 60)"
branchkit describe "a spring sale" >/dev/null
run "branchkit diff       # what did this branch change?" 4
run "branchkit ls         # every branch and its database" 4

term capture-pane -e -p -t picture >"$TEMP/session.ansi"
# The last command has to be done, or the picture would miss its output.
grep -q "← here" "$TEMP/session.ansi" || { echo "The session was not finished, so $OUT stays as it was." >&2; exit 1; }
mv "$TEMP/session.ansi" "$OUT"
echo "Recorded $OUT with branchkit $(branchkit --version)"
