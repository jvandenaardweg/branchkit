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
  cover: Scene;
  /** The day it went live, and the last day that its text really changed. Also in public/sitemap.xml: the build compares them. */
  published: string;
  updated: string;
}

export const AUTHOR = {
  name: "Jordy van den Aardweg",
  url: "https://github.com/jvandenaardweg",
  linkedin: "https://www.linkedin.com/in/jvandenaardweg/",
  job: "Founding engineer",
  company: { name: "Promptwatch", url: "https://promptwatch.com" },
};

/** What the overview says at the top. */
export const BLOG = {
  title: "Blog",
  description: "Guides about git branches, migrations and coding agents on one local Postgres, with commands you can copy.",
};

/** Newest first. An article is an .mdx file here with a route in src/routes. */
export const ARTICLES = {
  prismaReset: {
    slug: "prisma-reset-keep-your-data",
    title: "Prisma wants to reset your database: how to keep your data",
    description:
      "Prisma says it has to reset your database, and that all data will be lost. Find the line that says why, and fix it without losing a row.",
    summary: "Why Prisma asks for a reset, and how to fix it without losing a row.",
    subject: "Migrations",
    cover: {
      things: [
        ["file", 0.1, 0.12, "w", 1],
        ["file", 0.1, 0.88, "r", 2],
        ["database", 0.86, 0.5, "g", 3],
      ],
      lines: [
        [0, 2, "g"],
        [1, 2, "r"],
      ],
    },
    published: "2026-12-26",
    updated: "2026-12-26",
  },
  worktrees: {
    slug: "postgres-database-per-git-worktree",
    title: "A separate Postgres database for every git worktree",
    description:
      "Git worktrees share one local Postgres database, so one branch can break the others. Give every worktree its own copy: by hand, or with one command.",
    summary: "Worktrees share one local database, so one branch can break the others. Give each its own copy.",
    subject: "Branches",
    first: true,
    cover: {
      things: [
        ["database", 0.1, 0.5, "w", 1],
        ["database", 0.86, 0.12, "g", 2],
        ["database", 0.86, 0.88, "g", 3],
      ],
      lines: [
        [0, 1, "g"],
        [0, 2, "g"],
      ],
    },
    published: "2026-12-26",
    updated: "2026-12-26",
  },
} satisfies Record<string, Article>;

export const ALL: Article[] = Object.values(ARTICLES);

export const articlePath = (slug: string) => `/blog/${slug}`;
/** Where a page under /blog is in plain markdown. */
export const markdownPath = (path: string) => `${path}.md`;

/** The ones to begin with come first. */
export const inOrder = (articles: Article[]) => [...articles.filter(({ first }) => first), ...articles.filter(({ first }) => !first)];

const format = (date: string, dateStyle: "long" | "medium") => new Date(date).toLocaleDateString("en-GB", { dateStyle, timeZone: "UTC" });
export const dayOf = (date: string) => format(date, "long");
/** With a short month, for where there is little room. */
export const shortDayOf = (date: string) => format(date, "medium");
