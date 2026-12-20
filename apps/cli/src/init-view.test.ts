import { stripVTControlCharacters } from "node:util";

import { describe, expect, it } from "vitest";

import { choiceLines, clip, fieldText, inputLines, type Paint, type Summary, summaryLines, wrap } from "./init-view";

const base: NonNullable<Summary["base"]> = {
  name: "shop_development",
  problem: null,
  server: "localhost:5432",
  serverMajor: 18,
  sizeBytes: 1024,
  source: "dotenv",
};
const summary: Summary = {
  base,
  branchPattern: "shop_dev_<branch>",
  alsoRedirected: null,
  envFile: ".env.local",
  envFileAuto: true,
  envFileNote: "ignored by git",
  envFileProblem: null,
  envKey: "DATABASE_URL",
  leave: "cancel",
  migrations: { path: "prisma/migrations", tool: "Prisma" },
  project: "shop",
  toolsIssue: null,
};
const text = (overrides: Partial<Summary> = {}): string => summaryLines({ ...summary, ...overrides }, false, 100).join("\n");

describe("the summary", () => {
  it("shows everything found, in aligned columns, and asks once", () => {
    expect(text()).toBe(
      [
        "",
        "shop  this is what I found",
        "",
        "  Base database   shop_development   localhost:5432, 1.0 KB, from your env file",
        "  Server          PostgreSQL 18      ✓ matching pg_dump found",
        "  Migrations      Prisma             prisma/migrations",
        "  Env file        .env.local         detected in each worktree, ignored by git",
        "  Variable        DATABASE_URL",
        "",
        "  New branches will be named  shop_dev_<branch>",
        "",
        "? Use this setup?  [Enter] yes   [e] change something   [q] cancel",
      ].join("\n")
    );
  });

  it("does not offer to save what can't work", () => {
    const broken = { ...base, problem: "Could not connect" };
    expect(text({ base: broken })).toMatch(/✗ Could not connect[\s\S]*\[Enter\] try again/);
    expect(text({ base: null })).toMatch(/not found[\s\S]*Which database do branches start from\?/);
    expect(text({ envFileProblem: ".env is tracked by git" })).toMatch(/env file needs another choice/);
  });

  it("announces missing pg tools before the step that fixes them", () => {
    const toolsIssue = { install: null, installed: [18], message: "", serverMajor: 16 };
    expect(text({ toolsIssue })).toContain("! needs pg_dump 16, fixed in the next step");
  });
});

describe("drawing", () => {
  it("scrolls a long list around the selection", () => {
    const choices = Array.from({ length: 30 }, (_, i) => ({ label: `db${i}`, value: i }));
    const lines = choiceLines("Pick", [], choices, 20, false);
    expect(lines).toContain("❯ db20");
    expect(lines).toContain("  (21/30)");
    expect(lines.filter((line) => /db\d+$/.test(line))).toHaveLength(10);
  });

  it("keeps the end of a long value, where the cursor is, in view", () => {
    const line = inputLines("URL", `postgres://${"x".repeat(100)}/shop`, null, false, 40)[2];
    expect(line).toMatch(/^ {2}…x+\/shop $/);
    expect(line.length).toBeLessThanOrEqual(40);
  });

  it("follows the cursor through a long value, marking both ends that go on", () => {
    const value = "postgres://me@localhost:5432/shop_development";
    const mark: Paint = (style, cell) => (style === "inverse" ? `[${cell}]` : cell);

    expect(fieldText("", 0, 20, mark)).toBe("[ ]");
    expect(fieldText("a", 0, 20, mark)).toBe("[a] ");
    expect(fieldText("shop", 4, 20, mark)).toBe("shop[ ]");
    expect(fieldText("shop", 1, 20, mark)).toBe("s[h]op ");
    expect(fieldText(value, value.length, 12, mark)).toBe("…evelopment[ ]");
    expect(fieldText(value, 0, 12, mark)).toBe("[p]ostgres://…");
    // Moving left from the end: the window follows, one cell kept after the cursor.
    expect(fieldText(value, 20, 12, mark)).toBe("…me@localh[o]…");
    expect(inputLines("URL", value, null, false, 20, 0)[2]).toBe("  postgres://me@lo…");
  });

  it("clips to the visible width without losing colour codes", () => {
    const clipped = clip("\u001B[31mhello world\u001B[39m", 5);
    expect(stripVTControlCharacters(clipped)).toBe("hello");
    expect(clipped.endsWith("\u001B[39m")).toBe(true);
  });

  it("wraps at spaces", () => {
    expect(wrap("one two three", 7)).toEqual(["one two", "three"]);
  });
});
