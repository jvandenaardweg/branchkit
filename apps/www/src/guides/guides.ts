export interface Guide {
  slug: string;
  title: string;
  /** Under the title, and what search engines show. */
  description: string;
  /** The day it went live, and the last day that everything in it was checked. Also in public/sitemap.xml: the build compares them. */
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

/** Newest first. A guide is an .mdx file here with a route in src/routes. */
export const GUIDES = {
  worktrees: {
    slug: "postgres-database-per-git-worktree",
    title: "A separate Postgres database for every git worktree",
    description:
      "Give every worktree its own copy of your local database, so a change on one branch doesn’t break the others. It takes three steps, with only git and Postgres.",
    published: "2026-12-24",
    updated: "2026-12-24",
  },
} satisfies Record<string, Guide>;
