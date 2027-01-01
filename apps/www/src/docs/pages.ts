/** The pages under /docs. Their text is plain Markdown in /docs, at the top of the repository, which GitHub shows too. */
import { ARTICLES, markdownPath } from "../blog/articles.ts";
import type { Article } from "../blog/articles.ts";
import { REPO, SITE } from "../home/commands.ts";

export interface DocPage {
  path: string;
  /** In the menu. */
  name: string;
  /** What search engines show. */
  title: string;
  description: string;
  /** With its time and time zone. Set it by hand after a real change to the text. The sitemap has it, and the page shows the day. */
  updated: string;
  /** An article that goes with it. */
  article?: Article;
}

/** Each one also has a route in src/routes, and an image for link previews that `pnpm article-images` makes. */
export const PAGES = {
  start: {
    path: "/docs",
    name: "Get started",
    title: "Branchkit documentation: install and get started",
    description:
      "Install Branchkit yourself or let your coding agent do it, give a git branch its own Postgres database, and work with several AI agents at once.",
    updated: "2026-12-29T14:44:00+01:00",
    article: ARTICLES.worktrees,
  },
  install: {
    path: "/docs/install",
    name: "Install and update",
    title: "Install, update or uninstall Branchkit",
    description:
      "Install Branchkit on macOS or Linux with one command, or let your coding agent do it. Update it, or remove it with everything it made.",
    updated: "2026-12-29T13:36:00+01:00",
  },
  envFiles: {
    path: "/docs/env-files",
    name: "Env files",
    title: "DATABASE_URL and env files per git branch | Branchkit",
    description:
      "Start your app and migrations on the Postgres database of your git branch, and see what Branchkit changes in your env files and which one it uses.",
    updated: "2026-12-29T14:00:00+01:00",
  },
  orms: {
    path: "/docs/prisma-and-drizzle",
    name: "Prisma and Drizzle",
    title: "Use Branchkit with Prisma and Drizzle",
    description:
      "Run a Prisma or Drizzle migration on the Postgres database of one git branch, undo it, and bring it to your main branch. For Prisma 7 and 8.",
    updated: "2026-12-30T08:23:00+01:00",
    article: ARTICLES.prismaReset,
  },
  alembic: {
    path: "/docs/alembic",
    name: "Alembic",
    title: "Use Branchkit with Alembic and Flask-Migrate",
    description:
      "Run an Alembic migration on the Postgres database of one git branch, undo it, bring it to your main branch, and join two heads.",
    updated: "2027-01-01T15:00:00+01:00",
  },
  django: {
    path: "/docs/django",
    name: "Django",
    title: "Use Branchkit with Django migrations",
    description:
      "Run a Django migration on the Postgres database of one git branch, undo it, bring it to your main branch, and solve conflicting migrations.",
    updated: "2027-01-01T17:00:00+01:00",
  },
  settings: {
    path: "/docs/settings",
    name: "Settings",
    title: "Branchkit settings: set up a project, share with a team",
    description:
      "Set up Branchkit for your project and your coding agent, share the settings with your team, and see how it finds your local dev database.",
    updated: "2026-12-29T13:36:00+01:00",
  },
  switch: {
    path: "/docs/switch-branches",
    name: "Switch branches",
    title: "Switch your database with your git branch | Branchkit",
    description:
      "Give a git branch its own local Postgres database, and have your env file and app follow when you switch branches in one folder.",
    updated: "2026-12-29T13:36:00+01:00",
  },
  find: {
    path: "/docs/find-branches",
    name: "Find a branch",
    title: "branchkit ls: see which database each git branch uses",
    description:
      "List the Postgres database of every git branch with its size, migrations and what the branch is about, and check which one your app really uses.",
    updated: "2027-01-01T15:00:00+01:00",
  },
  checkpoints: {
    path: "/docs/checkpoints",
    name: "Checkpoints and reset",
    title: "Branchkit checkpoints: save and restore local Postgres",
    description: "Save your local Postgres database before a risky migration, go back to that moment, or start again with a fresh copy.",
    updated: "2026-12-29T13:49:00+01:00",
  },
  compare: {
    path: "/docs/compare-databases",
    name: "Compare databases",
    title: "branchkit diff: compare a branch’s Postgres database",
    description:
      "See which tables, columns and rows a git branch changed in its local Postgres database, with one command that only reads: branchkit diff.",
    updated: "2026-12-29T13:49:00+01:00",
  },
  merge: {
    path: "/docs/merge",
    name: "Merge data",
    title: "branchkit merge: bring a branch’s rows to your dev database",
    description:
      "Bring the rows that a git branch changed into your local dev database, settle conflicts, and take a merge back with branchkit merge.",
    updated: "2026-12-29T14:54:00+01:00",
  },
  promote: {
    path: "/docs/promote",
    name: "Promote a branch",
    title: "branchkit promote: replace your dev database with a branch",
    description:
      "Replace your local dev database with the Postgres database of a git branch, see first what you would lose, and go back to the backup.",
    updated: "2027-01-01T15:00:00+01:00",
  },
  sharedIds: {
    path: "/docs/shared-ids",
    name: "Shared ids",
    title: "Shared ids: no duplicates between branches | Branchkit",
    description:
      "Let the Postgres database of every git branch take its new ids from one counter, so rows from several branches never clash when you merge them.",
    updated: "2026-12-29T12:48:40+01:00",
  },
  cleanUp: {
    path: "/docs/clean-up",
    name: "Clean up",
    title: "branchkit prune: drop databases of deleted git branches",
    description:
      "Find the local Postgres databases of deleted branches and worktrees, drop them safely, and protect the ones you want to keep.",
    updated: "2026-12-29T13:49:00+01:00",
  },
  agents: {
    path: "/docs/ai-agents",
    name: "AI agents",
    title: "Use Branchkit with Claude Code, Codex and other AI agents",
    description:
      "Give every coding agent its own copy of your local Postgres database. With a real session, what you can ask, and when your agent asks you.",
    updated: "2026-12-29T13:36:00+01:00",
  },
  json: {
    path: "/docs/json-output",
    name: "JSON and error codes",
    title: "JSON output and error codes | Branchkit docs",
    description:
      "What every Branchkit command prints with --json, its exit codes, and what each error code means, for scripts and coding agents.",
    updated: "2026-12-29T14:10:00+01:00",
  },
  commands: {
    path: "/docs/commands",
    name: "Every command",
    title: "Branchkit commands: every command and option",
    description: "All Branchkit commands with what they do and which ones drop data, and the git command that each one is like.",
    updated: "2026-12-29T12:48:40+01:00",
  },
  how: {
    path: "/docs/how-it-works",
    name: "How it works",
    title: "How Branchkit branches a local Postgres database",
    description:
      "How Branchkit copies a local Postgres database for every git branch, what it keeps on your server, how long a copy takes, and its limits.",
    updated: "2027-01-01T15:00:00+01:00",
  },
} satisfies Record<string, DocPage>;

