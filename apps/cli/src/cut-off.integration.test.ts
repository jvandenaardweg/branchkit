/**
 * A command that loses its connection halfway, at one of its statements after the other: nothing that was there may be gone or
 * half done, and the same command has to work after that. Against a real Postgres of its own (testcontainers).
 */
import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useProject } from "./testing/project";
import { systemPgMajor } from "./testing/system-pg";

const major = systemPgMajor();
// Slow, and the same on every Postgres: the run on the oldest one goes without it.
const suite = major === null || major < 14 ? describe.skip : describe;
const own = "shop_dev_feature";

/** How often a command is cut off, spread over all it does. */
const CUTS = 10;

/** What changes the data in a database, with what has to be there for it, and what `shop` and its branch have after it. */
const COMMANDS: { argv: string[]; before?: string[][]; done: Record<string, number[]> }[] = [
  { argv: ["merge"], done: { [own]: [1, 2, 10], shop: [1, 2, 10, 20] } },
  { argv: ["sync"], done: { [own]: [1, 2, 10, 20], shop: [1, 2, 20] } },
  { argv: ["promote"], done: { [own]: [1, 2, 10], shop: [1, 2, 10] } },
  { argv: ["reset"], done: { [own]: [1, 2, 20], shop: [1, 2, 20] } },
  { argv: ["checkpoint", "restore", "c"], before: [["checkpoint", "save", "c"]], done: { [own]: [1, 2, 10], shop: [1, 2, 20] } },
];

suite("a command that is cut off", () => {
  const project = useProject(major as number);
  const { cli, dbNames, ok, sql } = project;

  const ids = async (db: string): Promise<number[]> => (await sql(db, "SELECT id FROM item ORDER BY id")).map(({ id }) => Number(id));

  /** Runs `argv`, and ends every connection at statement `cut` and after it. Returns how many statements there were. */
  async function runCut(argv: string[], cut: number): Promise<number> {
    const { query } = Client.prototype;
    let count = 0;

    vi.spyOn(Client.prototype, "query").mockImplementation(function cutOff(this: Client, ...args: unknown[]) {
      count += 1;

      if (count >= cut) {
        (this as unknown as { connection: { stream: { destroy(): void } } }).connection.stream.destroy();
      }

      return Reflect.apply(query, this, args) as never;
    } as never);

    await cli([...argv, "--yes", "--worktree", project.feature]);
    vi.restoreAllMocks();

    return count;
  }

  /** The base and the branch, each with rows that the other one doesn't have. */
  async function prepare(before: string[][]): Promise<Record<string, number[]>> {
    await ok("reset", "--yes", "--worktree", project.feature);

    for (const db of ["shop", own]) {
      await sql(db, `DELETE FROM item; INSERT INTO item VALUES (1), (2), (${db === own ? 10 : 20})`);
    }

    for (const argv of before) {
      await ok(...argv, "--worktree", project.feature);
    }

    return { [own]: await ids(own), shop: await ids("shop") };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(COMMANDS)("$argv leaves everything as it was, or done", { timeout: 120_000 }, async ({ argv, before = [], done }) => {
    await prepare(before);
    const all = await runCut(argv, Number.POSITIVE_INFINITY);

    expect(all).toBeGreaterThan(CUTS);

    for (let i = 0; i < CUTS; i++) {
      const was = await prepare([]);
      const cut = 1 + Math.floor((i * all) / CUTS);

      await runCut(argv, cut);

      for (const db of ["shop", own]) {
        expect([was[db], done[db]], `${argv.join(" ")}, cut off at ${cut} of ${all}: ${db}`).toContainEqual(await ids(db));
      }

      expect((await dbNames()).filter((name) => name === "shop" || name === own)).toEqual(["shop", own]);
      await ok(...argv, "--yes", "--worktree", project.feature);
    }
  });
});
