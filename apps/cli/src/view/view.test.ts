import { stripVTControlCharacters } from "node:util";

import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { describe, expect, it } from "vitest";

import { isListed, type ListedRow, type TreeDb } from "../project-tree";
import { treeOf } from "../testing/tree";
import { type Action, actionsFor, canProvisionHere, confirmationFor, defaultCheckpointName, type Scope, touchedBy } from "./actions";
import { DETAIL_HEIGHT, DETAIL_LABELS, detailLines } from "./details";
import { actionLines, emptyHint, type Frame, helpLines, layoutFrame, planLines, scrolledTo, toolsIssueText, updatePage } from "./frame";

const naming = defaultNamingForBase("shop_development");
const meta = (fields: Record<string, string> = {}) => fields;

const dbs: TreeDb[] = treeOf({
  catalog: [
    { meta: {}, name: "shop_development", sizeBytes: 1 },
    { meta: meta({ snapshotAt: "2026-12-15T10:00:00Z" }), name: "shop_snapshot", sizeBytes: 1 },
    { meta: {}, name: "shop_development_bak_20261213120000", sizeBytes: 1 },
    { meta: meta({ clonedFrom: "shop_snapshot" }), name: "shop_dev_feature", sizeBytes: 1 },
    { meta: meta({ clonedFrom: "shop_snapshot", protectedAt: "2026-12-15T10:00:00Z" }), name: "shop_dev_pinned", sizeBytes: 1 },
    { meta: meta({ clonedFrom: "shop_snapshot" }), name: "shop_dev_old", sizeBytes: 1 },
    { meta: meta({ clonedFrom: "shop_snapshot" }), name: "shop_dev_theirs", sizeBytes: 1 },
  ],
  checkpoints: [
    { dbName: "ckpt_shop_dev_feature_before", name: "before", of: "shop_dev_feature", savedAt: null, sizeBytes: 1 },
    { dbName: "ckpt_shop_dev_gone_x", name: "x", of: "shop_dev_gone", savedAt: null, sizeBytes: 1 },
  ],
  currentDb: "shop_dev_new",
  leftOver: new Map([
    ["shop_dev_old", null],
    ["shop_dev_theirs", { message: "made for a worktree of another clone: ~/x", reason: "clone" }],
  ]),
  naming,
  worktrees: [
    { branch: "main", isMain: true, path: "/code/shop" },
    { branch: "feature", isMain: false, path: "/code/feature" },
    { branch: "pinned", isMain: false, path: "/code/pinned" },
    { branch: "new", isMain: false, path: "/code/new" },
  ],
});

const byName = (name: string): ListedRow => dbs.find((db) => db.name === name) as ListedRow;
/** The row of the worktree at /code/new, which has no database: undecided, or on the shared base. */
const undecidedRow = byName("worktree:/code/new");
const sharingRow: ListedRow = { ...undecidedRow, usesBase: true };

const names = (db: ListedRow, scope: Scope): string =>
  actionsFor(db, dbs, scope)
    .map(({ label }) => label)
    .join(", ");

const about = (db: ListedRow, scope: Scope): string[] => actionsFor(db, dbs, scope).map((action) => action.about);

const fresh: Scope = { branchWithoutDb: null, currentDb: "shop_dev_new" };
const provisioned: Scope = { branchWithoutDb: null, currentDb: "shop_dev_feature" };
const primary: Scope = { branchWithoutDb: null, currentDb: "shop_development" };
/** The primary checkout, on another branch than the main one. */
const primaryBranch: Scope = { branchWithoutDb: "feat/x", currentDb: "shop_development" };

