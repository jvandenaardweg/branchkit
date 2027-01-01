# Contributing to Branchkit

Thanks for helping improve Branchkit. This guide covers reporting a problem, working on the code and what a pull request
needs. What Branchkit does and how to use it is in the [README](README.md).

## Report a bug or suggest a feature

- **A bug or an idea:** [open an issue](https://github.com/jvandenaardweg/branchkit/issues/new/choose), or run `branchkit feedback`.
- **A bug or small fix you can make yourself:** open a pull request right away.
- **A new feature or a larger change:** open an issue first, so you don't build something that doesn't fit.
- **A security problem:** report it [in private](SECURITY.md).

## Set up

You need:

- Node 24 or newer (`nvm use` reads `.nvmrc`) and pnpm
- A local Postgres server, to run Branchkit against
- Docker, for the tests that start a real Postgres. Without it they are skipped.
- Python 3, for the tests that use Branchkit in a terminal
- Chrome, for the tests of the website and the desktop app

```bash
nvm use
pnpm install
```

Then run the CLI from source, in any repo you want to try it on:

```bash
pnpm --filter=@branchkit/cli exec tsx src/index.ts ls --worktree <path>
```

Or start the desktop app, which is in beta:

```bash
cp .env.example .env      # point DATABASE_URL at your local Postgres
pnpm desktop
```

The app has a CLI of its own for its agent hooks, `branchkit-desktop`:

```bash
pnpm --filter=@branchkit/desktop exec tsx src/cli/index.ts <command>
```

To build the programs that people install, see the README of [the CLI](apps/cli/README.md#build-the-program) or
[the desktop app](apps/desktop/README.md#build--distribute).

## Find your way in the code

| Folder | What it is |
|---|---|
| `apps/cli` | The `branchkit` CLI, the main product |
| `apps/desktop` | The desktop app (beta) and its own CLI, `branchkit-desktop` |
| `apps/www` | The website |
| `packages/core` | Database names, migration checks and everything that changes a database |
| `packages/node` | Git, the Postgres connection, `pg_dump` and the agent hooks, shared by the CLI and the app |
| `packages/ui` | The design system of the app and the website |

The most important rule: **database names, migration checks and provisioning come from `packages/core`**. The CLI and the app never
work them out themselves, because a different answer could drop or replace the wrong database. The CLI and the app also
never import each other.

The other rules are in [CLAUDE.md](CLAUDE.md#rules-that-protect-peoples-databases). They are for people too, and most apps and
packages have their own, such as [core](packages/core/CLAUDE.md).

## Check your change

Add a test that fails without your change. Then run what CI runs:

```bash
pnpm type-check
pnpm lint                  # also fixes what it can
pnpm format
pnpm exec fallow audit --base origin/main   # new functions that are hard to follow, new exports that nothing uses
pnpm test:coverage         # fails when coverage drops below the limit
pnpm turbo run test:e2e    # when the CLI is affected
```

To run one test file while you work:

```bash
pnpm --filter=@branchkit/core exec vitest run src/worktree-naming.test.ts
```

## Write commit messages

Every commit message and pull request title follows [Conventional Commits](https://www.conventionalcommits.org/):

```text
type(scope): description

Why you made the change, when the description doesn't say it.
```

For example:

```text
fix(cli): keep the port of the base in the env file
feat(cli): search branches by name in ls
docs: explain how to undo a merge
```

- **Type:** one from the table below. It decides the next version, so pick it by what users of the CLI notice, not by which files you
  changed.
- **Scope:** the app or package you changed, such as `cli`, `core`, `node`, `desktop`, `www` or `ui`. Leave it out when the change is about
  the whole repo.
- **Description:** what the commit does, as an instruction ("add", not "added"). Use lowercase, no period at the end and about 72
  characters at most for the whole line.

| Type | Use for | In the changelog |
|---|---|---|
| `feat` | Something new for users | Yes |
| `fix` | A bug that users could run into | Yes |
| `perf` | Something that got faster | Yes |
| `revert` | Undoing an earlier change | Yes |
| `docs`, `style`, `refactor`, `test`, `build`, `ci`, `deps`, `chore` | Changes that users don't notice | No |

A breaking change gets a `!` after the type, as in `feat(cli)!: …`, and a `BREAKING CHANGE:` footer that says what broke and what to do
about it. Discuss it in an issue first.

A git hook, which `pnpm install` sets up, refuses a commit message in another format. It doesn't see the title of your pull request, so
check that one yourself.

## Open a pull request

- Keep it to one change, and say what it changes and how you checked it.
- Give it a title in the [format of a commit message](#write-commit-messages). It is squashed into one commit with that title, and
  the changelog is made from those titles.
- Don't change the version or `CHANGELOG.md`. Both are written during the release.
- Your contribution is released under the project's license, [Apache-2.0](LICENSE).

## Authorship and AI tools

Contributions are credited to the person who submits them, so commits and pull requests must come from your own GitHub account. You're welcome to use AI coding tools, but you are the author: you review the change, you can explain it, and you're responsible for it.

- Open the pull request from your own account, and author every commit with your own name and email. Pull requests opened by, or containing commits authored by, an AI agent or bot account (such as `claude[bot]` or Copilot's coding agent) are not accepted. Dependabot is the one exception.
- Leave AI credit out of commit messages and pull request descriptions. That means no `Co-authored-by:` trailers for an AI agent and no "Generated with …" footers. Human co-authors are welcome.

Pull requests that don't follow this will be asked to change before they're merged. If your tool added a credit line, remove it with `git commit --amend` for the last commit, or `git rebase -i` for earlier ones. Most tools can also be configured to stop adding these lines.

## Releasing

This part is for the maintainer.

**The CLI:** [release-please](https://github.com/googleapis/release-please) keeps a release pull request open with the next version and
the changelog. Merging it tags `vX.Y.Z`, publishes the GitHub Release and builds the CLI
([what is in a release](apps/cli/README.md#releasing)).

- `fix` raises the patch version and `feat` the minor one. A breaking change raises the major version, or the minor one while the
  version is 0.x.
- A `Release-As: X.Y.Z` footer forces a version. `1.0.0` comes only from that.
- Commits that only touch `apps/desktop`, `apps/www` or `packages/ui` release nothing.

**The desktop app** has its own beta channel and never touches the CLI's releases:

1. Set the version in `apps/desktop/package.json` on `main`, as a plain `X.Y.Z`.
2. Push the tag `desktop-vX.Y.Z`.
3. Run the **Release Desktop** workflow with that tag. With _publish_ on, it uploads the app for macOS and Linux to the `desktop-beta`
   prerelease, where people download it and the app finds its updates. Leave _publish_ off for a trial build.

The workflow needs the five [signing secrets](apps/desktop/README.md#build--distribute).
