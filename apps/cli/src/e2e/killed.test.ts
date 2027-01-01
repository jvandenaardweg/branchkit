/**
 * Commands that are killed, as by a closed terminal, an impatient agent or a full memory: a process of its own that gets no time
 * to clean up, stopped at everything it sends to the server that can last. Wherever that is, no data is lost, and running it
 * once more finishes it.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { computerIn } from "../testing/computer";
import { type Door, doorTo } from "../testing/door";
import { ended } from "../testing/one-file";
import { makeProducts } from "../testing/products";
import type { Ran } from "../testing/project";
import { useServer } from "../testing/server";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();

/**
 * What can take long, or outlives the connection, as a query on its way to the server: `Q`, four bytes with its length, and the SQL,
 * or `P`, the length and a name for one with parameters. The rest reads, or is undone without a COMMIT.
 */
const LASTS =
  /^(?:Q[^]{4}(?:COMMIT|COPY public|[^]*(?:COMMENT ON|(?:ALTER|CREATE|DROP) (?:DATABASE|SCHEMA)))|P[^]{4}[^]*?(?:setval\(|INTO branchkit_merge))/;

/** The rows of the base and of the branch, each as `1 lamp, 2 chair`. */
interface Rows {
  base: string;
  branch: string | null;
}

interface Between {
  /** Run a command in the folder of the branch, or of the main one, which has to succeed. */
  branchkit(line: string, where?: "main"): Promise<string>;
  rows(): Promise<Rows>;
  sql(on: "base" | "branch", text: string): Promise<Record<string, unknown>[]>;
}

interface Killed {
  /** Make a difference for the command to act on, and say which rows it leaves. */
  before(between: Between, nth: number): Promise<Rows>;
  /** Whether the rows that the base had stay in a backup. */
  keepsBase?: true;
  line: string;
  /** For the name of its test, when `line` doesn't tell it apart. */
  name?: string;
  /** Whether it says that there is nothing to do once it is done, and exits with 2. */
  refusesTwice?: true;
  /** Where it runs, when that is not the folder of the branch. */
  where?: "main";
}

const change = (nth: number): string =>
  `UPDATE product SET name = 'lamp ${nth}' WHERE id = 1; INSERT INTO product (name) VALUES ('rug ${nth}')`;

const COMMANDS: Killed[] = [
  {
    async before({ branchkit, rows, sql }, nth) {
      await branchkit("rm --yes");
      const [{ name }] = await sql("base", "SELECT current_database() || '_snapshot' AS name");

      await sql("base", `DROP DATABASE IF EXISTS "${String(name)}"`);
      await sql("base", change(nth));
      const { base } = await rows();

      return { base, branch: base };
    },
    line: "new",
    name: "the first new, which copies the base with pg_dump",
  },
  {
    async before({ branchkit, rows, sql }, nth) {
      await branchkit("rm --yes");
      await sql("base", change(nth));
      const { base } = await rows();

      return { base, branch: base };
    },
    line: "new",
  },
  {
    async before({ rows, sql }, nth) {
      await sql("base", change(nth));
      await sql("branch", "UPDATE product SET name = 'mine'");
      const { base } = await rows();

      return { base, branch: base };
    },
    line: "reset --yes",
  },
  {
    async before({ branchkit, rows, sql }, nth) {
      if (nth === 1) {
        await branchkit("checkpoint save lamps");
      }

      const saved = await rows();

      await sql("branch", change(nth));

      return saved;
    },
    line: "checkpoint restore lamps --yes",
  },
  {
    async before({ rows, sql }, nth) {
      await sql("branch", change(nth));
      await sql("base", "INSERT INTO product (name) VALUES ('only here')");
      const { branch } = await rows();

      return { base: String(branch), branch };
    },
    keepsBase: true,
    line: "promote --yes",
  },
  {
    async before({ rows, sql }, nth) {
      await sql("branch", change(nth));
      await sql("base", `UPDATE product SET name = 'chair ${nth}' WHERE id = 2`);
      const { branch } = await rows();

      return { base: String(branch).replace("2 chair", `2 chair ${nth}`), branch };
    },
    line: "merge add-sale --yes",
    where: "main",
  },
  {
    async before({ branchkit, rows, sql }, nth) {
      await sql("branch", change(nth));
      await sql("base", `UPDATE product SET name = 'chair ${nth}' WHERE id = 2`);
      const old = await rows();

      await branchkit("merge add-sale --yes", "main");

      return old;
    },
    line: "merge --undo --yes",
    refusesTwice: true,
    where: "main",
  },
];

/** Let `command` run until the server would get the `nth` thing from it that lasts, and kill it there: returns what that was, or null when it finished. */
async function killAt(command: ChildProcess, nth: number, door: Door): Promise<{ at: string | null; ran: Ran }> {
  let at: string | null = null;
  let left = nth;

  door.lets = (text) => {
    left -= LASTS.test(text) ? 1 : 0;

    if (left > 0 || at !== null) {
      return true; // The Postgres tools that it started go on for a moment.
    }

    command.kill("SIGKILL");
    at = text;

    return false;
  };

  const ran = await ended(command);

  door.lets = () => true;

  return { at, ran };
}

describe.skipIf(major === null)("a command that is killed", () => {
  const server = useServer(major as number);
  const { sql, uriFor } = server;
  let tmp: string;

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-killed-")));
  });

  afterAll(() => {
    rmSync(tmp, { force: true, recursive: true });
  });

  it.concurrent.each(COMMANDS.map((command, n) => ({ name: command.line, ...command, base: `killed${n}` })))(
    "loses nothing, and finishes the next time: $name",
    async ({ base, before, keepsBase, line, refusesTwice, where }) => {
      const branch = `${base}_dev_add_sale`;
      const dir = join(tmp, base);
      const [main, worktree] = ["shop", "add-sale"].map((name) => join(dir, name));
      const folder = where === "main" ? main : worktree;
      const door = await doorTo(uriFor(base));
      const computer = computerIn(dir);
      const { git, json, ok, run, start } = computer;
      const products = await makeProducts(computer, server, main, base, door.url);

      git(main, "worktree", "add", "-q", "-b", "add-sale", worktree);

      const between: Between = {
        branchkit: (typed, at) => ok(at === "main" ? main : worktree, `branchkit ${typed}`),
        rows: async () => ({
          base: await products.rows(base),
          branch: (await products.dbNames()).includes(branch) ? await products.rows(branch) : null,
        }),
        sql: (on, text) => sql(on === "base" ? base : branch, text),
      };

      await between.branchkit("new");

      let nth = 0;
      let isKilled = true;

      while (isKilled) {
        nth += 1;
        const after = await before(between, nth);
        const old = await between.rows();
        const { at, ran } = await killAt(start(folder, `exec branchkit ${line}`), nth, door);

        isKilled = at !== null;
        const when = `killed at ${JSON.stringify(at)}`;

        expect(ran.code, `${when}: ${ran.err}`).toBe(isKilled ? -1 : 0);
        const now = await between.rows();

        expect([old, after], when).toContainEqual(now);

        if (isKilled) {
          const again = await run(folder, `branchkit ${line}`);

          expect(again.code, `${when}: ${again.err}`).toBeOneOf(refusesTwice && isDeepStrictEqual(now, after) ? [0, 2] : [0]);
        }

        expect(await between.rows(), when).toEqual(after);
        const all = await products.dbNames();

        if (keepsBase) {
          expect(await Promise.all(all.filter((name) => name.includes("_bak_")).map(products.rows)), when).toContain(old.base);
        }

        const { databases, startCopies } = (await json(worktree, "tree")) as Record<string, { name: string }[]>;
        const listed = [...databases, ...startCopies].map(({ name }) => name);

        expect(all.toSorted(), when).toEqual(listed.toSorted());
      }

      expect(nth).toBeGreaterThan(3);
    },
    // The slowest one took five minutes on an Intel Mac of GitHub.
    600_000
  );

  it("says so when it is stopped with ctrl+c, and still ends by that signal", async () => {
    const dir = join(tmp, "stopped");
    const [main, worktree] = ["shop", "add-sale"].map((name) => join(dir, name));
    const door = await doorTo(uriFor("stopped"));
    const computer = computerIn(dir);

    await makeProducts(computer, server, main, "stopped", door.url);
    computer.git(main, "worktree", "add", "-q", "-b", "add-sale", worktree);
    await computer.ok(worktree, "branchkit new");

    const command = computer.start(worktree, "exec branchkit reset --yes");
    let isStopped = false;

    door.lets = (text) => {
      if (!isStopped && LASTS.test(text)) {
        isStopped = command.kill("SIGINT");
      }

      return true;
    };

    const ran = await ended(command);

    expect(ran.err).toMatch(/\nstopped before it was done\n$/);
    expect([ran.code, command.signalCode]).toEqual([-1, "SIGINT"]);
  }, 60_000);
});