describe("actionsFor", () => {
  it("offers nothing on the base that would drop it", () => {
    expect(names(byName("shop_development"), provisioned)).toBe("copy url, back up");
  });

  it("offers restore and rm on a backup", () => {
    expect(names(byName("shop_development_bak_20261213120000"), provisioned)).toBe("restore, rm");
    expect(about(byName("shop_development_bak_20261213120000"), provisioned)[0]).toBe("put it back as shop_development");
  });

  it("offers restore only on a checkpoint whose database still exists", () => {
    expect(names(byName("ckpt_shop_dev_feature_before"), provisioned)).toBe("restore, rm");
    expect(names(byName("ckpt_shop_dev_gone_x"), provisioned)).toBe("rm");
  });

  it("offers what goes by the files of a worktree only for a branch database that has one", () => {
    expect(names(byName("shop_dev_feature"), provisioned)).toBe(
      "diff, sync, merge, checkpoint, reset, promote, describe, copy url, write env file, protect, rm"
    );

    expect(names(byName("shop_dev_old"), provisioned)).toBe("diff, sync, merge, checkpoint, describe, copy url, protect, rm");
  });

  it("offers the other one for a database that is protected", () => {
    expect(names(byName("shop_dev_pinned"), provisioned)).toContain("copy url, write env file, unprotect, rm");
  });

  it("offers a new database only to a linked worktree that has none yet: from the base, or from the branch that is selected", () => {
    expect(canProvisionHere(dbs, fresh)).toBe(true);
    expect(names(byName("shop_dev_feature"), fresh)).toContain("promote, new from this, describe, copy url");
    expect(names(byName("shop_development"), fresh)).toBe("new, copy url, back up");
    expect(about(byName("shop_development"), fresh)[0]).toBe("a database for this worktree, copied from this one");
    expect(canProvisionHere(dbs, provisioned)).toBe(false);
    expect(canProvisionHere(dbs, primary)).toBe(false);
    expect(canProvisionHere(dbs, { branchWithoutDb: null, currentDb: null })).toBe(false);
  });

  it("offers one to a branch in the primary checkout too, by its name", () => {
    expect(canProvisionHere(dbs, primaryBranch)).toBe(true);
    expect(names(byName("shop_development"), primaryBranch)).toBe("new, copy url, back up");

    for (const name of ["shop_development", "shop_dev_feature"]) {
      expect(about(byName(name), primaryBranch)).toContain("a database for feat/x, copied from this one");
    }
  });

  it("offers a worktree without a database its own two choices, whichever worktree the view was opened in", () => {
    for (const scope of [fresh, provisioned, primary]) {
      expect(names(undecidedRow, scope)).toBe("new, use-base");
      expect(names(sharingRow, scope)).toBe("new, copy url, write env file");
    }

    expect(about(undecidedRow, fresh)).toEqual(["give it a database of its own", "keep it on the shared shop_development"]);
  });
});

describe("actionLines", () => {
  const actions: Action[] = ["diff", "sync", "merge", "reset", "rm"].map((label) => ({ about: `about ${label}`, id: "diff", label }));

  const list = (at: number, height: number, width = 60): string[] =>
    actionLines("shop_dev_x", actions.with(1, { ...actions[1], locked: true }), at, false, width, height);

  it("says what each does, or that it has to wait, under what it is about", () => {
    expect(list(0, 24)).toEqual([
      " shop_dev_x",
      " ",
      " ❯ diff   about diff",
      "   sync   waits for what is running",
      "   merge  about merge",
      "   reset  about reset",
      "   rm     about rm",
      " ",
      " [↑↓] select   [enter] do it   [esc] back",
    ]);
  });

  it("goes along with the cursor on a short terminal, and keeps to the width of a narrow one", () => {
    const shown = (at: number): string =>
      list(at, 7)
        .slice(2, -2)
        .join("")
        .replaceAll(/about \w+| +/g, "");

    expect(list(0, 7)).toHaveLength(7);

    expect([shown(0), shown(2), shown(4)]).toEqual([
      "❯diffsyncwaitsforwhatisrunningmerge",
      "syncwaitsforwhatisrunning❯mergereset",
      "mergereset❯rm",
    ]);

    expect(list(4, 3)).toHaveLength(3);
    expect(Math.max(...list(0, 24, 20).map((line) => line.length))).toBe(19);
  });
});

describe("confirmationFor", () => {
  it("asks before every destructive action, naming what is lost", () => {
    expect(confirmationFor("drop", byName("shop_dev_feature"), dbs, naming.baseDbName)).toBe(
      "Drop shop_dev_feature and its checkpoint? Its data is lost."
    );

    expect(confirmationFor("drop", byName("ckpt_shop_dev_feature_before"), dbs, naming.baseDbName)).toBe(
      'Drop checkpoint "before" of shop_dev_feature?'
    );

    expect(confirmationFor("drop", byName("shop_dev_theirs"), dbs, naming.baseDbName)).toBe(
      "Drop shop_dev_theirs? It may still be in use: made for a worktree of another clone: ~/x. Its data is lost."
    );

    const another: TreeDb = { ...byName("ckpt_shop_dev_feature_before"), name: "ckpt_shop_dev_feature_after" };

    expect(confirmationFor("drop", byName("shop_dev_feature"), [...dbs, another], naming.baseDbName)).toBe(
      "Drop shop_dev_feature and its 2 checkpoints? Its data is lost."
    );

    expect(confirmationFor("reset", byName("shop_dev_feature"), dbs, naming.baseDbName)).toContain("fresh clone");

    expect(confirmationFor("restore", byName("shop_development_bak_20261213120000"), dbs, naming.baseDbName)).toContain(
      "over shop_development"
    );

    expect(confirmationFor("restore", byName("ckpt_shop_dev_feature_before"), dbs, naming.baseDbName)).toContain(
      'Roll shop_dev_feature back to checkpoint "before"'
    );
  });

  it("asks nothing for actions that lose no data", () => {
    for (const id of ["copy", "env", "checkpoint", "fork", "new", "pin", "backup", "merge", "sync"] as const) {
      expect(confirmationFor(id, byName("shop_dev_feature"), dbs, naming.baseDbName)).toBeNull();
    }
  });
});

