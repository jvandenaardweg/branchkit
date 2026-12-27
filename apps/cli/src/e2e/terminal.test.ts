/**
 * What somebody sees who types `branchkit` in a real terminal, and what their keys do. The other tests of the setup, the view and
 * the questions bring a terminal of their own, so only here do the keys, the colors and the size come from the system.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Computer, computerIn } from "../testing/computer";
import { makeProducts, type Products } from "../testing/products";
import { useServer } from "../testing/server";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();
const [UP, DOWN, ENTER, ESCAPE, BACKSPACE, CTRL_C] = ["\u001B[A", "\u001B[B", "\r", "\u001B", "\u007F", "\u0003"];
const [TAKES_SCREEN, GIVES_SCREEN_BACK] = ["\u001B[?1049h", "\u001B[?25h\u001B[?1049l"];
/** For after a command: its exit code, and whether the shell gets lines again and shows what is typed. */
const AFTER = "echo exit $?; stty -a | grep -oE -- '-?(icanon|echo) '";
const AS_BEFORE = /exit (\d+)\s+(?:icanon\s+echo|echo\s+icanon)\s*$/;

describe.skipIf(major === null)("branchkit in a terminal", () => {
  const server = useServer(major as number);
  const { sql, uriFor } = server;
  let computer: Computer;
  let main: string;
  let rows: Products["rows"];
  let sale: string;
  let tax: string;
  let tmp: string;

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-terminal-")));
    computer = computerIn(tmp);
    [main, sale, tax] = ["desk", "add-sale", "fix-tax"].map((name) => join(tmp, name));
    ({ rows } = await makeProducts(computer, server, main, "desk", uriFor("desk")));
    computer.git(main, "worktree", "add", "-q", "-b", "add-sale", sale);
  });
  afterAll(() => {
    rmSync(tmp, { force: true, recursive: true });
  });

  it("sets a project up, and gives a worktree its database", async () => {
    const seat = computer.sit(main, `branchkit; ${AFTER}`, "110x32");
    await seat.sees("Use this setup?");
    seat.type(ENTER);
    await seat.sees("Give new rows ids that no other branch uses?");
    seat.type(ENTER);
    await seat.sees("Drop left-over databases automatically?");
    seat.type(ENTER);
    await seat.sees("Do you use an AI coding agent?");
    seat.type(DOWN + DOWN + ENTER);
    await seat.sees("✓ setup saved in .git/branchkit.json");
    seat.type(ENTER);
    await seat.sees("❯ new ");
    seat.type(ENTER);
    await seat.sees("desk_dev_add_sale ready");
    seat.type("q");

    const { out } = await seat.ended;
    expect(AS_BEFORE.exec(out)?.[1], out).toBe("0");
    expect(out.split(TAKES_SCREEN)).toHaveLength(2);
    expect(out.lastIndexOf(GIVES_SCREEN_BACK)).toBeGreaterThan(out.lastIndexOf(TAKES_SCREEN));
    expect(await rows("desk_dev_add_sale")).toBe("1 lamp, 2 chair");
    expect(readFileSync(join(sale, ".env.local"), "utf8")).toContain(uriFor("desk_dev_add_sale"));
  }, 180_000);

  it("compares, saves and resets a database, on a screen that changes size", async () => {
    await sql("desk_dev_add_sale", "UPDATE product SET name = 'sofa' WHERE id = 2");
    const shrink = `(until [ -f "${tmp}/small" ]; do sleep 0.1; done; stty rows 24 cols 70 < /dev/tty) &`;
    const seat = computer.sit(sale, `${shrink} branchkit; ${AFTER}`, "110x32");
    /** Choose what is `down` places below the first in the list of what can be done. */
    const choose = async (name: string, down: number): Promise<void> => {
      seat.type(ENTER);
      await seat.sees("❯ diff ");
      seat.type(DOWN.repeat(down));
      await seat.sees(`❯ ${name} `);
      seat.type(ENTER);
    };
    await seat.sees("what you can do");
    seat.type(ENTER);
    await seat.sees("❯ diff ");
    seat.type(ENTER);
    await seat.sees("1 changed");
    seat.type(ESCAPE);
    expect((await seat.sees("[ctrl+r] reload")).some((line) => line.length > 100)).toBe(true);
    writeFileSync(join(tmp, "small"), "");
    // Only a small screen has these two next to each other.
    const small = await seat.sees("what you can do  [?] help");
    expect(small.length).toBeLessThanOrEqual(24);
    expect(Math.max(...small.map((line) => line.length))).toBeLessThanOrEqual(70);

    await choose("checkpoint", 3);
    await seat.sees("heckpoint name");
    seat.type(`${BACKSPACE.repeat(40)}sofaz${BACKSPACE}${ENTER}`);
    await seat.sees('saved checkpoint "sofa"');
    await choose("reset", 4);
    await seat.sees("[y/N]");
    seat.type("y");
    await seat.sees("desk_dev_add_sale reset");
    seat.type(CTRL_C);
    const { out } = await seat.ended;
    expect(AS_BEFORE.exec(out)?.[1], out).toBe("0");
    expect(await rows("desk_dev_add_sale")).toBe("1 lamp, 2 chair");
    await computer.ok(sale, "branchkit checkpoint restore sofa --yes");
    expect(await rows("desk_dev_add_sale")).toBe("1 lamp, 2 sofa");
  }, 180_000);

  it("says the version with the system, and to a pipe only the version", async () => {
    const { out } = await computer.sit(sale, "branchkit --version; branchkit -v | cat", "80x24").ended;
    expect(out).toMatch(/^(\S+) \((?:macOS|Linux) \d+\.\d+[\d.]*, \w+\)\s+\1\s*$/);
  }, 180_000);

  it("gives the screen back when it is killed", async () => {
    const seat = computer.sit(sale, `sh -c 'echo $$ > "${tmp}/pid"; exec branchkit'; ${AFTER}`, "110x32");
    await seat.sees("what you can do");
    process.kill(Number(readFileSync(join(tmp, "pid"), "utf8")), "SIGTERM");
    const { out } = await seat.ended;
    expect(AS_BEFORE.exec(out)?.[1], out).toBe("143");
    expect(out.lastIndexOf(GIVES_SCREEN_BACK)).toBeGreaterThan(out.lastIndexOf(TAKES_SCREEN));
  }, 180_000);

  it("asks before it drops data, and which database to run on", async () => {
    const resetWith = async (answer: string): Promise<string | undefined> => {
      const seat = computer.sit(sale, `branchkit reset; ${AFTER}`, "80x24");
      await seat.sees("Continue? [y/N]");
      seat.type(answer);
      const { out } = await seat.ended;
      expect(out).toMatch(AS_BEFORE);
      return AS_BEFORE.exec(out)?.[1];
    };
    await resetWith(`n${ENTER}`);
    expect(await rows("desk_dev_add_sale")).toBe("1 lamp, 2 sofa");
    expect(await resetWith(CTRL_C)).toBe("130");
    expect(await rows("desk_dev_add_sale")).toBe("1 lamp, 2 sofa");
    expect(await resetWith(`y${ENTER}`)).toBe("0");
    expect(await rows("desk_dev_add_sale")).toBe("1 lamp, 2 chair");

    computer.git(main, "worktree", "add", "-q", "-b", "fix-tax", tax);
    const run = computer.sit(tax, `branchkit run -- sh -c 'echo "on $DATABASE_URL"'; ${AFTER}`, "80x24");
    await run.sees("Which database should this worktree use?");
    run.type(UP + UP + ENTER);
    const { out } = await run.ended;
    expect(out).toContain(`on ${uriFor("desk_dev_fix_tax")}`);
    expect(AS_BEFORE.exec(out)?.[1], out).toBe("0");
  }, 180_000);
});
