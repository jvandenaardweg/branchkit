/**
 * Commands that are killed, as by a closed terminal, an impatient agent or a full memory: a process of its own that gets no time
 * to clean up, stopped at everything it sends to the server that can last. Wherever that is, no data is lost, and running it
 * once more finishes it.
 */
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { computerIn, ended } from "../testing/computer";
import { type Door, doorTo } from "../testing/door";
import type { Ran } from "../testing/project";
import { useServer } from "../testing/server";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();

/** What outlives the connection or can take long, as a query on its way to the server. The rest reads, or is undone without a COMMIT. */
const LASTS = /^Q[^]{4}(?:COMMIT|COPY public|[^]*(?:COMMENT ON|(?:ALTER|CREATE|DROP) (?:DATABASE|SCHEMA)))/;

/** The rows of the base and of the branch, each as `1 lamp, 2 chair`. */
interface Rows {
  base: string;
  branch: string | null;
}

interface Shop {
  /** Run a command in the folder of the branch, or of the main one, which has to succeed. */
  branchkit(line: string, where?: "main"): Promise<string>;
  rows(): Promise<Rows>;
  sql(on: "base" | "branch", text: string): Promise<unknown>;
}

interface Killed {
  /** Make a difference for the command to act on, and say which rows it leaves. */
  before(shop: Shop, nth: number): Promise<Rows>;
  /** Whether the rows that the base had stay in a backup. */
  keepsBase?: true;
  line: string;
  /** Where it runs, when that is not the folder of the branch. */
  where?: "main";
}

const change = (nth: number): string =>
  `UPDATE product SET name = 'lamp ${nth}' WHERE id = 1; INSERT INTO product (name) VALUES ('rug ${nth}')`;

const COMMANDS: Killed[] = [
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
  const { sql, uriFor } = useServer(major as number);
  let tmp: string;

  beforeAll(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-killed-")));
  });
  afterAll(() => {
    rmSync(tmp, { force: true, recursive: true });
  });

  it.concurrent.each(COMMANDS.map((command, n) => ({ ...command, base: `killed${n}` })))(
    "loses nothing, and finishes the next time: $line",
    async ({ base, before, keepsBase, line, where }) => {
      const branch = `${base}_dev_add_sale`;
      const dir = join(tmp, base);
      const [main, worktree] = ["shop", "add-sale"].map((name) => join(dir, name));
      const folder = where === "main" ? main : worktree;
      const door = await doorTo(uriFor(base));
      const { git, ok, run, start } = computerIn(dir);
      mkdirSync(main);
      writeFileSync(join(main, ".gitignore"), ".env*\n");
      writeFileSync(join(main, ".env"), `DATABASE_URL=${door.through(uriFor(base))}\n`);
      git(main, "init", "-q", "-b", "main");
      git(main, "add", "-A");
      git(main, "commit", "-q", "-m", "init");
      git(main, "worktree", "add", "-q", "-b", "add-sale", worktree);

      const names = async (): Promise<string[]> =>
        (await sql("postgres", `SELECT datname FROM pg_database WHERE datname LIKE '%${base}%'`)).map(({ datname }) => String(datname));
      const rowsOf = async (db: string): Promise<string> =>
        (await sql(db, "SELECT * FROM product ORDER BY id")).map(({ id, name }) => `${String(id)} ${String(name)}`).join(", ");
      const shop: Shop = {
        branchkit: (typed, at) => ok(at === "main" ? main : worktree, `branchkit ${typed}`),
        rows: async () => ({ base: await rowsOf(base), branch: (await names()).includes(branch) ? await rowsOf(branch) : null }),
        sql: (on, text) => sql(on === "base" ? base : branch, text),
      };
      await sql("postgres", `CREATE DATABASE ${base}`);
      await shop.sql(
        "base",
        "CREATE TABLE product (id serial PRIMARY KEY, name text); INSERT INTO product (name) VALUES ('lamp'), ('chair')"
      );
      await shop.branchkit("new");

      let nth = 0;
      let isKilled = true;
      while (isKilled) {
        nth += 1;
        const after = await before(shop, nth);
        const old = await shop.rows();
        const { at, ran } = await killAt(start(folder, `exec branchkit ${line}`), nth, door);
        isKilled = at !== null;
        const when = `killed at ${JSON.stringify(at)}`;
        expect(ran.code, `${when}: ${ran.err}`).toBe(isKilled ? -1 : 0);
        const now = await shop.rows();
        expect([old, after], when).toContainEqual(now);
        if (isKilled) {
          const again = await run(folder, `branchkit ${line}`);
          // It can say that there is nothing left to do.
          expect(again.code, `${when}: ${again.err}`).toBeOneOf(isDeepStrictEqual(now, after) ? [0, 2] : [0]);
        }
        expect(await shop.rows(), when).toEqual(after);
        const all = await names();
        if (keepsBase) {
          expect(await Promise.all(all.filter((name) => name.includes("_bak_")).map(rowsOf)), when).toContain(old.base);
        }
        const { databases, startCopies } = JSON.parse(await shop.branchkit("tree --json")) as Record<string, { name: string }[]>;
        const listed = [...databases, ...startCopies].map(({ name }) => name);
        expect(all.toSorted(), when).toEqual(listed.toSorted());
      }
      expect(nth).toBeGreaterThan(3);
      await door.close();
    },
    300_000
  );
});