describe("layoutFrame", () => {
  const frame = (selected: number, top = 0): Frame => ({
    busy: [],
    color: false,
    columns: "DATABASE",
    details: [
      { label: "", value: "shop_dev_x" },
      { label: "URL", value: "postgres://me:pw@localhost/shop_dev_x" },
    ],
    header: ["shop"],
    here: 1,
    prompt: { kind: "confirm", question: "Drop it?" },
    rows: Array.from({ length: 10 }, (_, index) => `row ${index}`),
    selected,
    top,
    width: 60,
  });

  it("says how to get a first branch database under the rows, only while there is room and none exists", () => {
    const none = treeOf({
      catalog: [{ meta: {}, name: "shop_development", sizeBytes: 1 }],
      checkpoints: [],
      currentDb: "shop_development",
      naming,
      worktrees: [{ branch: "main", isMain: true, path: "/code/shop" }],
    });

    const withWorktree = treeOf({
      catalog: [{ meta: {}, name: "shop_development", sizeBytes: 1 }],
      checkpoints: [],
      currentDb: "shop_development",
      naming,
      worktrees: [
        { branch: "main", isMain: true, path: "/code/shop" },
        { branch: "add-sale", isMain: false, path: "/code/pay" },
      ],
    });

    expect(emptyHint(dbs, primary)).toEqual([]);

    expect(emptyHint(none, primary)).toEqual([
      "No branch databases yet.",
      "Any branch but the main one can have its own: run `branchkit new` on it.",
      "This checkout keeps using shop_development.",
    ]);

    expect(emptyHint(withWorktree, primaryBranch)).toEqual([
      "No branch databases yet.",
      "Press enter to give feat/x its own, or run `branchkit new`.",
    ]);

    expect(emptyHint(withWorktree, primary)).toEqual([
      "No branch databases yet.",
      "Select a worktree and press enter, or run `branchkit new` in it.",
    ]);

    const two = { ...frame(0), empty: emptyHint(withWorktree, primary), rows: ["row 0", "row 1"] };
    const roomy = layoutFrame(two, 40).lines;

    expect(roomy.slice(3, 9)).toEqual([
      "❯   row 0",
      "  ⌂ row 1",
      "",
      "    No branch databases yet.",
      "    Select a worktree and press enter, or run `branchkit",
      "    new` in it.",
    ]);

    // A short terminal keeps its rows and its panel title: the hint is the first to go.
    const tight = layoutFrame(two, 13).lines;

    expect(tight.join("\n")).not.toContain("No branch databases yet.");
    expect(tight).toHaveLength(roomy.length - 4 - (DETAIL_HEIGHT - 1));
    // Nor does it ever take a row's place.
    const full = layoutFrame({ ...two, rows: frame(0).rows }, 27).lines;

    expect(full.join("\n")).not.toContain("No branch databases yet.");
    expect(full).toContain("    row 9");
  });

  it("shows a line per running action in the status spot, then the question or last outcome", () => {
    const tail = (patch: Partial<Frame>): string[] => layoutFrame({ ...frame(1), ...patch }, 40).lines.slice(-3);
    const refresh = "⠋ refresh from base  ·  1m 02s";
    const checkpoint = "⠋ save checkpoint shop_dev_x  ·  2s";

    expect(tail({ busy: [refresh, checkpoint], prompt: null })).toEqual(["", refresh, checkpoint]);
    expect(tail({ busy: [refresh], prompt: { kind: "status", text: "saved ckpt_x", tone: "ok" } })).toEqual(["", refresh, "saved ckpt_x"]);
    expect(tail({ busy: [], prompt: { kind: "status", text: "refreshed x", tone: "ok" } }).at(-1)).toBe("refreshed x");
    expect(tail({ busy: [refresh] }).slice(-2)).toEqual([refresh, "? Drop it? [y/N]"]);
    // Every extra status line comes out of the tree's room, so the frame never outgrows the screen.
    expect(layoutFrame({ ...frame(1), busy: [refresh, checkpoint] }, 21).lines).toHaveLength(21);
  });

  it("marks the selection and puts the detail panel, the keys and the prompt under the tree", () => {
    const { lines } = layoutFrame(frame(1), 40);

    // The cursor and the worktree you are in each have their own gutter column, here on the same row.
    expect(lines.slice(0, 5)).toEqual(["shop", "", "    DATABASE", "    row 0", "❯ ⌂ row 1"]);
    expect(layoutFrame(frame(2), 40).lines.slice(4, 6)).toEqual(["  ⌂ row 1", "❯   row 2"]);
    expect(lines.slice(13, 16)).toEqual(["─".repeat(59), " shop_dev_x", " URL  postgres://me:pw@localhost/shop_dev_x"]);
    // The panel keeps its height whatever the row shows, so the tree never jumps.
    expect(lines.at(-4)).toBe("─".repeat(59));
    expect(lines).toHaveLength(3 + 10 + 2 + DETAIL_HEIGHT + 3);
    // Keys read as keycaps; off a colour terminal, as [k].
    expect(lines.at(-3)).toBe(" [enter] what you can do   [?] help   [q] quit");
    expect(lines.at(-2)).toBe("");
    expect(lines.at(-1)).toBe("? Drop it? [y/N]");
  });

  it("scrolls only as far as it takes to keep the selection in view", () => {
    // 4 tree rows fit above the panel.
    const height = 4 + 8 + DETAIL_HEIGHT;

    expect(layoutFrame(frame(2), height).top).toBe(0);
    const down = layoutFrame(frame(6), height);

    expect(down.top).toBe(3);
    expect(down.lines[0]).toBe("shop  (7/10)");
    expect(down.lines.slice(3, 7)).toEqual(["    row 3", "    row 4", "    row 5", "❯   row 6"]);
    expect(layoutFrame(frame(4, 3), height).top).toBe(3);
    expect(layoutFrame(frame(1, 3), height).top).toBe(1);
  });
});

