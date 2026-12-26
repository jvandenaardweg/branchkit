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

/** Newest first. An article is an .mdx file here with a route in src/routes. */
export const ARTICLES = {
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
