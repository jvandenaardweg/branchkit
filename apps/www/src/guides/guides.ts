export interface Guide {
  slug: string;
  title: string;
  /** Under the title, and what search engines show. */
  description: string;
  /** The day it went live, and the last day that everything in it was checked. Also in public/sitemap.xml: the build compares them. */
  published: string;
  updated: string;
}

/** Newest first. A guide is an .mdx file here with a route in src/routes. */
export const GUIDES = {
  worktrees: {
    slug: "postgres-database-per-git-worktree",
    title: "A separate Postgres database for every git worktree",
    description:
      "Copy your dev database for each worktree, point the app at its own copy, and bring the changes back. All you need is git and Postgres.",
    published: "2026-12-24",
    updated: "2026-12-24",
  },
} satisfies Record<string, Guide>;