describe("layoutFrame on a narrow terminal", () => {
  const frame: Frame = {
    busy: [],
    color: false,
    columns: "DATABASE",
    details: [
      { label: "", value: "shop_dev_feature_add_sale  ·  branch" },
      { label: "URL", value: "postgres://me:secret@localhost:5432/shop_dev_feature_add_sale" },
      { label: "Worktree", value: "~/.cursor/worktrees/shop/feature-add-sale  (feature/add-sale)" },
    ],
    header: ["shop", "localhost:5432", "PostgreSQL 18", "6 databases, 3 checkpoints", "84.1 MB"],
    here: 0,
    prompt: { kind: "confirm", question: "Replace shop_dev_feature_add_sale with a fresh clone of the snapshot? Its data is lost." },
    rows: Array.from({ length: 12 }, (_, index) => `row ${index}`),
    selected: 5,
    top: 0,
    width: 40,
  };

  it("never draws a line wider than the terminal, nor more lines than it has", () => {
    for (const width of [30, 40, 80, 96]) {
      const { lines } = layoutFrame({ ...frame, width }, 24);

      expect(lines.length).toBeLessThanOrEqual(24);
      // The last column stays free: a line-clearing code can wipe it.
      expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(width);
    }
  });

  it("keeps the row and the question on a screen that is too small for all of it", () => {
    const small = { ...frame, prompt: { kind: "confirm" as const, question: "Drop it?" }, width: 80 };
    const [row, question] = ["❯   row 5", "? Drop it? [y/N]"];

    const [header, title, keys] = [
      expect.stringContaining("(6/12)"),
      expect.stringMatching(/^ shop_dev/),
      expect.stringMatching(/^ \[↑↓\]/),
    ];

    const rule = "─".repeat(79);

    expect(layoutFrame(small, 9).lines).toEqual([header, "", "    DATABASE", row, rule, title, rule, keys, question]);
    expect(layoutFrame(small, 4).lines).toEqual([header, row, keys, question]);
    expect(layoutFrame(small, 2).lines).toEqual([row, question]);
    // The question goes last of all.
    expect(layoutFrame(small, 1).lines).toEqual([question]);
    expect(layoutFrame({ ...frame, width: 38 }, 14).lines).toHaveLength(14);
  });

  it("folds the question instead of cutting it", () => {
    const { lines } = layoutFrame(frame, 26);

    expect(lines.at(-1)).toBe("  Its data is lost. [y/N]");
    // The row position survives a header that is cut.
    expect(lines[0]).toBe("shop · localhost:5432  (6/12)");
    // A long value keeps its start and its end.
    expect(lines.join("\n")).toMatch(/URL {7}postgres:\/\/me…ature_add_sale\n/);
  });

  it("sets the header closer, then drops whole facts that do not fit, and keeps the position", () => {
    const head = (width: number) => layoutFrame({ ...frame, width }, 24).lines[0];

    expect(head(93)).toBe("shop  ·  localhost:5432  ·  PostgreSQL 18  ·  6 databases, 3 checkpoints  ·  84.1 MB  (6/12)");
    // No "3 checkpoint" that reads as a typo: a fact stays whole or goes.
    expect(head(80)).toBe("shop · localhost:5432 · PostgreSQL 18 · 6 databases, 3 checkpoints  (6/12)");
    expect(head(60)).toBe("shop · localhost:5432 · PostgreSQL 18  (6/12)");
    // To the last column but one.
    expect(head(46)).toBe("shop · localhost:5432 · PostgreSQL 18  (6/12)");
    expect(head(45)).toBe("shop · localhost:5432  (6/12)");
    expect(head(13)).toBe("shop  (6/12)");
    expect(layoutFrame({ ...frame, header: ["a-very-long-project-name"], width: 20 }, 24).lines[0]).toBe("a-very-lon…  (6/12)");
  });

  it("folds a running action's line, so its progress and time stay in view", () => {
    const busy = ["⠋ refresh shop_snapshot from shop_development (pg_dump | pg_restore)  ████░░░░ 12 MB of 40 MB  ·  1m 02s"];
    const { lines } = layoutFrame({ ...frame, busy, prompt: null, width: 72 }, 30);

    expect(lines.slice(-2)).toEqual([
      "⠋ refresh shop_snapshot from shop_development (pg_dump | pg_restore)",
      "████░░░░ 12 MB of 40 MB · 1m 02s",
    ]);
  });

  it("gives the detail panel's room to the tree when there are too few rows for both", () => {
    const tall = layoutFrame(frame, 30).lines;
    const short = layoutFrame(frame, 18).lines;

    expect(tall.join("\n")).toContain("Worktree");
    expect(short.join("\n")).not.toContain("Worktree");
    expect(short.join("\n")).toContain(" shop_dev_feature_add_sale  ·  branch");
    expect(short.filter((line) => /^[❯ ] [⌂ ] row/.test(line)).length).toBeGreaterThanOrEqual(3);
  });

  const keysAt = (width: number, offers?: Frame["offers"]): string | undefined =>
    layoutFrame({ ...frame, offers, width }, 30).lines.find((line) => line.includes("[q] quit"));

  it("keeps the keys on one line, dropping what the help page also lists before quit", () => {
    expect(keysAt(92)).toBe(" [↑↓] select   [enter] what you can do   [/] find   [ctrl+r] reload   [?] help   [q] quit");
    expect(keysAt(80)).toBe(" [↑↓] select   [enter] what you can do   [/] find   [?] help   [q] quit");
    expect(keysAt(70)).toBe(" [↑↓] select   [enter] what you can do   [?] help   [q] quit");
    expect(keysAt(50)).toBe(" [enter] what you can do   [?] help   [q] quit");
    expect(keysAt(30)).toBe(" [?] help   [q] quit");
  });

  it("offers a newer version and the missing tools there, which go before enter does", () => {
    const offers: Frame["offers"] = [
      ["i", "install pg 18 tools"],
      ["v", "update to 0.4.0"],
    ];

    expect(keysAt(130, offers)).toMatch(/^ \[↑↓\] select .* {3}\[q\] quit {3}\[i\] install pg 18 tools {3}\[v\] update to 0\.4\.0$/);
    expect(keysAt(96, offers)).toBe(" [enter] what you can do   [?] help   [q] quit   [i] install pg 18 tools   [v] update to 0.4.0");
    expect(keysAt(80, offers)).toBe(" [enter] what you can do   [?] help   [q] quit   [i] install pg 18 tools");
    expect(keysAt(50, offers)).toBe(" [enter] what you can do   [?] help   [q] quit");
  });

  it("folds an error that is longer than a line, and not one that just fits", () => {
    const words = (length: number): string => "word ".repeat(length / 5).slice(0, -1);
    const tail = (text: string): string[] => layoutFrame({ ...frame, prompt: { kind: "status", text, tone: "error" } }, 30).lines.slice(-2);

    // One less than the terminal's 40, which the last column leaves free.
    expect(tail(words(40))).toEqual(["", words(40)]);
    expect(tail(words(45))).toEqual([words(40), "word"]);
  });

  it("says how to end the typing on the same line where that fits", () => {
    const last = (value: string, width: number): string | undefined =>
      layoutFrame({ ...frame, prompt: { kind: "input", label: "Name", value }, width }, 30).lines.at(-1);

    const all = "? Name: abc   enter save  ctrl+u clear  esc cancel";

    expect(last("abc", all.length + 1)).toBe(all);
    expect(last("abc", all.length)).toBe("enter save  ctrl+u clear  esc cancel");
  });

  it("says what ends the typing where that is not saving", () => {
    const prompt = { help: "esc back", kind: "input" as const, label: "Find", value: "abc" };

    expect(layoutFrame({ ...frame, prompt }, 30).lines.at(-1)).toBe("? Find: abc   esc back");
  });

  it("says which row of how many it is only when there are more than fit", () => {
    const wide = { ...frame, prompt: null, width: 100 };

    const first = (rows: number, height: number): string => {
      const { lines } = layoutFrame({ ...wide, rows: wide.rows.slice(0, rows) }, height);

      expect(lines).toHaveLength(height);

      return lines[0].replace(/^.*MB/, "");
    };

    expect([first(12, 29), first(12, 28), first(11, 28)]).toEqual(["", "  (6/12)", ""]);
  });

  it("keeps the end of a long typed value in view, with its help on the next line", () => {
    const { lines } = layoutFrame({ ...frame, prompt: { kind: "input", label: "Checkpoint name", value: `${"a".repeat(30)}-end` } }, 30);

    expect(lines.slice(-2)).toEqual([`? Checkpoint name: …${"a".repeat(14)}-end `, "enter save  ctrl+u clear  esc cancel"]);
  });

  it("shows the start of a long typed value once the cursor is moved there", () => {
    const prompt = { cursor: 0, kind: "input" as const, label: "Checkpoint name", value: `start-${"a".repeat(30)}` };

    expect(layoutFrame({ ...frame, prompt }, 30).lines.at(-2)).toBe(`? Checkpoint name: start-${"a".repeat(13)}…`);
  });
});

