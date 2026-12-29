---
paths:
  - "README.md"
  - "docs/**"
  - "apps/cli/README.md"
  - "apps/cli/skills/**"
  - "apps/www/**"
---

# Text that users read

## What we call the databases

The database that every copy starts from has one name per place. Don't mix them:

- **"your dev database"** in sentences, on the website, in the root README and in `docs/`. Say once that it is the
  one the main branch uses.
- **`main`** as its label in a picture, because the other databases there have the name of their branch.
- **"the base"** in what the CLI prints and in its skill, which say once what that is. The docs do too, where they explain that output.
- **"the shared one"** only in the question an agent asks: "a branched database, or the shared one?"

Never just "dev", which looks like a branch, or "main database", which sounds like production. The
example database is `shop_dev`, and a branch's copy `shop_dev_add_sale`. The branches and the table
of the example are in `apps/www/CLAUDE.md`: use the same ones in docs.

Our tool is **"Branchkit"**, never "the program", except in the heading "Build the program", which others link to. Say "the CLI" only to tell it apart from the desktop app, the website or the version for Node.

## Where each thing goes

The root README is for someone who hears about Branchkit for the first time. In this order, it says what
problem it solves, why it's a CLI, how to install it, the first commands, how AI agents use it and where to read on.
Everything else has one home, and the other places link to it:

| What | Its home |
|---|---|
| What Branchkit is, installing it, the first commands | `README.md` |
| The first commands with what they print, and where to read on | `docs/README.md`, with the same steps as `README.md` |
| How to do one thing, with an example | a page in `docs/`, which is also a page under branchkit.dev/docs |
| Every command and option in one list | `docs/commands.md` |
| The limits, and how it works inside | `docs/how-it-works.md` |
| What `--json` prints, and the error codes | `docs/json-output.md` |
| Working on the code, the commit format and releasing | `CONTRIBUTING.md` |
| Building the CLI or the desktop app | `apps/cli/README.md` or `apps/desktop/README.md` |

- **Keep the README at 500 words or less** (`wc -w README.md`), without tables, flags or terminal output:
  those are hard to read on a phone. To add something, move something else to `docs/`. It changes only when the
  install, the first commands or what Branchkit is changes.
- **Keep the headings of `apps/cli/README.md`.** Released versions link to them, such as every `install.sh` to `#uninstall`.
  The text for users is in `docs/`, so add only what contributors need there.

## A page in `docs/`

Somebody who does the normal thing should be able to read from the top and stop when it works.

1. One or two sentences on what you can do here and when you need it.
2. The normal case from start to finish: the command, what it prints and what to do next. Number the steps when there are several.
3. The common variations, each under a heading that starts with its key words.
4. `## Details` last, with the exceptions, limits and special setups. Link to a part of it where a reader may need it.

- **Lists are for short items of the same kind.** An explanation, or an item of more than about 25 words, is a paragraph.
- **Explain a term on every page that uses it**, such as `base` before the first output with it. People land there from a search.
- **One warning in bold per page at most**, for losing data or for something experimental. Only the list in
  `docs/commands.md` marks every command that can lose data.
- **In `docs/json-output.md`, every command is a `####` heading with a block for its keys.** The CLI tests read those.

## How we write

- **Write as you would explain it to a colleague.** Start with what the reader wants to do, then give the
  command, then say what happens. Use "you", short sentences and everyday words, and leave out how it
  works inside. Join sentences with a full stop or a comma where you would put a dash. Read it aloud: when
  it sounds like an advertisement or a manual, rewrite it.
- **Run every command you show**, in a throwaway repo and Postgres. Paste its real output, and leave out
  lines that don't help the reader.
