# apps/www

The website. How it is built and deployed is in [README.md](README.md). The words for the databases, and
how we write, are in `.claude/rules/writing.md`.

## Every page is also there in Markdown

An agent that asks for `text/markdown` gets the Markdown version of a page at the page's own address. The same text is at
that address with `.md` behind it. This goes for every page, so a new page isn't done without it. What it needs is in
[README.md](README.md#the-markdown-version-for-agents).

Make both versions from the same source, so that they always say the same. Only the homepage's, `public/index.md`, is
written by hand: change it along with the page.

## The example: a shop

Every section, picture and guide tells the same story. Use it for anything new, and don't make up
other branches or tables. `src/home/pictures.tsx` and `src/home/demo.tsx` have it in full.

The project is a shop in `~/code/shop`, with the database `shop_dev` and the table `products`
(Pencil, Notebook, Stapler, Tape). A branch is work that someone is doing, a table is something the
shop stores. In pictures, a database has only the name of its branch ("add-sale", "main"), and a
table says that it is one ("products table").

| Branch | What it does |
|---|---|
| `add-sale` | The main example, for a section that needs one branch. Lowers two prices: Notebook 15.00 to 12.00, Stapler 8.00 to 6.00. Its database is `shop_dev_add_sale`. |
| `fix-tax` | Renames the column `price` to `net_price` (migration `0005_rename_price`). |
| `new-cart` | Adds up prices, so it reads `price`. In the migrations section it is the one that misses a migration, `0004_add_stock`. |
| `add-login` | The fourth, where a picture has room for it. |

- **The clash is why Branchkit exists.** On one shared database, the rename by `fix-tax` breaks
  `add-sale` and `new-cart`, which still ask for `price`. With Branchkit only the database of
  `fix-tax` has `net_price`.
- In the agents section, `fix-tax` is the one that fails and goes back to its checkpoint. The others
  don't notice.
- A new price is on the same row as the old one, which is crossed out in red.
- Never name a branch after a git command (`checkout`) or after something that sounds like a table
  (`payments`, `pricing`). Write `git checkout -b`, not `git switch`.
- In the picture at the top, a branch name has room for 8 characters on phones.

JSON in an article always has one field per line. For output, end the command with `| jq`, so that the
reader sees the same. A test fails on JSON that is written in another way.

The pictures on `/library` (`src/home/blocks.tsx`) are older and use other names. Change those to
the shop when you put one on the page.