describe("helpLines", () => {
  it("lists the view's keys and stays within the terminal's width", () => {
    const wide = helpLines(false, 100);

    expect(wide).toContain(" ctrl+r     read the databases again");
    expect(wide).toContain(" q          quit (ctrl+c also while an action runs)");
    expect(wide.at(-1)).toBe(" Press any key to go back.");
    // Narrow: a description goes on under itself instead of being cut.
    expect(helpLines(false, 40)).toEqual(expect.arrayContaining([" q          quit (ctrl+c also while an", "            action runs)"]));
    expect(Math.max(...helpLines(false, 40).map((line) => line.length))).toBeLessThanOrEqual(39);
    expect(helpLines(false, 40).length).toBeLessThanOrEqual(24);
  });
});

describe("detailLines", () => {
  const input = { env: null, home: "/code", now: Date.parse("2026-12-15T12:00:00Z"), url: "postgres://me:pw@localhost:5432/x" };

  const text = (db: ListedRow, env: Parameters<typeof detailLines>[2]["env"] = null): string[] =>
    detailLines(db, dbs, { ...input, env }).map(({ label, value }) => `${label}|${value}`);

  it("shows a branch database's full connection string, worktree, env file, origin and checkpoints", () => {
    expect(text(byName("shop_dev_feature"), { file: ".env.local", key: "DATABASE_URL", state: "here" })).toEqual([
      "|shop_dev_feature  ·  branch",
      "About|—",
      "URL|postgres://me:pw@localhost:5432/x",
      "Worktree|~/feature  (feature)",
      "Env file|.env.local  ✓ points here",
      "Origin|copied from the base",
      "Size|1 B",
      "Migrations|—",
      "Checkpoints|before",
    ]);
  });

  it("keeps every label in place for every kind of row, with a dash where there is no value", () => {
    const labels = (db: ListedRow): string[] => detailLines(db, dbs, input).map((line) => line.label);

    for (const db of dbs.filter(isListed)) {
      expect(labels(db)).toEqual(["", ...DETAIL_LABELS]);
    }
  });

  it("shows a worktree without a database on the same labels: nothing while undecided, the base once chosen", () => {
    expect(text(undecidedRow)).toEqual([
      "|new  ·  worktree without a database",
      "About|—",
      "URL|—",
      "Worktree|~/new  (new)",
      "Env file|—",
      "Origin|not chosen yet: a database of its own, or the base",
      "Size|—",
      "Migrations|—",
      "Checkpoints|—",
    ]);

    expect(text(sharingRow, { file: ".env.local", key: "DATABASE_URL", state: "here" }).slice(0, 6)).toEqual([
      "|new  ·  worktree on the shared base",
      "About|—",
      "URL|postgres://me:pw@localhost:5432/x",
      "Worktree|~/new  (new)",
      "Env file|.env.local  ✓ points to the base",
      "Origin|works on shop_development, shared with the main checkout",
    ]);
  });

  it("says what a branch is about, and where that comes from", () => {
    const line = (patch: Partial<ListedRow>): string => text({ ...byName("shop_dev_feature"), ...patch })[1];
    const said = "Add a sale";

    expect(line({ about: { number: null, source: "description", text: said } })).toBe("About|Add a sale");
    expect(line({ about: { number: "#12", source: "pull_request", text: said } })).toBe("About|Add a sale  (merged as #12)");
    expect(line({ about: { number: null, source: "commit", text: said } })).toBe("About|Add a sale  (its first commit)");
    expect(line({ about: { number: null, source: "migration", text: said } })).toBe("About|Add a sale  (its newest migration)");

    expect(line({ about: { number: null, source: "commit", text: "Add\u001B[2J" } })).toBe(
      String.raw`About|Add\x1b[2J  (its first commit)`
    );

    expect(line({ idle: true })).toBe("About|no unmerged commits, and no description");
  });

  it("says when the env file points elsewhere, and calls out pins, orphans and dropped sources", () => {
    expect(text(byName("shop_dev_feature"), { file: ".envrc", key: "DATABASE_URL", state: "elsewhere" })).toContain(
      "Env file|.envrc  ✗ points at another database (`write env file` fixes that)"
    );

    expect(text(byName("shop_dev_pinned"))[0]).toBe("|shop_dev_pinned  ·  branch  ·  🔒 protected");
    expect(text(byName("shop_dev_old"))).toContain("Worktree|none: its worktree is gone (orphan)");
    expect(text(byName("shop_dev_theirs"))).toContain("Worktree|none here: made for a worktree of another clone: ~/x");
    expect(text(byName("ckpt_shop_dev_gone_x"))).toContain("Origin|saved from shop_dev_gone (dropped)");
    const unused: ListedRow = { ...byName("shop_dev_feature"), from: null, path: null, sizeBytes: null };

    expect(text(unused)).toEqual(expect.arrayContaining(["Worktree|none: feature is not checked out", "Origin|unknown", "Size|not found"]));
    expect(text({ ...unused, branch: null, path: "/code/detached" })).toContain("Worktree|~/detached");
    expect(text({ ...unused, branch: null })).toContain("Worktree|—");
  });
});

