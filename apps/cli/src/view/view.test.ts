import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { describe, expect, it } from "vitest";

import { editField, type Field } from "../field";
import { applyEvent, busyLines, failureText, progressBar, startActivity } from "../output/activity";
import { buildTree, type TreeDb } from "../project-tree";
import type { Key } from "../terminal";
import { actionsFor, canProvisionHere, confirmationFor, defaultCheckpointName, type Scope, touchedBy } from "./actions";
import { DETAIL_HEIGHT, DETAIL_LABELS, detailLines } from "./details";
import { emptyHint, foldActions, type Frame, helpLines, layoutFrame, promoteLines, toolsIssueText, updateLines } from "./frame";

const naming = defaultNamingForBase("shop_development");
const meta = (fields: Record<string, string> = {}) => fields;

const dbs: TreeDb[] = buildTree({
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
const byName = (name: string): TreeDb => dbs.find((db) => db.name === name) as TreeDb;
/** The row of the worktree at /code/new, which has no database: undecided, or on the shared base. */
const undecidedRow = byName("worktree:/code/new");
const sharingRow: TreeDb = { ...undecidedRow, usesBase: true };
const keys = (db: TreeDb, scope: Scope): string =>
  actionsFor(db, dbs, scope)
    .map((action) => `${action.key}:${action.id}`)
    .join(" ");

const fresh: Scope = { branchWithoutDb: null, currentDb: "shop_dev_new" };
const provisioned: Scope = { branchWithoutDb: null, currentDb: "shop_dev_feature" };
const primary: Scope = { branchWithoutDb: null, currentDb: "shop_development" };
/** The primary checkout, on another branch than the main one. */
const primaryBranch: Scope = { branchWithoutDb: "feat/x", currentDb: "shop_development" };

describe("actionsFor", () => {
  it("offers copy and back up on base, and nothing that would drop it", () => {
    expect(keys(byName("shop_development"), provisioned)).toBe("c:copy b:backup");
  });

  it("offers only refresh on the snapshot, restore and drop on a backup", () => {
    expect(keys(byName("shop_snapshot"), provisioned)).toBe("r:refresh");
    expect(keys(byName("shop_development_bak_20261213120000"), provisioned)).toBe("r:restore d:drop");
  });

  it("offers roll back only on a checkpoint whose database still exists", () => {
    expect(keys(byName("ckpt_shop_dev_feature_before"), provisioned)).toBe("r:restore d:drop");
    expect(keys(byName("ckpt_shop_dev_gone_x"), provisioned)).toBe("d:drop");
  });

  it("offers the env file and reset only for a branch database with a worktree", () => {
    expect(keys(byName("shop_dev_feature"), provisioned)).toBe("enter:diff c:copy e:env s:checkpoint r:reset b:promote p:pin d:drop");
    expect(keys(byName("shop_dev_old"), provisioned)).toBe("enter:diff c:copy s:checkpoint p:pin d:drop");
  });

  it("labels the pin key by the database's state", () => {
    expect(actionsFor(byName("shop_dev_pinned"), dbs, provisioned).find((a) => a.id === "pin")?.label).toBe("unpin");
  });

  it("offers new and fork only to a linked worktree that has no database yet", () => {
    expect(canProvisionHere(dbs, fresh)).toBe(true);
    expect(keys(byName("shop_dev_feature"), fresh)).toBe(
      "enter:diff c:copy e:env s:checkpoint f:fork r:reset b:promote p:pin d:drop n:new"
    );
    expect(keys(byName("shop_development"), fresh)).toBe("c:copy b:backup n:new");
    expect(canProvisionHere(dbs, provisioned)).toBe(false);
    expect(canProvisionHere(dbs, primary)).toBe(false);
    expect(canProvisionHere(dbs, { branchWithoutDb: null, currentDb: null })).toBe(false);
  });

  it("offers them to a branch in the primary checkout too, by its name", () => {
    expect(canProvisionHere(dbs, primaryBranch)).toBe(true);
    const labels = (db: TreeDb): string[] => actionsFor(db, dbs, primaryBranch).map((action) => action.label);
    expect(labels(byName("shop_development"))).toEqual(["copy URL", "back up", "new database for feat/x"]);
    expect(labels(byName("shop_dev_feature"))).toContain("fork for feat/x");
  });

  it("offers a worktree without a database its own two choices, whichever worktree the view was opened in", () => {
    for (const scope of [fresh, provisioned, primary]) {
      expect(keys(undecidedRow, scope)).toBe("n:new u:use-base");
      expect(keys(sharingRow, scope)).toBe("c:copy e:env n:new");
    }
    expect(actionsFor(undecidedRow, dbs, fresh).map((action) => action.label)).toEqual(["give it its own database", "use the shared base"]);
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
    expect(confirmationFor("reset", byName("shop_dev_feature"), dbs, naming.baseDbName)).toContain("fresh clone");
    expect(confirmationFor("restore", byName("shop_development_bak_20261213120000"), dbs, naming.baseDbName)).toContain(
      "over shop_development"
    );
    expect(confirmationFor("restore", byName("ckpt_shop_dev_feature_before"), dbs, naming.baseDbName)).toContain(
      'Roll shop_dev_feature back to checkpoint "before"'
    );
  });

  it("asks nothing for actions that lose no data", () => {
    for (const id of ["copy", "env", "checkpoint", "fork", "new", "pin", "refresh", "backup"] as const) {
      expect(confirmationFor(id, byName("shop_dev_feature"), dbs, naming.baseDbName)).toBeNull();
    }
  });
});

describe("layoutFrame", () => {
  const frame = (selected: number, top = 0): Frame => ({
    actions: [
      { id: "copy", key: "c", label: "copy URL" },
      { id: "drop", key: "d", label: "drop", locked: true },
    ],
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
    const none = buildTree({
      catalog: [{ meta: {}, name: "shop_development", sizeBytes: 1 }],
      checkpoints: [],
      currentDb: "shop_development",
      naming,
      worktrees: [{ branch: "main", isMain: true, path: "/code/shop" }],
    });
    const withWorktree = buildTree({
      catalog: [{ meta: {}, name: "shop_development", sizeBytes: 1 }],
      checkpoints: [],
      currentDb: "shop_development",
      naming,
      worktrees: [
        { branch: "main", isMain: true, path: "/code/shop" },
        { branch: "checkout", isMain: false, path: "/code/pay" },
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
      "Press n to give feat/x its own, or run `branchkit new`.",
    ]);
    expect(emptyHint(withWorktree, primary)).toEqual([
      "No branch databases yet.",
      "Select a worktree and press n, or run `branchkit new` in it.",
    ]);

    const two = { ...frame(0), empty: emptyHint(withWorktree, primary), rows: ["row 0", "row 1"] };
    const roomy = layoutFrame(two, 40).lines;
    expect(roomy.slice(3, 9)).toEqual([
      "❯   row 0",
      "  ⌂ row 1",
      "",
      "    No branch databases yet.",
      "    Select a worktree and press n, or run `branchkit new`",
      "    in it.",
    ]);
    // A short terminal keeps its rows and its panel title: the hint is the first to go.
    const tight = layoutFrame(two, 14).lines;
    expect(tight.join("\n")).not.toContain("No branch databases yet.");
    expect(tight).toHaveLength(roomy.length - 4 - (DETAIL_HEIGHT - 1));
    // Nor does it ever take a row's place.
    const full = layoutFrame({ ...two, rows: frame(0).rows }, 28).lines;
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
    expect(tail({ busy: [refresh] }).slice(-2)).toEqual([refresh, "Drop it? [y/N]"]);
    // Every extra status line comes out of the tree's room, so the frame never outgrows the screen.
    expect(layoutFrame({ ...frame(1), busy: [refresh, checkpoint] }, 22).lines).toHaveLength(22);
  });

  it("marks the selection and puts the detail panel, the actions and the prompt under the tree", () => {
    const { lines } = layoutFrame(frame(1), 40);

    // The cursor and the worktree you are in each have their own gutter column, here on the same row.
    expect(lines.slice(0, 5)).toEqual(["shop", "", "    DATABASE", "    row 0", "❯ ⌂ row 1"]);
    expect(layoutFrame(frame(2), 40).lines.slice(4, 6)).toEqual(["  ⌂ row 1", "❯   row 2"]);
    expect(lines.slice(13, 16)).toEqual(["─".repeat(59), " shop_dev_x", " URL  postgres://me:pw@localhost/shop_dev_x"]);
    // The panel keeps its height whatever the row shows, so the tree never jumps.
    expect(lines.at(-5)).toBe("─".repeat(59));
    expect(lines).toHaveLength(3 + 10 + 2 + DETAIL_HEIGHT + 4);
    // Keys read as keycaps; off a colour terminal, as [k].
    expect(lines.at(-4)).toBe(" ACTIONS  [c] copy URL  [d] drop");
    expect(lines.at(-3)).toBe(" MOVE     [↑↓] select  [ctrl+r] reload  [?] help  [q] quit");
    expect(lines.at(-2)).toBe("");
    expect(lines.at(-1)).toBe("Drop it? [y/N]");
  });

  it("scrolls only as far as it takes to keep the selection in view", () => {
    // 4 tree rows fit above the panel.
    const height = 4 + 9 + DETAIL_HEIGHT;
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
  const actions = ["copy URL", "write to env file", "save checkpoint", "reset", "pin", "drop"].map((label) => ({
    id: "copy" as const,
    key: label[0],
    label,
  }));
  const frame: Frame = {
    actions,
    busy: [],
    color: false,
    columns: "DATABASE",
    details: [
      { label: "", value: "shop_dev_feature_checkout  ·  branch" },
      { label: "URL", value: "postgres://me:secret@localhost:5432/shop_dev_feature_checkout" },
      { label: "Worktree", value: "~/.cursor/worktrees/shop/feature-checkout  (feature/checkout)" },
    ],
    header: ["shop", "localhost:5432", "PostgreSQL 18", "6 databases, 3 checkpoints", "84.1 MB"],
    here: 0,
    prompt: { kind: "confirm", question: "Replace shop_dev_feature_checkout with a fresh clone of the snapshot? Its data is lost." },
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

  it("folds the shortcuts and the question instead of cutting them", () => {
    const { lines } = layoutFrame(frame, 30);
    const text = lines.join("\n");

    expect(text).toContain(
      " ACTIONS  [c] copy URL\n          [w] write to env file\n          [s] save checkpoint\n          [r] reset  [p] pin  [d] drop"
    );
    expect(lines.at(-1)).toBe("is lost. [y/N]");
    // The row position survives a header that is cut.
    expect(lines[0]).toBe("shop · localhost:5432  (6/12)");
    // A long value keeps its start and its end.
    expect(text).toMatch(/URL {7}postgres:\/\/me…ature_checkout\n/);
  });

  it("sets the header closer, then drops whole facts that do not fit, and keeps the position", () => {
    const head = (width: number) => layoutFrame({ ...frame, width }, 24).lines[0];

    expect(head(93)).toBe("shop  ·  localhost:5432  ·  PostgreSQL 18  ·  6 databases, 3 checkpoints  ·  84.1 MB  (6/12)");
    // No "3 checkpoint" that reads as a typo: a fact stays whole or goes.
    expect(head(80)).toBe("shop · localhost:5432 · PostgreSQL 18 · 6 databases, 3 checkpoints  (6/12)");
    expect(head(60)).toBe("shop · localhost:5432 · PostgreSQL 18  (6/12)");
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

  it("keeps as many shortcut lines as the fullest row needs, so the panel stays put", () => {
    const one = [actions[0]];
    const reserved = layoutFrame({ ...frame, actionRows: foldActions(actions, 40).length, actions: one }, 30).lines;

    expect(foldActions(actions, 40).map((row) => row.length)).toEqual([1, 1, 1, 3]);
    expect(reserved).toHaveLength(layoutFrame(frame, 30).lines.length);
    expect(reserved.indexOf(" ACTIONS  [c] copy URL")).toBe(layoutFrame(frame, 30).lines.indexOf(" ACTIONS  [c] copy URL"));
    // Without the reserved lines the tree takes them, and everything under it moves down.
    expect(layoutFrame({ ...frame, actions: one }, 30).lines.indexOf(" ACTIONS  [c] copy URL")).toBeGreaterThan(
      reserved.indexOf(" ACTIONS  [c] copy URL")
    );
  });

  it("gives the detail panel's room to the tree when there are too few rows for both", () => {
    const tall = layoutFrame(frame, 30).lines;
    const short = layoutFrame(frame, 18).lines;

    expect(tall.join("\n")).toContain("Worktree");
    expect(short.join("\n")).not.toContain("Worktree");
    expect(short.join("\n")).toContain(" shop_dev_feature_checkout  ·  branch");
    expect(short.filter((line) => /^[❯ ] [⌂ ] row/.test(line)).length).toBeGreaterThanOrEqual(3);
  });

  it("keeps the view's own keys on one line, dropping what the help page also lists before quit", () => {
    const move = (width: number): string | undefined => layoutFrame({ ...frame, width }, 30).lines.find((line) => line.startsWith(" MOVE"));

    expect(move(60)).toBe(" MOVE     [↑↓] select  [ctrl+r] reload  [?] help  [q] quit");
    expect(move(58)).toBe(" MOVE     [↑↓] select  [?] help  [q] quit");
    expect(move(40)).toBe(" MOVE     [?] help  [q] quit");
    expect(move(30)).toBe(" MOVE     [?] help  [q] quit");
  });

  it("keeps the end of a long typed value in view, with its help on the next line", () => {
    const { lines } = layoutFrame({ ...frame, prompt: { kind: "input", label: "Checkpoint name", value: `${"a".repeat(30)}-end` } }, 30);

    expect(lines.slice(-2)).toEqual([`Checkpoint name: …${"a".repeat(16)}-end `, "enter save  ctrl+u clear  esc cancel"]);
  });

  it("shows the start of a long typed value once the cursor is moved there", () => {
    const prompt = { cursor: 0, kind: "input" as const, label: "Checkpoint name", value: `start-${"a".repeat(30)}` };

    expect(layoutFrame({ ...frame, prompt }, 30).lines.at(-2)).toBe(`Checkpoint name: start-${"a".repeat(15)}…`);
  });
});

describe("helpLines", () => {
  it("lists the view's keys and stays within the terminal's width", () => {
    const wide = helpLines(false, 100);

    expect(wide).toContain(" ctrl+r     reload: read the databases again");
    expect(wide).toContain(" q          quit (ctrl+c also while an action runs)");
    expect(wide.at(-1)).toBe(" Press any key to go back.");
    // Narrow: a description goes on under itself instead of being cut.
    expect(helpLines(false, 40)).toEqual(expect.arrayContaining([" ctrl+r     reload: read the databases", "            again"]));
    expect(Math.max(...helpLines(false, 40).map((line) => line.length))).toBeLessThanOrEqual(39);
    expect(helpLines(false, 40).length).toBeLessThanOrEqual(24);
  });
});

describe("editField", () => {
  const press = (field: Field, ...pressed: Key[]): Field => pressed.reduce(editField, field);
  const char = (sequence: string): Key => ({ name: sequence, sequence });

  it("types and deletes where the cursor is", () => {
    const moved = press({ cursor: 4, value: "shpo" }, { name: "left" }, { name: "left" });

    expect(moved).toEqual({ cursor: 2, value: "shpo" });
    expect(press(moved, { name: "delete" }, { name: "right" }, char("p"))).toEqual({ cursor: 4, value: "shop" });
    expect(press(moved, { name: "backspace" }, char("H"))).toEqual({ cursor: 2, value: "sHpo" });
  });

  it("jumps to either end, stops at them, and clears on ctrl+u", () => {
    const field = { cursor: 2, value: "shop" };

    expect(press(field, { name: "home" }, { name: "left" }, { name: "backspace" })).toEqual({ cursor: 0, value: "shop" });
    expect(press(field, { ctrl: true, name: "e" }, { name: "right" }, { name: "delete" })).toEqual({ cursor: 4, value: "shop" });
    expect(press(field, { ctrl: true, name: "a" })).toEqual({ cursor: 0, value: "shop" });
    expect(press(field, { ctrl: true, name: "u" })).toEqual({ cursor: 0, value: "" });
    // An arrow's escape sequence, or any other control key, types nothing.
    expect(press(field, { name: "up", sequence: "\u001B[A" }, { ctrl: true, name: "x", sequence: "\u0018" })).toEqual(field);
  });
});

describe("detailLines", () => {
  const input = { env: null, home: "/code", now: Date.parse("2026-12-15T12:00:00Z"), url: "postgres://me:pw@localhost:5432/x" };
  const text = (db: TreeDb, env: Parameters<typeof detailLines>[2]["env"] = null): string[] =>
    detailLines(db, dbs, { ...input, env }).map(({ label, value }) => `${label}|${value}`);

  it("shows a branch database's full connection string, worktree, env file, origin and checkpoints", () => {
    expect(text(byName("shop_dev_feature"), { file: ".env.local", key: "DATABASE_URL", state: "here" })).toEqual([
      "|shop_dev_feature  ·  branch",
      "URL|postgres://me:pw@localhost:5432/x",
      "Worktree|~/feature  (feature)",
      "Env file|.env.local  ✓ points here",
      "Origin|cloned from shop_snapshot",
      "Size|1 B",
      "Migrations|—",
      "Checkpoints|before",
    ]);
  });

  it("keeps every label in place for every kind of row, with a dash where there is no value", () => {
    const labels = (db: TreeDb): string[] => detailLines(db, dbs, input).map((line) => line.label);
    for (const db of dbs) {
      expect(labels(db)).toEqual(["", ...DETAIL_LABELS]);
    }
    expect(text(byName("shop_snapshot"))).toEqual([
      "|shop_snapshot  ·  snapshot",
      "URL|—",
      "Worktree|—",
      "Env file|—",
      "Origin|copy of base, cloned by new · refreshed 2h ago",
      "Size|1 B",
      "Migrations|—",
      "Checkpoints|—",
    ]);
  });

  it("shows a worktree without a database on the same labels: nothing while undecided, the base once chosen", () => {
    expect(text(undecidedRow)).toEqual([
      "|new  ·  worktree without a database",
      "URL|—",
      "Worktree|~/new  (new)",
      "Env file|—",
      "Origin|not chosen yet: n for its own database, u for the base",
      "Size|—",
      "Migrations|—",
      "Checkpoints|—",
    ]);
    expect(text(sharingRow, { file: ".env.local", key: "DATABASE_URL", state: "here" }).slice(0, 5)).toEqual([
      "|new  ·  worktree on the shared base",
      "URL|postgres://me:pw@localhost:5432/x",
      "Worktree|~/new  (new)",
      "Env file|.env.local  ✓ points to the base",
      "Origin|works on shop_development, shared with the main checkout",
    ]);
  });

  it("says when the env file points elsewhere, and calls out pins, orphans and dropped sources", () => {
    expect(text(byName("shop_dev_feature"), { file: ".envrc", key: "DATABASE_URL", state: "elsewhere" })).toContain(
      "Env file|.envrc  ✗ points at another database (e fixes it)"
    );
    expect(text(byName("shop_dev_pinned"))[0]).toBe("|shop_dev_pinned  ·  branch  ·  pinned");
    expect(text(byName("shop_dev_old"))).toContain("Worktree|none: its worktree is gone (orphan)");
    expect(text(byName("shop_dev_theirs"))).toContain("Worktree|none here: made for a worktree of another clone: ~/x");
    expect(text(byName("ckpt_shop_dev_gone_x"))).toContain("Origin|saved from shop_dev_gone (dropped)");
  });
});

describe("activity", () => {
  const T0 = Date.parse("2026-12-15T12:00:00Z");

  it("puts the running step, the copy's progress bar and the elapsed time on its busy line", () => {
    const activity = startActivity("refresh from base: shop_snapshot", T0);
    applyEvent(activity, { data: "check base", step: "check", type: "step:start" });
    applyEvent(activity, { data: "check base", step: "check", type: "step:done" });
    applyEvent(activity, { data: "refresh shop_snapshot (pg_dump | pg_restore)", step: "refresh-snapshot", type: "step:start" });
    applyEvent(activity, { bytes: 50, data: "50 MB / ~200 MB (25%)", totalBytes: 200, type: "progress" });

    expect(busyLines([activity], T0 + 72_000)).toEqual([
      `⠋ refresh shop_snapshot (pg_dump | pg_restore)  ${"█".repeat(5)}${"░".repeat(15)} 50 MB / ~200 MB (25%)  ·  1m 12s`,
    ]);
  });

  it("shows a copy of unknown size without a bar, and keeps warnings", () => {
    const activity = startActivity("back up: shop_development", T0);
    applyEvent(activity, { data: "back up", step: "backup-base", type: "step:start" });
    applyEvent(activity, { bytes: 10, data: "10 MB copied", totalBytes: null, type: "progress" });
    expect(applyEvent(activity, { data: "detail", type: "log" })).toBe(false);
    applyEvent(activity, { data: "warning: collation mismatch", type: "log" });

    expect(busyLines([activity], T0 + 3000)).toEqual(["⠋ back up  10 MB copied  ·  3s  warning: collation mismatch"]);
  });

  it("never fills the bar before the copy is done, since the total is an estimate", () => {
    expect(progressBar(500, 200)).toBe(`${"█".repeat(19)}░`);
    expect(progressBar(0, 200)).toBe("░".repeat(20));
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
    expect(touched("diff", "shop_dev_feature")).toEqual(["shop_dev_feature", "shop_development"]);
    expect(touched("checkpoint", "shop_dev_old")).toEqual(["shop_dev_old"]);
  });

  it("holds a worktree's row by its own name, since the database it gets does not exist yet", () => {
    expect(touchedBy("new", undecidedRow, dbs, provisioned, naming)).toEqual(["worktree:/code/new", "shop_snapshot"]);
    expect(touchedBy("use-base", undecidedRow, dbs, provisioned, naming)).toEqual(["worktree:/code/new"]);
    expect(touchedBy("new", byName("shop_dev_feature"), dbs, fresh, naming)).toEqual(["shop_dev_new", "shop_snapshot"]);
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

describe("busyLines", () => {
  it("gives every parallel action its own line, oldest first", () => {
    const T0 = Date.parse("2026-12-15T12:00:00Z");
    const restore = startActivity("restore over base: shop_development_bak_1", T0);
    applyEvent(restore, { data: "back up shop_development", step: "backup", type: "step:start" });
    applyEvent(restore, { bytes: 1, data: "1 MB / ~4 MB (25%)", totalBytes: 4, type: "progress" });

    expect(busyLines([], T0)).toEqual([]);
    expect(busyLines([restore, startActivity("save checkpoint: shop_dev_x", T0 + 3000)], T0 + 5000)).toEqual([
      `⠋ back up shop_development  ${"█".repeat(5)}${"░".repeat(15)} 1 MB / ~4 MB (25%)  ·  5s`,
      "⠋ save checkpoint: shop_dev_x  ·  2s",
    ]);
  });

  it("caps the lines, counting the rest on the last", () => {
    const jobs = Array.from({ length: 6 }, (_, index) => startActivity(`pin: db${index}`, 0));

    expect(busyLines(jobs, 1000)).toEqual(["⠋ pin: db0  ·  1s", "⠋ pin: db1  ·  1s", "⠋ pin: db2  ·  1s", "  (+3 more running)"]);
  });
});

describe("defaultCheckpointName", () => {
  it("prefills the local date and time, to the minute", () => {
    expect(defaultCheckpointName(new Date(2026, 11, 5, 9, 7))).toBe("2026-12-05-0907");
  });
});

describe("failureText", () => {
  it("adds the pg tool's own reason to an exit-code error", () => {
    const activity = startActivity("refresh from base: shop_snapshot", 0);
    applyEvent(activity, { data: "pg_restore: creating TABLE public.t", type: "log" });
    applyEvent(activity, { data: "pg_restore: error: unsupported version (1.16) in file header", type: "log" });

    expect(failureText(new Error("pg_restore exited with code 1"), activity)).toBe(
      "error: pg_restore exited with code 1 — pg_restore: error: unsupported version (1.16) in file header"
    );
    expect(failureText(new Error("refusing: pinned"), activity)).toBe("error: refusing: pinned");
  });

  it("adds core's way back when a promote failed halfway", () => {
    const activity = startActivity("promote to base: shop_dev_feature", 0);
    applyEvent(activity, {
      data: 'restore from "shop_development_bak_20261223060457".',
      type: "error",
    });

    expect(failureText(new Error("connection lost"), activity)).toBe(
      'error: connection lost — restore from "shop_development_bak_20261223060457".'
    );
  });

  it("hints at matching tools when newer pg_restore trips an older server", () => {
    const activity = startActivity("refresh from base: shop_snapshot", 0);
    applyEvent(activity, {
      data: 'pg_restore: error: could not execute query: ERROR:  unrecognized configuration parameter "transaction_timeout"',
      type: "log",
    });

    expect(failureText(new Error("pg_restore exited with code 1"), activity)).toContain("install client tools of its major");
  });
});

describe("toolsIssueText", () => {
  it("names the missing major and the fix", () => {
    const issue = { install: "brew install postgresql@16", installed: [18, 19], message: "", serverMajor: 16 };

    expect(toolsIssueText(issue)).toBe(
      "Postgres 16 client tools missing (only 18, 19 installed) — refresh, backup and promote can't run. Press i to install them with Homebrew."
    );
    expect(toolsIssueText({ ...issue, install: null, installed: [] })).toBe(
      "Postgres 16 client tools missing (none installed) — refresh, backup and promote can't run. Install them, or set BRANCHKIT_PG_DIR."
    );
  });
});

describe("updateLines", () => {
  const release = { notes: Array.from({ length: 30 }, (_, index) => `- change ${index}`), version: "0.4.0" };

  it("keeps the question on screen, whatever the length of the notes", () => {
    const lines = updateLines(release, "0.3.1", false, 80, 10);
    expect(lines).toHaveLength(10);
    expect(lines[0]).toBe(" Branchkit 0.4.0  (you have 0.3.1)");
    expect(lines.at(-3)).toBe(" …");
    expect(lines.at(-1)).toBe(" Install it now? [y/N]");
    expect(updateLines({ notes: [], version: "0.4.0" }, "0.3.1", false, 80, 10).at(-1)).toBe(" Install it now? [y/N]");
  });
});

describe("promoteLines", () => {
  const view = {
    body: Array.from({ length: 30 }, (_, index) => `  table_${index}  1  -  -`),
    notes: ["Data: 30 tables differ · 4 base rows will be lost"],
    prompt: {
      kind: "confirm" as const,
      question: "This REPLACES shop_development with a copy of shop_dev_feature.",
    },
  };

  it("keeps what is lost and the question on screen, however many tables differ", () => {
    const lines = promoteLines(view, false, 100, 10);
    expect(lines).toHaveLength(10);
    expect(lines.slice(-4)).toEqual([
      " …",
      " ",
      " Data: 30 tables differ · 4 base rows will be lost",
      " This REPLACES shop_development with a copy of shop_dev_feature. [y/N]",
    ]);
  });

  it("cuts notes that are taller than the screen, never the question", () => {
    const notes = [`not counted: rows of ${Array.from({ length: 80 }, (_, index) => `some_table_${index}`).join(", ")}`];
    for (const height of [24, 10, 3, 1]) {
      const lines = promoteLines({ ...view, notes }, false, 80, height);
      expect(lines.length).toBeLessThanOrEqual(height);
      expect(lines.at(-1)).toContain("[y/N]");
    }
    expect(promoteLines({ ...view, notes }, false, 80, 10).at(-2)).toBe(" …");
  });

  it("asks nothing while there is no question", () => {
    const prompt = { kind: "status" as const, text: "Press Esc to cancel.", tone: "info" as const };
    expect(promoteLines({ body: ["Comparing…"], notes: [], prompt }, false, 100, 10)).toEqual([
      " Comparing…",
      " ",
      " Press Esc to cancel.",
    ]);
  });
});
