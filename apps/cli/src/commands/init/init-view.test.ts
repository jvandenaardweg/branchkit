import { stripVTControlCharacters } from "node:util";

import { describe, expect, it } from "vitest";

import { fieldText } from "../../field";
import { clip, wrap } from "../../output/text";
import type { Paint } from "../../output/text-width";
import { choiceLines, inputLines, leftBehindText, type MovedLine, movedText, type Summary, summaryLines } from "./init-view";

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
  firstTime: false,
  fromProject: { envFile: false, envKey: false, migrations: null },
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
        "  Branch databases will be named  shop_dev_<branch>",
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

  it("names the other settings that lead to the base", () => {
    const alsoRedirected = { files: [".env", "apps/web/.env"], keys: ["DIRECT_URL", "SHADOW_URL"] };

    expect(text({ alsoRedirected })).toMatch(
      /\n {2}Variable +DATABASE_URL\n +\+ DIRECT_URL, SHADOW_URL +also lead to the base, in \.env, apps\/web\/\.env\n/
    );
  });

  it("announces missing pg tools before the step that fixes them", () => {
    const toolsIssue = { found: "only 15 found", install: null, message: "", serverMajor: 16 };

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

describe("a first run, a saved setup and an accepted one", () => {
  it("opens a first run by saying what Branchkit does and that nothing is created yet", () => {
    const lines = text({ firstTime: true }).split("\n");

    expect(lines.slice(1, 6)).toEqual([
      "shop  first-time setup",
      "",
      "  Branchkit gives any git branch or worktree its own copy of your dev database.",
      "  It gets its copy when you run `branchkit new` there. This setup only prepares a snapshot to copy",
      "  from.",
    ]);
  });

  it("shows a saved setup as the current one, and asks whether to keep it", () => {
    const shown = text({ currentIn: "~/code/shop/.git/branchkit.json" });

    expect(shown).toContain("shop  current setup, saved in ~/code/shop/.git/branchkit.json");
    expect(shown).toContain("? Keep this setup?");
    expect(text({ currentIn: ".git/branchkit.json", savedIn: ".git/branchkit.json" })).toContain("✓ Keep this setup?  yes");
    expect(shown).not.toContain("Branchkit gives any git branch");
  });

  it("keeps the answer and where it was saved on screen once accepted", () => {
    expect(text({ savedIn: "~/code/shop/.git/branchkit.json" }).split("\n").slice(-2)).toEqual([
      "✓ Use this setup?  yes",
      "✓ Saved to ~/code/shop/.git/branchkit.json",
    ]);
  });
});

describe("names from the files of a project", () => {
  const name = "shop\u001B[2K\r\u0007";
  const plain = /^[^\p{Cc}]*$/u;

  it("can't move the cursor in the summary", () => {
    const lines = summaryLines(
      {
        ...summary,
        alsoRedirected: { files: [name], keys: [name] },
        base: { ...base, from: name, name, problem: name, server: name },
        envFile: name,
        project: name,
      },
      false,
      200
    );

    expect(lines.join("")).toMatch(plain);
    expect(lines.join("\n")).toContain(String.raw`Base database   shop\x1b[2K\r\x07`);
  });

  it("can't move the cursor in a list or under a line that is typed in", () => {
    const lines = [
      ...choiceLines(name, [name], [{ label: name, note: name, value: 1 }], 0, false),
      ...inputLines("URL", "", name, false, 200),
    ];

    expect(lines.join("")).toMatch(plain);
    expect(lines).toContain(String.raw`❯ shop\x1b[2K\r\x07  shop\x1b[2K\r\x07`);
  });
});

describe("leftBehindText", () => {
  const nothing = { backups: 0, branches: 0, bytes: 0, checkpoints: 0, snapshot: null, startCopies: 0 };

  it("counts what a base switch leaves on the server, with its size", () => {
    expect(leftBehindText({ ...nothing, branches: 2, bytes: 4.4 * 1024 ** 3, checkpoints: 1, snapshot: "shop_snapshot" })).toBe(
      "shop_snapshot, 2 branch databases and 1 checkpoint (4.4 GB)"
    );

    expect(leftBehindText({ ...nothing, backups: 2, bytes: 1024 })).toBe("2 backups (1.0 KB)");
    expect(leftBehindText({ ...nothing, branches: 1, bytes: 1024, startCopies: 1 })).toBe("1 branch database and 1 kept snapshot (1.0 KB)");
  });

  it("is null when nothing is left", () => {
    expect(leftBehindText(nothing)).toBeNull();
  });
});

describe("movedText", () => {
  it("names the file while the worktrees share it", () => {
    const line = (from: string): MovedLine => ({ from: { file: from, key: "DATABASE_URL" }, to: { file: ".env.mine", key: "DB_URL" } });

    expect(movedText([line(".env"), line(".env")])).toEqual({ from: "DATABASE_URL in .env", to: "DB_URL in .env.mine" });
    expect(movedText([line(".env"), line(".env.local")]).from).toBe("DATABASE_URL in their env file");
  });
});

describe("the summary on a narrow terminal", () => {
  it("continues a note that does not fit on a line of its own, instead of cutting it", () => {
    const lines = summaryLines(summary, false, 70);

    expect(lines.slice(3, 5)).toEqual([
      "  Base database   shop_development   localhost:5432, 1.0 KB",
      "                                     from your env file",
    ]);

    expect(Math.max(...lines.slice(0, -1).map((line) => line.length))).toBeLessThanOrEqual(70);
  });
});