describe("touchedBy", () => {
  const touched = (id: Parameters<typeof touchedBy>[0], name: string): string[] => touchedBy(id, byName(name), dbs, provisioned, naming);

  it("names the databases an action holds, so only actions on those wait while it runs", () => {
    expect(touched("restore", "shop_development_bak_20261213120000")).toEqual([
      "shop_development_bak_20261213120000",
      "shop_development",
      "shop_snapshot",
    ]);

    expect(touched("restore", "ckpt_shop_dev_feature_before")).toEqual(["ckpt_shop_dev_feature_before", "shop_dev_feature"]);
    expect(touched("drop", "shop_dev_feature")).toEqual(["shop_dev_feature", "ckpt_shop_dev_feature_before"]);
    expect(touched("reset", "shop_dev_feature")).toEqual(["shop_dev_feature", "shop_snapshot"]);
    expect(touched("promote", "shop_dev_feature")).toEqual(["shop_dev_feature", "shop_development", "shop_snapshot"]);

    for (const action of ["diff", "merge", "sync"] as const) {
      expect(touched(action, "shop_dev_feature")).toEqual(["shop_dev_feature", "shop_development"]);
    }

    expect(touched("checkpoint", "shop_dev_old")).toEqual(["shop_dev_old"]);
  });

  it("holds a worktree's row by its own name, since the database it gets does not exist yet", () => {
    expect(touchedBy("new", undecidedRow, dbs, provisioned, naming)).toEqual(["worktree:/code/new", "shop_snapshot"]);
    expect(touchedBy("use-base", undecidedRow, dbs, provisioned, naming)).toEqual(["worktree:/code/new"]);
    expect(touchedBy("new", byName("shop_dev_feature"), dbs, fresh, naming)).toEqual(["shop_dev_new", "shop_snapshot"]);
    expect(touchedBy("new", byName("shop_dev_feature"), dbs, { ...fresh, currentDb: null }, naming)).toEqual(["shop_snapshot"]);
  });

  it("holds this worktree's own row while a clone fills it, so it can't be put on the base meanwhile", () => {
    const here: TreeDb = { ...undecidedRow, current: true };
    const all = [...dbs, here];

    expect(touchedBy("fork", byName("shop_dev_feature"), all, fresh, naming)).toEqual(["shop_dev_feature", "shop_dev_new", here.name]);
    expect(touchedBy("new", byName("shop_dev_feature"), all, fresh, naming)).toEqual(["shop_dev_new", here.name, "shop_snapshot"]);
  });

  it("never holds anything for copy or the env file", () => {
    expect(touched("copy", "shop_dev_feature")).toEqual([]);
    expect(touched("env", "shop_dev_feature")).toEqual([]);
  });
});

