/**
 * What somebody sees who types `branchkit` in a real terminal, and what their keys do. The other tests of the setup, the view and
 * the questions bring a terminal of their own, so only here do the keys, the colors and the size come from the system.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type Computer, computerIn } from "../testing/computer";
import { useServer } from "../testing/server";
import { systemPgMajor } from "../testing/system-pg";

const major = systemPgMajor();
const [UP, DOWN, ENTER, ESCAPE, BACKSPACE, CTRL_C] = ["\u001B[A", "\u001B[B", "\r", "\u001B", "\u007F", "\u0003"];
const [TAKES_SCREEN, GIVES_SCREEN_BACK] = ["\u001B[?1049h", "\u001B[?25h\u001B[?1049l"];
/** For after a command: its exit code, and whether the shell gets lines again and shows what is typed. */
const AFTER = "echo exit $?; stty -a | grep -oE -- '-?(icanon|echo) '";
const AS_BEFORE = /exit (\d+)\s+(?:icanon\s+echo|echo\s+icanon)\s*$/;

describe.skipIf(major === null)("branchkit in a terminal", () => {
  const { sql, uriFor } = useServer(major as number);
  let computer: Computer;
  let main: string;
  let sale: string;
  let tax: string;
  let tmp: string;

  const names = async (db: string): Promise<string> =>
    (await sql(db, "SELECT name FROM product ORDER BY id")).map(({ name }) => String(name)).join(", ");

  beforeAll(async () => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-terminal-")));
    computer = computerIn(tmp);
    [main, sale, tax] = ["desk", "add-sale", "fix-tax"].map((name) => join(tmp, name));
    const { git } = computer;
    mkdirSync(main);
    writeFileSync(join(main, ".gitignore"), ".env*\n");
    writeFileSync(join(main, ".env"), `DATABASE_URL=${uriFor("desk")}\n`);
    git(main, "init", "-q", "-b", "main");
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "init");
    git(main, "worktree", "add", "-q", "-b", "add-sale", sale);
    await sql("postgres", "CREATE DATABASE desk");
    await sql("desk", "CREATE TABLE product (id serial PRIMARY KEY, name text); INSERT INTO product (name) VALUES ('lamp'), ('chair')");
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
    await seat.sees("Do you use an AI coding agent?");
    seat.type(DOWN + DOWN + ENTER);
    await seat.sees("✓ setup saved in .git/branchkit.json");
    seat.type("n");
    // It is done once the list shows it: until then q waits.
    await seat.sees("promote to base");
    seat.type("q");

    const { out } = await seat.ended;
    expect(AS_BEFORE.exec(out)?.[1], out).toBe("0");
    expect(out.split(TAKES_SCREEN)).toHaveLength(2);
    expect(out.lastIndexOf(GIVES_SCREEN_BACK)).toBeGreaterThan(out.lastIndexOf(TAKES_SCREEN));
    expect(await names("desk_dev_add_sale")).toBe("lamp, chair");
    expect(readFileSync(join(sale, ".env.local"), "utf8")).toContain(uriFor("desk_dev_add_sale"));
  }, 60_000);

  it("compares, saves and resets a database, on a screen that changes size", async () => {
    await sql("desk_dev_add_sale", "UPDATE product SET name = 'sofa' WHERE id = 2");
    const shrink = `(until [ -f "${tmp}/small" ]; do sleep 0.1; done; stty rows 24 cols 70 < /dev/tty) &`;
    const seat = computer.sit(sale, `${shrink} branchkit; ${AFTER}`, "110x32");
    await seat.sees("save checkpoint");
    seat.type(ENTER);
    await seat.sees("1 changed");
    seat.type(ESCAPE);
    expect((await seat.sees("save checkpoint")).some((line) => line.length > 100)).toBe(true);
    seat.type("");
    writeFileSync(join(tmp, "small"), "");
    const small = await seat.sees("quit");
    expect(small.length).toBeLessThanOrEqual(24);
    expect(Math.max(...small.map((line) => line.length))).toBeLessThanOrEqual(70);

    seat.type("s");
    await seat.sees("heckpoint name");
    seat.type(`${BACKSPACE.repeat(40)}sofaz${BACKSPACE}${ENTER}`);
    await seat.sees("◆ sofa");
    seat.type("r");
    await seat.sees("[y/N]");
    seat.type("y");
    await seat.sees("desk_dev_add_sale reset");
    seat.type(CTRL_C);
    const { out } = await seat.ended;
    expect(AS_BEFORE.exec(out)?.[1], out).toBe("0");
    expect(await names("desk_dev_add_sale")).toBe("lamp, chair");
    await computer.ok(sale, "branchkit checkpoint restore sofa --yes");
    expect(await names("desk_dev_add_sale")).toBe("lamp, sofa");
  }, 60_000);

  it("gives the screen back when it is killed", async () => {
    const seat = computer.sit(sale, `sh -c 'echo $$ > "${tmp}/pid"; exec branchkit'; ${AFTER}`, "110x32");
    await seat.sees("save checkpoint");
    process.kill(Number(readFileSync(join(tmp, "pid"), "utf8")), "SIGTERM");
    const { out } = await seat.ended;
    expect(AS_BEFORE.exec(out)?.[1], out).toBe("143");
    expect(out.lastIndexOf(GIVES_SCREEN_BACK)).toBeGreaterThan(out.lastIndexOf(TAKES_SCREEN));
  }, 60_000);

  it("asks before it drops data, and which database to run on", async () => {
    const no = computer.sit(sale, `branchkit reset; ${AFTER}`, "80x24");
    await no.sees("Continue? [y/N]");
    no.type(`n${ENTER}`);
    expect((await no.ended).out).toMatch(AS_BEFORE);
    expect(await names("desk_dev_add_sale")).toBe("lamp, sofa");
    const stop = computer.sit(sale, `branchkit reset; ${AFTER}`, "80x24");
    await stop.sees("Continue? [y/N]");
    stop.type(CTRL_C);
    const stopped = AS_BEFORE.exec((await stop.ended).out);
    expect(stopped).not.toBeNull();
    expect(stopped?.[1]).not.toBe("0");
    expect(await names("desk_dev_add_sale")).toBe("lamp, sofa");
    const yes = computer.sit(sale, `branchkit reset; ${AFTER}`, "80x24");
    await yes.sees("Continue? [y/N]");
    yes.type(`y${ENTER}`);
    expect((await yes.ended).out).toMatch(AS_BEFORE);
    expect(await names("desk_dev_add_sale")).toBe("lamp, chair");

    computer.git(main, "worktree", "add", "-q", "-b", "fix-tax", tax);
    const run = computer.sit(tax, `branchkit run -- sh -c 'echo "on $DATABASE_URL"'; ${AFTER}`, "80x24");
    await run.sees("Which database should this worktree use?");
    run.type(UP + UP + ENTER);
    const { out } = await run.ended;
    expect(out).toContain(`on ${uriFor("desk_dev_fix_tax")}`);
    expect(AS_BEFORE.exec(out)?.[1], out).toBe("0");
  }, 60_000);
});
