import type { Scene } from "./scene";

/** The filter on the overview has them in this order. */
export const SUBJECTS = ["Branches", "Migrations", "Coding agents", "Data"] as const;
export type Subject = (typeof SUBJECTS)[number];

export interface Article {
  slug: string;
  title: string;
  /** Under the title, and what search engines show. */
  description: string;
  /** Under the title on its card. */
  summary: string;
  subject: Subject;
  /** One to begin with. These are on top of the overview, whatever their date. */
  first?: boolean;
  /** The picture on its card and at the top of its page. Without one, both have only text. */
  cover?: Scene;
  /** When it went live, and when its text last really changed: the full date, with the time zone. */
  published: string;
  updated: string;
}

export const AUTHOR = {
  name: "Jordy van den Aardweg",
  handle: "jvandenaardweg",
  url: "https://github.com/jvandenaardweg",
  linkedin: "https://www.linkedin.com/in/jvandenaardweg/",
  role: "Creator of Branchkit",
  /** What search engines show about the page. */
  description:
    "Jordy van den Aardweg built Branchkit because AI agents shared one dev database, and one agent’s migration could break the others’ work.",
  job: "Founding engineer",
  company: { name: "Promptwatch", url: "https://promptwatch.com" },
  /** What comes before and after the name of the company, which is a link. */
  story: [
    "At ",
    ", where I’m the founding engineer, we run multiple AI agents at once. They shared one dev database, so one agent’s migration could break the others’ work. That’s why I built Branchkit. Since July 2026 it’s a project of its own, and I still use it at Promptwatch all the time.",
  ],
};

/** The page about the author. */
export const AUTHOR_PATH = "/blog/author";

/** What the overview says at the top. */
export const BLOG = {
  title: "Blog",
  description: "Guides about git branches, migrations and coding agents on one local Postgres, with commands you can copy.",
};

/** What the blog is called away from the website. */
export const BLOG_NAME = "Branchkit blog";
/** All articles for feed readers, in RSS. */
export const FEED_PATH = "/feed.xml";

/** Newest first. An article is an .mdx file here, with a route for its page and one for its markdown in src/routes. */
export const ARTICLES = {
  setUpWorktree: {
    slug: "set-up-git-worktree",
    title: "How to set up a git worktree: .env, ports and database",
    description:
      "A new git worktree has no .env and no packages, and it shares your port and database. Set it up by hand, with one script, or in Claude Code and Codex.",
    summary: "What a new worktree is missing, and how to set it up: by hand, with one script, or in Claude Code and Codex.",
    subject: "Branches",
    published: "2026-12-29T08:49:00+01:00",
    updated: "2026-12-29T08:49:00+01:00",
  },
  prismaReset: {
    slug: "prisma-reset-keep-your-data",
    title: "Prisma wants to reset your database: how to keep your data",
    description:
      "Does Prisma say “Drift detected” and want to reset your database? Find the line that says why, and fix it without losing data.",
    summary: "Why Prisma asks for a reset, and how to fix it without losing a row.",
    subject: "Migrations",
    published: "2026-12-27T10:01:00+01:00",
    updated: "2026-12-27T20:50:00+01:00",
  },
  worktrees: {
    slug: "postgres-database-per-git-worktree",
    title: "A separate Postgres database for every git worktree",
    description:
      "Git worktrees share one local Postgres database, so one branch can break the others. Give every worktree its own copy: by hand, or with one command.",
    summary: "Worktrees share one local database, so one branch can break the others. Give each its own copy.",
    subject: "Branches",
    first: true,
    published: "2026-12-26T17:15:00+01:00",
    updated: "2026-12-27T22:11:00+01:00",
  },
} satisfies Record<string, Article>;

export const ALL: Article[] = Object.values(ARTICLES);

export const articlePath = (slug: string) => `/blog/${slug}`;
/** Where a page under /blog is in plain markdown. */
export const markdownPath = (path: string) => `${path}.md`;

/** The ones that `isFirst` picks, then the others. */
const firstWhere = (articles: Article[], isFirst: (article: Article) => unknown) => [
  ...articles.filter(isFirst),
  ...articles.filter((article) => !isFirst(article)),
];

/** The ones to begin with come first. */
export const inOrder = (articles: Article[]) => firstWhere(articles, ({ first }) => first);
/** What to read after an article: at most three others, first the ones about the same subject. */
export const nextAfter = ({ slug, subject }: Article, articles: Article[]) =>
  firstWhere(
    articles.filter((other) => other.slug !== slug),
    (other) => other.subject === subject
  ).slice(0, 3);

/** The day as it is written, so that no time zone turns it into the day before or after. */
const format = (date: string, dateStyle: "long" | "medium") =>
  new Date(date.slice(0, 10)).toLocaleDateString("en-GB", { dateStyle, timeZone: "UTC" });

export const dayOf = (date: string) => format(date, "long");
/** With a short month, for where there is little room. */
export const shortDayOf = (date: string) => format(date, "medium");
/** Only a later day is worth a mention. */
export const wasUpdated = ({ published, updated }: Article) => dayOf(updated) !== dayOf(published);