describe("defaultCheckpointName", () => {
  it("prefills the local date and time, to the minute", () => {
    expect(defaultCheckpointName(new Date(2026, 11, 5, 9, 7))).toBe("2026-12-05-0907");
  });
});

describe("toolsIssueText", () => {
  it("names the missing major and the fix", () => {
    const issue = { install: "brew install postgresql@16", found: "only 14, 15 found", message: "", serverMajor: 16 };

    expect(toolsIssueText(issue)).toBe(
      "Postgres 16 client tools missing (only 14, 15 found) — backup and promote can't run. Press i to install them with Homebrew."
    );

    expect(toolsIssueText({ ...issue, install: null, found: "none found" })).toBe(
      "Postgres 16 client tools missing (none found) — backup and promote can't run. Install them, or set BRANCHKIT_PG_DIR."
    );
  });
});

describe("updatePage", () => {
  const release = (count: number) => ({
    changes: [
      { version: "0.4.0", date: null, breaking: [], sections: { Features: Array.from({ length: count }, (_, at) => `change ${at}`) } },
    ],
    version: "0.4.0",
  });

  it("shows all of it when that fits", () => {
    expect(updatePage(release(2), "0.3.1", false, 80, 8, 0)).toEqual({
      fits: 4,
      lines: [
        " Branchkit 0.4.0  (you have 0.3.1)",
        " ",
        " 0.4.0",
        "   New (2)",
        "   - change 0",
        "   - change 1",
        " ",
        " ? Install it now? [y/N]",
      ],
      top: 0,
    });
  });

  it("scrolls what doesn't fit, with the title and the question in view", () => {
    const at = (top: number) => updatePage(release(30), "0.3.1", false, 80, 10, top);

    expect(at(0).lines).toEqual([
      " Branchkit 0.4.0  (you have 0.3.1)",
      " ",
      " 0.4.0",
      "   New (30)",
      "   - change 0",
      "   - change 1",
      "   - change 2",
      " ",
      " [↑↓] scroll   lines 1 to 5 of 32",
      " ? Install it now? [y/N]",
    ]);

    // Past the end it stops at the last line.
    const { lines, top } = at(Number.POSITIVE_INFINITY);

    expect({ last: lines.at(-4), place: lines.at(-2), top }).toEqual({
      last: "   - change 29",
      place: " [↑↓] scroll   lines 28 to 32 of 32",
      top: 27,
    });

    expect(at(-1).top).toBe(0);
  });

  it.each([80, 50, 26])("leaves nothing out of reach at %i columns", (width) => {
    const words = Array.from({ length: 90 }, (_, at) => `word${at}`);
    const long = { changes: [{ version: "0.4.0", date: "2026-12-26", breaking: [words.join(" ")], sections: {} }], version: "0.4.0" };
    const seen = new Set<string>();
    let place = updatePage(long, "0.3.1", true, width, 12, 0);

    for (;;) {
      const text = stripVTControlCharacters(place.lines.join("\n"));

      expect(place.lines).toHaveLength(12);
      expect(text).toContain("Install it now? [y/N]");

      for (const word of text.match(/word\d+/g) ?? []) {
        seen.add(word);
      }

      const next = updatePage(long, "0.3.1", true, width, 12, scrolledTo({ name: "down" }, place) as number);

      if (next.top === place.top) {
        break;
      }

      place = next;
    }

    expect(seen.size).toBe(words.length);
  });
});

