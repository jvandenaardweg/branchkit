import type { Scene, Thing } from "./scene";

/** The figures in the text of the articles. What their numbers mean is in the text itself. */
export const FIGURES = {
  "shared-database": {
    things: [
      ["window", 0.04, 0.5, "w", 1],
      ["database", 0.5, 0.5, "w", 2],
      ["window", 0.96, 0.5, "r", 3],
    ],
    lines: [
      [0, 1, "w"],
      [1, 2, "r"],
    ],
  },
  "own-copies": {
    things: [
      ["database", 0.02, 0.5, "w", 1],
      ["database", 0.52, 0, "g", 2],
      ["database", 0.52, 1, "g", 2],
      ["window", 0.98, 0, "g", 3],
      ["window", 0.98, 1, "g", 3],
    ],
    lines: [
      [0, 1, "g"],
      [0, 2, "g"],
      [1, 3, "g"],
      [2, 4, "g"],
    ],
  },
  "changed-rows": {
    things: [
      ["database", 0.04, 0.5, "g", 1],
      ["table", 0.5, 0.5, "g", 2],
      ["database", 0.96, 0.5, "w", 3],
    ],
    lines: [
      [0, 1, "g"],
      [1, 2, "g"],
    ],
  },
  agents: {
    things: [
      ["bot", 0.1, 0, "w", 1],
      ["bot", 0.1, 1, "w", 1],
      ["database", 0.86, 0, "g", 2],
      ["database", 0.86, 1, "g", 2],
    ],
    lines: [
      [0, 2, "g"],
      [1, 3, "g"],
    ],
  },
  "prisma-compares": {
    things: [
      ["file", 0.04, 0.5, "w", 1],
      ["table", 0.5, 0.5, "r", 2],
      ["database", 0.96, 0.5, "w", 3],
    ],
    lines: [
      [0, 1, "r"],
      [1, 2, "w"],
    ],
  },
  "own-migrations": {
    things: [
      ["database", 0.02, 0.5, "w", 1],
      ["database", 0.52, 0, "g", 2],
      ["database", 0.52, 1, "g", 2],
      ["file", 0.98, 0, "g", 3],
      ["file", 0.98, 1, "g", 3],
    ],
    lines: [
      [0, 1, "g"],
      [0, 2, "g"],
      [1, 3, "g"],
      [2, 4, "g"],
    ],
  },
} satisfies Record<string, Scene>;

/** The small pictures of the two ways through an article. */
export const WAYS = {
  "one-for-all": {
    things: [
      ["file", 0, 0, "w"],
      ["file", 0, 1, "r"],
      ["database", 1, 0.5, "w"],
    ],
    lines: [
      [0, 2, "w"],
      [1, 2, "r"],
    ],
  },
  "one-each": {
    things: [
      ["file", 0, 0, "w"],
      ["file", 0, 1, "w"],
      ["database", 1, 0, "w"],
      ["database", 1, 1, "w"],
    ],
    lines: [
      [0, 2, "w"],
      [1, 3, "w"],
    ],
  },
  "one-copy": {
    things: [
      ["database", 0, 0.5, "w"],
      ["database", 1, 0.5, "w"],
    ],
    lines: [[0, 1, "w"]],
  },
  "many-copies": {
    things: [
      ["database", 0, 0.5, "w"],
      ["database", 1, 0, "w"],
      ["database", 1, 1, "w"],
    ],
    lines: [
      [0, 1, "w"],
      [0, 2, "w"],
    ],
  },
} satisfies Record<string, Scene<Thing>>;