/** The menu next to the text, in the order to read them in. */
export const MENU: { name: string; pages: DocPage[] }[] = [
  {
    name: "Start",
    pages: [PAGES.start, PAGES.agents, PAGES.install, PAGES.envFiles, PAGES.orms, PAGES.alembic, PAGES.django, PAGES.settings],
  },
  {
    name: "Work on branches",
    pages: [PAGES.switch, PAGES.find, PAGES.checkpoints, PAGES.compare, PAGES.merge, PAGES.promote, PAGES.sharedIds, PAGES.cleanUp],
  },
  { name: "Reference", pages: [PAGES.commands, PAGES.json, PAGES.how] },
];

export const ALL_PAGES: DocPage[] = MENU.flatMap(({ pages }) => pages);

/** In /docs, at the top of the repository. Its first heading is the one on the page. */
export const fileOf = ({ path }: DocPage) => (path === "/docs" ? "README.md" : `${path.slice("/docs/".length)}.md`);

/** The name of its image for link previews: docs, docs-merge. */
export const imageName = ({ path }: DocPage) => path.slice(1).replace("/", "-");

/** Where a link in one of the files goes on the website: to a page or a picture here, or else to the file on GitHub. */
export function linkOf(href: string): string {
  // The install script is no page: that address leads to a file on GitHub.
  if (href.startsWith(`${SITE}/`) && !href.endsWith(".sh")) {
    return href.slice(SITE.length);
  }

  if (/^(?:#|[a-z]+:)/.test(href)) {
    return href;
  }

  if (/^images\/.*\.svg$/.test(href)) {
    return `/docs/${href}`;
  }

  const [file, part] = href.replace(/^\.\//, "").split("#");
  const page = ALL_PAGES.find((other) => fileOf(other) === file);
  const address = page?.path ?? `${REPO}/blob/main/${file.startsWith("../") ? file.slice(3) : `docs/${file}`}`;

  return part ? `${address}#${part}` : address;
}

/** Quotes as in the rest of the website. The files have straight ones, which are easier to type. `before` is what the text comes after. */
export const curly = (text: string, before = "") =>
  (before + text)
    .replaceAll("'", "’")
    .replaceAll(/(^|[\s(])"/g, "$1“")
    .replaceAll('"', "”")
    .slice(before.length);

/** The file as it is, with links that work from anywhere. */
export const markdownOf = ({ path }: DocPage, source: string) =>
  source
    .replaceAll(/\]\(([^)\s]+)( "[^"]*")?\)/g, (_, href: string, caption = "") => {
      const to = linkOf(href);

      if (to.startsWith("#")) {
        return `](${SITE}${path}${to}${caption})`;
      }

      const [address, part] = to.split("#");
      // Another page of the docs and the blog is there in Markdown too.
      const inMarkdown = /^\/(?:docs|blog)\b(?!.*\.svg$)/.test(address) ? markdownPath(address) : address;

      return `](${to.startsWith("/") ? SITE : ""}${inMarkdown}${part ? `#${part}` : ""}${caption})`;
    })
    .replace("\n\n", `\n\nFrom ${SITE}${path}\n\n`);