describe("scrolledTo", () => {
  it("moves a line or a page, and leaves the other keys alone", () => {
    const to = (name?: string) => scrolledTo({ name }, { fits: 5, top: 10 });

    expect(["down", "j", "up", "k"].map(to)).toEqual([11, 11, 9, 9]);
    expect(["pagedown", "space", "pageup"].map(to)).toEqual([14, 14, 6]);
    expect(["home", "end"].map(to)).toEqual([0, Number.POSITIVE_INFINITY]);
    expect(["y", "n", "escape", "return", undefined].map(to)).toEqual([null, null, null, null, null]);
  });
});

describe("planLines", () => {
  const view = {
    body: Array.from({ length: 30 }, (_, index) => `  table_${index}  1  -  -`),
    notes: ["Data: 30 tables differ · 4 base rows will be lost"],
    prompt: {
      kind: "confirm" as const,
      question: "This REPLACES shop_development with a copy of shop_dev_feature.",
    },
  };

  it("keeps what is lost and the question on screen, however many tables differ", () => {
    const lines = planLines(view, false, 100, 10);

    expect(lines).toHaveLength(10);

    expect(lines.slice(-4)).toEqual([
      " …",
      " ",
      " Data: 30 tables differ · 4 base rows will be lost",
      " ? This REPLACES shop_development with a copy of shop_dev_feature. [y/N]",
    ]);
  });

  it("cuts notes that are taller than the screen, never the question", () => {
    const notes = [`not counted: rows of ${Array.from({ length: 80 }, (_, index) => `some_table_${index}`).join(", ")}`];

    for (const height of [24, 10, 3, 1]) {
      const lines = planLines({ ...view, notes }, false, 80, height);

      expect(lines.length).toBeLessThanOrEqual(height);
      expect(lines.at(-1)).toContain("[y/N]");
    }

    expect(planLines({ ...view, notes }, false, 80, 10).at(-2)).toBe(" …");
  });

  it("asks nothing while there is no question", () => {
    const prompt = { kind: "status" as const, text: "Press Esc to cancel.", tone: "info" as const };

    expect(planLines({ body: ["Comparing…"], notes: [], prompt }, false, 100, 10)).toEqual([" Comparing…", " ", " Press Esc to cancel."]);
  });
});
