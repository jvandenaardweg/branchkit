---
paths:
  - "docs/**"
  - "apps/www/src/docs/**"
---

# Pages in `docs/`

These files are the docs on GitHub and the pages under branchkit.dev/docs. What we call things and how we write is in
[writing.md](writing.md). How a file becomes a page, and how to add one, is in `apps/www/README.md` under "The docs". The
private guide for articles is not about these pages.

Somebody who does the normal thing should be able to read from the top and stop when it works.

## What gets a page, a section or a sentence

- **A page is about one thing that somebody wants to do**, not about one command. When it does more than one job, split it:
  promote and shared ids used to be in "Merge data".
- **A section has to help with what the page is about.** Install had "Read the script first" and "Check where the program came
  from". Nobody needs those to install Branchkit, so they are gone.
- **Leave out what no reader decides on**, and notes about old versions, which the changelog has.
- **The docs say how to do it with Branchkit, an article is about the problem around it.** Let them link to each other.
- **Nothing on the website is newer than the released CLI.** A new command gets its text in the same pull request, so `main` can be
  ahead: deploy the website after the release.

## The order of a page

1. One or two sentences on what you can do here and when you need it.
2. The normal case from start to finish: the command, what it prints and what to do next. Number the steps when there are several.
3. The common variations, each under a heading that starts with its key words. What most people need comes first, such as the
   settings for yourself before those for your team.
4. `## Details` last, with the exceptions, limits and special setups. Link to a part of it where a reader may need it.

- **What can go wrong in the normal case stays beside the command**, or has a link there. That a Prisma config has to read the
  connection from the environment is an exception, but without it your migrations can run on your dev database.
- **A page about a task says what your coding agent does there by itself, what it asks you and what you can ask it**, because most
  people let an agent do the work. Say only what the skill, `apps/cli/skills/branchkit/SKILL.md`, really tells it.
- **Every step says where you are**, in which folder and on which branch.
- **Say what can't be undone before the step that makes it so.** After `rm`, a merge can't be taken back.
- **Say when a command disconnects a running app**, and add it to the table in `docs/how-it-works.md`.
- **Give the likeliest problem a heading in the words of the reader**, such as "Your app still shows the data of the other
  branch".

## The text

- **A paragraph makes one point, and each sentence picks up something from the one before.** Facts that stand next to each other
  without a link are harder to follow than a longer sentence.
- **Lists are for short items of the same kind.** An explanation, or an item of more than about 25 words, is a paragraph.
- **The question or condition comes before its result.** Not "It asks first, because it replaces the data:" above output that
  starts after the yes, but "This replaces what is in the database now, so it asks first. After your yes it says:".
- **Name the thing instead of pointing at it** with "that one", "those" or "the third one". Not "when it names another one", but
  "when `.env.test` names another database".
- **One name for one thing on every page, and one meaning for one word.** It is "the folder you cloned" everywhere, not also the
  "main checkout". And `left over` is what `branchkit ls` calls something that `prune` leaves alone, so don't use it for what
  `prune` drops.
- **Explain a term on every page that uses it**, such as `base` before the first output with it. People land there from a search.
- **One warning in bold per page at most**, for losing data or for something experimental. Only the list in `docs/commands.md`
  marks every command that can lose data.
- **Don't fold text closed**, so that somebody who searches in the page finds it.
- **A `json` block has one field per line.** A command whose output is shown that way ends with `| jq`.
- **In `docs/json-output.md`, every command is a `####` heading with a block for its keys**, and has a link in the list above them. The tests read those.

## Facts

- **Run what you say, not only the commands you show.** "After `branchkit rm` it asks again" sounded right and was wrong. Be
  careful with always, only, never and nothing.
- **An example shows what the text above it is about.** Output with "branch new-cart still exists" doesn't belong under "deleted
  branches".
- **A fact is on one page in full, and the others link to it.** The link says what you find there, and opens the part that has it.
- **After a rewrite, compare the old page with the new one**, and account for every limit, warning, option and error code that is
  gone. One rewrite lost or weakened more than ten.

## Titles and headings

- **The title in search results names Branchkit or the command**, in at most 60 characters: "branchkit merge: bring a branch's
  rows to your dev database". It is in `apps/www/src/docs/pages.ts`. Somebody who searches for Branchkit or a command should land
  on that page. A search for the problem itself, such as "compare two Postgres databases", belongs to an article: with the same
  title, the two would compete.
- **The heading on the page may differ.** It is for somebody who is already here: "Switch databases when you switch branches".
- **Keep a heading that others link to.** The tests know the links between the docs, and not those in an article or an issue.

## Pictures

- **Only where words are easy to mix up**, such as data that goes from one database to another.
- **The page also works without it.** The caption says what to see, and the alt text tells the whole picture in words.
- **Use the style of the ones in `docs/images/`**: the homepage's tiles and tables, standing still, on a dark background of their
  own. `main` is white, a branch is green, and what is not in use is gray. The names are in `apps/www/CLAUDE.md`.
- **An arrow starts at what it is about**, and a backup shows the old rows.
- **Make one for desktop and one for phones**, with letters of 12 pixels or more on a screen of 360 pixels wide.

## Before you call it done

1. Give the page to somebody who doesn't know Branchkit, or to an agent that gets only `docs/`, and let them do the task or answer
   what a user would ask. Change the page where they get stuck or guess. The first time, this found more than 30 problems that
   four rounds of reading it ourselves had not.
2. Read it aloud from top to bottom, and look at it on a desktop and at 390 pixels.
