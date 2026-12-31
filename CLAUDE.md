# Branchkit

Branchkit gives every git branch or worktree its own copy of a local Postgres database. It exists so that several AI agents,
and people, can work at the same time without sharing one dev database.

**It's a CLI because that is the easiest interface for an agent and a person alike.** So every feature of the CLI has to work for
an agent on its own: clear output, `--json`, useful errors, and no step that only works with a person at the keyboard. Before
data is dropped or replaced, the agent still asks its user, and passes `--yes` after a yes.

**The agent skill stays as short as possible**, and so plain that anyone who reads `apps/cli/skills/branchkit/SKILL.md`
understands what an agent does with Branchkit. When an agent gets something wrong, first make the command, its output or its
error clearer. Those stay short and are written for people too. The skill only has what no command can say at the right
moment, such as when to ask the user. Before you add a line, look for one that can go. Never cut a rule that protects data
without a test: try each change with real agents, also on a small model, as large ones get by with almost any text.

It is a database tool, not a worktree manager: git only tells it which database belongs where. Worktrees are the user's to
create and remove, and can be outside the repo's folder. The two places where the desktop app does touch them, its
`claude-create` hook and its prune action, are deliberate.

Two products share `packages/core` and `packages/node`:

- **The CLI**, `branchkit` in `apps/cli`, is the main product. The root README and the `vX.Y.Z` releases are about it.
- **The desktop app** in `apps/desktop` is a beta. Its own CLI, `branchkit-desktop`, is there for the app's hooks: new CLI
  features go into `apps/cli`.

They never import each other, the CLI doesn't use `packages/ui`, and their commands, docs and releases stay apart.

The apps and packages have a `CLAUDE.md` with their own rules, and `packages/ui` has `.claude/rules/ui-conventions.md`. Those hold
what the code doesn't show, such as a trap or the reason for a choice. Where one of these files describes the code and the
code says otherwise, go by the code and correct the file in the same change.

## Check your work

```bash
pnpm type-check
pnpm lint                  # also fixes what it can
pnpm format
pnpm exec fallow audit --base origin/main   # new functions that are hard to follow, new exports that nothing uses
pnpm test:coverage         # with the coverage limits of CI
pnpm turbo run test:e2e    # when the CLI is affected
pnpm screenshot            # pictures for the pull request, when users can see the change: scripts/screenshots/README.md
```

While you work, one test file and the CLI from source:

```bash
pnpm --filter=@branchkit/core exec vitest run src/worktree-naming.test.ts
pnpm --filter=@branchkit/cli exec tsx src/index.ts <command> --worktree <path>
```

- Run the first block before you call a change done. Turborepo tests only the packages that the change can affect and
  replays the last passing result of the others, also from another worktree. For one package, add `--filter=@branchkit/cli`. Don't
  start `vitest` in one package after another: that runs everything each time.
- Docker has to be running. Without it the tests on a real Postgres are skipped, and that pass is replayed later too.
  `--force` runs everything again, for after a run without Docker or when a test only passes sometimes.
- Start what takes longer than about 30 seconds in the background and go on with work that doesn't need it. You are told when
  it ends, so don't look at its log in a loop. The same goes for the checks of a pull request: when nothing else reports
  them to you, start one `gh pr checks <number> --watch --fail-fast` in the background.

## Rules that protect people's databases

- **Database names, migration checks and provisioning come from `packages/core`.** This is the most important rule. A name
  or a verdict that an app works out by itself can differ from what the operations in core do, and then the wrong database
  is dropped or replaced.
- **Both CLIs and the app share one guard for a promote**, `assertPromoteSafe` in core with the input of `promoteRequest` in
  node. Change it there, so that they judge the migrations the same way. The one extra check, for a repo with several
  migration folders, is only in `apps/cli`.
