/**
 * What can happen between a question and its yes: another terminal replaces the database, protects it, or checks out another
 * branch in that folder. Whatever the command does then, it isn't about what was made or protected meanwhile. Against a real
 * Postgres of its own (testcontainers) and real git worktrees.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { useProject } from "./testing/project";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
const suite = major === null ? describe.skip : describe;
const own = "shop_dev_feature";

/** Every command that asks before it changes or drops a database, with what has to be there for it. */
const COMMANDS: Record<string, { argv: string[]; before?: string[][]; changes: string[] }> = {
  "checkpoint drop": { argv: ["checkpoint", "drop", "c"], before: [["checkpoint", "save", "c"]], changes: [] },
  "checkpoint restore": { argv: ["checkpoint", "restore", "c"], before: [["checkpoint", "save", "c"]], changes: [own] },
  merge: { argv: ["merge"], changes: ["shop", own] },
  promote: { argv: ["promote"], changes: ["shop", own] },
  prune: { argv: ["prune"], changes: [] },
  reset: { argv: ["reset"], changes: [own] },
  rm: { argv: ["rm"], changes: [own] },
  sync: { argv: ["sync"], changes: [own] },
  undo: { argv: ["undo"], before: [["merge", "--yes"]], changes: ["shop"] },
};

/** Those that ask about something else, or that have a test of their own for this. */
const OTHERS = new Set(["feedback", "init", "new", "run", "target", "uninstall", "update"]);

suite("what changes while a command asks", () => {
  const project = useProject(major as number);
  const { cli, dbNames, ok, sql } = project;
  let at = "";

  /** The databases that have the row which only the one made meanwhile has. */
  async function withMark(): Promise<string[]> {
    const found: string[] = [];

    for (const name of await dbNames()) {
      if ((await sql(name, "SELECT id FROM item WHERE id = 99").catch(() => [])).length > 0) {
        found.push(name);
      }
    }

    return found;
  }

  /** Runs `command`, and does `meanwhile` before the yes. */
  async function run(command: string, meanwhile: () => Promise<unknown>): Promise<{ asked: number; code: number; err: string }> {
    let asked = 0;

    const ran = await cli([...COMMANDS[command].argv, "--worktree", at], true, {
      confirm: async () => {
        asked += 1;

        if (asked === 1) {
          await meanwhile();
        }

        return true;
      },
    });

    return { asked, ...ran };
  }

  async function prepare(command: string): Promise<void> {
    at = project.feature;
    await sql(own, "INSERT INTO item VALUES (10)");
    await sql("shop", "INSERT INTO item VALUES (20)");

    for (const argv of COMMANDS[command].before ?? []) {
      await ok(...argv, "--worktree", at);
    }

    if (!(command === "prune")) {
      return;
    }

    project.git("worktree", "remove", "--force", project.feature);
    at = project.repo;
  }

  afterEach(() => {
    at = "";
  });

  it.each(Object.entries(COMMANDS).flatMap(([command, { changes }]) => changes.map((db) => [command, db] as const)))(
    "%s keeps a %s that was made meanwhile",
    { timeout: 60_000 },
    async (command, db) => {
      await prepare(command);
      const meta = db === own ? await project.editMeta(own) : null;

      const { asked, err } = await run(command, async () => {
        await sql("postgres", `DROP DATABASE "${db}" WITH (FORCE)`);
        await sql("postgres", `CREATE DATABASE "${db}"`);
        await sql(db, "CREATE TABLE item (id int PRIMARY KEY); INSERT INTO item VALUES (1), (2), (99)");

        if (meta) {
          await sql("postgres", `COMMENT ON DATABASE "${db}" IS '${JSON.stringify(meta)}'`);
        }
      });

      expect(asked).toBe(1);
      // Promote keeps the base that it replaces as a backup.
      expect(await withMark(), err).not.toEqual([]);
    }
  );

  it("prune leaves a database whose worktree came back meanwhile", async () => {
    await prepare("prune");
    await sql(own, "INSERT INTO item VALUES (99)");

    const { asked } = await run("prune", async () => {
      project.git("worktree", "add", "-q", project.feature, "feature");
      await ok("new", "--worktree", project.feature);
    });

    expect(asked).toBe(1);
    expect(await withMark()).toEqual([own]);
  });

  it.each(["checkpoint restore", "prune", "reset", "rm"])("%s leaves a database that was protected meanwhile", async (command) => {
    await prepare(command);
    await sql(own, "INSERT INTO item VALUES (99)");
    const { asked } = await run(command, () => ok("protect", own, "--worktree", project.repo));

    expect(asked).toBe(1);
    expect(await withMark()).toContain(own);
  });

  it.each(["checkpoint restore", "reset", "rm"])("%s leaves the database of a branch that was checked out meanwhile", async (command) => {
    await ok("new", "--worktree", project.hotfix);
    await sql("shop_dev_hotfix", "INSERT INTO item VALUES (99)");
    await prepare(command);

    const { asked } = await run(command, async () => {
      project.git("worktree", "remove", "--force", project.hotfix);
      project.git("-C", project.feature, "checkout", "-q", "hotfix");
    });

    expect(asked).toBe(1);
    expect(await withMark()).toEqual(["shop_dev_hotfix"]);
  });

  it("has every command that asks", () => {
    const dir = join(import.meta.dirname, "commands");
    const known = new Set([...Object.keys(COMMANDS).map((name) => name.split(" ")[0]), ...OTHERS]);

    const asking = readdirSync(dir, { encoding: "utf8", recursive: true })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .filter((file) => /\b(?:askAbout|choose|confirm|confirmed)\b[^\n(]*\(/.test(readFileSync(join(dir, file), "utf8")))
      .map((file) => file.split(sep)[0].replace(".ts", ""));

    expect(asking.filter((name) => !known.has(name))).toEqual([]);
  });
});
