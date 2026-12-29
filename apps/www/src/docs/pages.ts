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
  /** Set it by hand after a real change to the text. The sitemap and the page have it. */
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
      "Install Branchkit, give a git branch its own copy of your local Postgres database, and see where to read on about merging and AI agents.",
    updated: "2026-12-29",
    article: ARTICLES.worktrees,
  },
  merge: {
    path: "/docs/merge",
    name: "Merge data",
    title: "Merge a branch’s data into your dev database",
    description:
      "Bring the rows that a git branch changed into your local dev database, settle conflicts, and take a merge back with branchkit merge.",
    updated: "2026-12-29",
  },
  agents: {
    path: "/docs/ai-agents",
    name: "AI agents",
    title: "A Postgres database for every AI coding agent",
    description:
      "Let every coding agent work on its own copy of your local Postgres database, and see when it asks you before it changes data.",
    updated: "2026-12-29",
  },
  commands: {
    path: "/docs/commands",
    name: "Everyday commands",
    title: "Everyday Branchkit commands, with examples",
    description:
      "See all your branch databases, find a branch again, try something risky, compare a branch with your dev database, and clean up.",
    updated: "2026-12-29",
  },
} satisfies Record<string, DocPage>;

/** The menu next to the text, in the order to read them in. */
export const MENU: { name: string; pages: DocPage[] }[] = [
  { name: "Start", pages: [PAGES.start, PAGES.commands] },
  { name: "More", pages: [PAGES.agents, PAGES.merge] },
];

export const ALL_PAGES: DocPage[] = MENU.flatMap(({ pages }) => pages);

/** In /docs, at the top of the repository. Its first heading is the one on the page. */
export const fileOf = ({ path }: DocPage) => (path === "/docs" ? "README.md" : `${path.slice("/docs/".length)}.md`);

/** The name of its image for link previews: docs, docs-merge. */
export const imageName = ({ path }: DocPage) => path.slice(1).replace("/", "-");

/** Where a link in one of the files goes on the website: to a page here, or else to the file on GitHub. */
export function linkOf(href: string): string {
  if (href.startsWith(`${SITE}/`)) {
    return href.slice(SITE.length);
  }

  if (/^(?:#|[a-z]+:)/.test(href)) {
    return href;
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
    .replaceAll(/\]\(([^)\s]+)\)/g, (_, href: string) => {
      const to = linkOf(href);

      if (to.startsWith("#")) {
        return `](${SITE}${path}${to})`;
      }

      const [address, part] = to.split("#");
      // Another page of the docs and the blog is there in Markdown too.
      const inMarkdown = /^\/(?:docs|blog)\b/.test(address) ? markdownPath(address) : address;

      return `](${to.startsWith("/") ? SITE : ""}${inMarkdown}${part ? `#${part}` : ""})`;
    })
    .replace("\n\n", `\n\nFrom ${SITE}${path}\n\n`);