- **Database names go into SQL as plain text.** So every name comes from `slugifyBranch` or passes `assertSafeIdentifier`.
- **What drops or replaces a database refuses the names of the base and the snapshot**, unless those are what it is for.
- **What Branchkit knows about a database is stored in that database**, as JSON in its comment (`db-meta.ts` in core). There is
  no datastore and no migration for it, so code that reads a new field has to work without it on databases from before.
- **Nothing fetches from origin unless the user asked for it**, with a button or a setting in the app or with
  `branchkit-desktop … --fetch`. All of them go through `fetchOrigin` in node.

What the base, the snapshot, a backup and a checkpoint are for is in `docs/how-it-works.md`.

## Commits and pull requests

release-please makes the CLI's next version and its changelog from the commits on `main`. A pull request is normally
squashed into one, with its title as the subject. The commit hook doesn't check that title, so check it yourself:

- **Conventional Commits**: `type(scope): description`, lowercase, imperative, no period at the end, about 72 characters at
  most. The scope is the app or package, `release` or `deps`, and only groups the changelog. The body says why.
- **The type says what users of the CLI notice, not which files changed.** `feat`, `fix`, `perf` and `revert` make a release and are in
  the changelog. All other types do neither, so a change that users notice would go out without a word as a `chore` or
  `refactor`. For an update of dependencies that users need, use `fix(deps)`.
- **What only touches `apps/desktop`, `apps/www` or `packages/ui` releases nothing.** One other file in the same pull request, such as
  `pnpm-lock.yaml`, changes that: then a `feat` or `fix` for the website releases the CLI, so call it `chore(www)`.
- **One logical change per commit on `main`**, so normally one per pull request: its subject is one line in the changelog.
- **Ask the user before you make a breaking change.** It gets a `!` after the type, and a `BREAKING CHANGE:` footer in the commit
  message that says what broke and what to do about it.

**A change that users can see has a screenshot in its pull request**, so that it can be reviewed by looking at it. That goes for what
the CLI prints or asks, the website and the desktop app. Show how it looks now, and also how it looked before when it changes
something that was there. Take the picture of the real thing, such as the CLI in a real terminal, and never redraw or edit it. The
repo is public, so use the shop of `apps/www/CLAUDE.md` as the example, and look at each picture for private data before you add it:
names, home folders, connection strings and other projects.

Claude reviews each new pull request once, in GitHub Actions. Answer each of its comments with a short reply, and then resolve
the conversation. The reply says what the fix is, or why you don't make the change. Never resolve one without a reply.

How a release works, also of `1.0.0`, is in `CONTRIBUTING.md`.

## Docs, website and research

- **Read `MARKETING.md` before you promote Branchkit somewhere else**, such as in a news post, a mail or an entry in a list. It
  has descriptions in every length, a full post, pictures, answers to the first questions, and the facts we can use.
- **Read `.claude/rules/writing.md` before you write text that users read**: the README, `docs/`,
  the website or what the CLI prints. It has what we call the databases, where each thing goes and how we write. For a page in
  `docs/`, read `.claude/rules/docs-pages.md` too.
- **Follow the writing guide for every guide, blog post and comparison on the website.** Before you write
  or change one, read the Google Doc "How we write articles for Branchkit" in the maintainer's `Branchkit` folder in Google
  Drive, and score the draft with the checks in it. The guide is private: don't copy or summarize it in the repo,
  an issue or a pull request, and give the score only in your reply. If you can't open it, say so and stop.
  Don't guess the rules.
- **Keep research out of the repo.** Research notes, reports and their results go in that same `Branchkit` folder, one
  Google Doc per topic. Don't commit them, even if a skill says to save a Markdown file here, and don't paste them into
  issues or pull requests. If you can't reach that folder, give the result in your reply.
- **Tests on the live website say who they are.** Anything you run against branchkit.dev, such as a page check, a speed test or
  an install test, has `branchkit-test` in its user agent (`curl -A branchkit-test …`), so that it can be left out of the
  visitor numbers. A browser that can't change its user agent is for a quick look only. How to set it: `apps/www/README.md`.
