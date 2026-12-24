import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hasOwnTools, ownToolsDir, setOwnTools } from "./own-tools";
import { installedToolMajors, localToolsIssue, pgToolsRoot, type ToolsFor } from "./pg-tools";
import { fakeTools } from "./testing/fake-tools";

const URL = "postgres://me@localhost/shop";

let root: string;

/** A folder with tools that say to be of version `major`. */
const tools = (name: string, major: number): string => fakeTools(join(root, name), major);

/** As the one-file build does it: from files that can be read, but not started. */
function bring(id: string, major: number): void {
  const dir = fakeTools(join(root, `inside-${id}`), major, 0o444);
  setOwnTools({ id, pg_dump: join(dir, "pg_dump"), pg_restore: join(dir, "pg_restore") });
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bk-own-tools-")));
  vi.stubEnv("XDG_CACHE_HOME", join(root, "cache"));
  vi.stubEnv("BRANCHKIT_PG_DIR", undefined);
  vi.stubEnv("PGSSLMODE", undefined);
});

afterEach(() => {
  setOwnTools(null);
  vi.unstubAllEnvs();
});

describe("ownToolsDir", () => {
  it("is null in a build without tools", () => {
    expect(hasOwnTools(URL)).toBe(false);
    expect(ownToolsDir(URL)).toBeNull();
    expect(readdirSync(root)).toEqual([]);
  });

  it("writes them once, where they can be started, and leaves nothing else behind", () => {
    bring("a", 19);
    const dir = ownToolsDir(URL) as string;
    const written = statSync(join(dir, "pg_dump")).ino;

    expect(dir).toBe(join(root, "cache", "branchkit", "own-tools", "a"));
    expect(ownToolsDir(URL)).toBe(dir);
    expect(readdirSync(dir).toSorted()).toEqual(["pg_dump", "pg_restore"]);
    expect(statSync(join(dir, "pg_dump"))).toMatchObject({ ino: written });
    expect(statSync(join(dir, "pg_restore")).mode & 0o777).toBe(0o755);
  });

  it("puts one back that was removed, and keeps those of another version", () => {
    bring("a", 19);
    const old = ownToolsDir(URL) as string;
    rmSync(join(old, "pg_restore"));
    ownToolsDir(URL);
    bring("b", 20);
    const next = ownToolsDir(URL) as string;

    expect(readdirSync(old).toSorted()).toEqual(["pg_dump", "pg_restore"]);
    expect(readFileSync(join(old, "pg_dump"), "utf8")).toContain("19.0");
    expect(readFileSync(join(next, "pg_dump"), "utf8")).toContain("20.0");
  });

  it.each([
    ["is empty", (file: string) => writeFileSync(file, "")],
    ["has other bytes", (file: string) => writeFileSync(file, readFileSync(file).fill(0))],
    ["can't be started", (file: string) => chmodSync(file, 0o644)],
  ])("writes one again that %s", (_case, damage) => {
    bring("a", 98);
    const file = join(ownToolsDir(URL) as string, "pg_restore");
    const whole = readFileSync(file, "utf8");
    damage(file);
    ownToolsDir(URL);

    expect(readFileSync(file, "utf8")).toBe(whole);
    expect(statSync(file).mode & 0o777).toBe(0o755);
  });

  it("is in ~/.cache without XDG_CACHE_HOME", () => {
    vi.stubEnv("XDG_CACHE_HOME", undefined);
    vi.stubEnv("HOME", root);
    bring("a", 19);

    expect(ownToolsDir(URL)).toBe(join(root, ".cache", "branchkit", "own-tools", "a"));
  });

  // Root can write anywhere. The folder of an earlier `sudo branchkit` is closed like this too.
  it.skipIf(process.getuid?.() === 0)("is a folder for this process alone where they can't be written", () => {
    bring("a", 98);
    const closed = join(root, "cache", "branchkit", "own-tools");
    mkdirSync(closed, { recursive: true });
    chmodSync(closed, 0o500);
    const dir = ownToolsDir(URL) as string;

    expect(dir).not.toContain(root);
    expect(ownToolsDir(URL)).toBe(dir);
    expect(statSync(join(dir, "..", "..")).mode & 0o777).toBe(0o700);
    expect(localToolsIssue({ serverMajor: 98, url: URL })).toBeNull();

    chmodSync(closed, 0o700);
    const cached = ownToolsDir(URL);
    chmodSync(closed, 0o500);
    expect(ownToolsDir(URL)).toBe(cached);
    chmodSync(closed, 0o700);
  });
});

// Versions that nobody has installed, so the machine that runs this makes no difference.
describe("the tools a command gets", () => {
  const forServer = (serverMajor: number | null, dir?: string): ToolsFor => ({ dir, serverMajor, url: URL });
  const target = (major: number, use: ToolsFor): string => realpathSync(join(pgToolsRoot(use), String(major), "bin", "pg_dump"));

  it("are our own, whatever other ones the machine has", () => {
    vi.stubEnv("PATH", `${tools("machine", 97)}:${tools("newer", 99)}:/usr/bin:/bin`);
    bring("a", 98);

    for (const major of [13, 97, 98, null]) {
      expect(installedToolMajors(forServer(major))).toEqual([98]);
      expect(target(98, forServer(major))).toBe(join(root, "cache", "branchkit", "own-tools", "a", "pg_dump"));
      expect(localToolsIssue(forServer(major))).toBeNull();
    }
  });

  it("are the machine's for a server that is newer than ours", () => {
    const machine = tools("machine", 99);
    vi.stubEnv("PATH", `${machine}:/usr/bin:/bin`);
    bring("a", 98);

    expect(installedToolMajors(forServer(99))).toEqual(expect.arrayContaining([98, 99]));
    expect(target(99, forServer(99))).toBe(join(machine, "pg_dump"));
    expect(localToolsIssue(forServer(99))).toBeNull();
    expect(localToolsIssue(forServer(100))?.message).toMatch(
      /^Postgres 100 client tools \(pg_dump\/pg_restore\) missing — only .*98, 99 found\. A copy/
    );
    // Nothing is copied with them either.
    expect(() => pgToolsRoot(forServer(100))).toThrow(localToolsIssue(forServer(100))?.message);
  });

  it("are those of the folder that the user chose, before ours", () => {
    vi.stubEnv("PATH", "/usr/bin:/bin");
    const older = tools("older", 97);
    const same = tools("same", 98);
    bring("a", 98);

    expect(installedToolMajors(forServer(97, older))).toEqual([97, 98]);
    expect(target(97, forServer(97, older))).toBe(join(older, "pg_dump"));
    expect(target(98, forServer(98, same))).toBe(join(same, "pg_dump"));
  });

  it.each([
    ["postgres://me@db/shop?sslmode=require", undefined],
    ["postgres://me@db/shop?sslmode=verify-full", undefined],
    ["postgres://me@db/shop?sslmode=no-verify", undefined],
    ["postgres://me@db/shop?ssl=true", undefined],
    ["postgres://me@db/shop?ssl=true", "prefer"],
    ["postgres://me@db/shop?sslmode=require", "allow"],
    ["postgres://me@db/shop?sslmode=prefer&sslmode=require", undefined],
    ["postgres://me@db/shop", "require"],
    ["postgres://me@localhost/shop", "require"],
    // Nothing is said, and it is another machine.
    ["postgres://me@db/shop", undefined],
  ])("are the machine's when the connection can have to be encrypted, which ours can't do: %s, $PGSSLMODE %s", (url, mode) => {
    const machine = tools("machine", 98);
    vi.stubEnv("PATH", `${machine}:/usr/bin:/bin`);
    vi.stubEnv("PGSSLMODE", mode);
    bring("a", 98);

    expect(hasOwnTools(url)).toBe(false);
    expect(target(98, { serverMajor: 98, url })).toBe(join(machine, "pg_dump"));
    const issue = localToolsIssue({ serverMajor: 99, url });
    expect(issue?.found).toMatch(
      /98 found, and the ones inside Branchkit can't encrypt, so here they need sslmode=disable in the connection string$/
    );
    expect(issue?.message).toContain(issue?.found);
    // For the next connection they are there again.
    expect(target(98, { serverMajor: 98, url: "postgres://me@localhost/shop?sslmode=disable" })).toContain("own-tools");
  });

  it.each([
    ["postgres://me@localhost/shop", undefined],
    ["postgres://me@localhost/shop?sslmode=disable", "require"],
    ["postgres://me@localhost/shop?sslmode=prefer", undefined],
    ["postgres://me@localhost/shop?sslmode=allow", undefined],
    ["postgres://me@localhost/shop", "prefer"],
    ["postgres://me@%2Ftmp/shop", undefined],
    ["postgres://me@%2Ftmp%2F100%25/shop", undefined],
    ["postgres://me@[::1]:5433/shop", undefined],
    ["postgres://me@db/shop?sslmode=disable", undefined],
    ["postgres://me@db/shop", "disable"],
  ])("are still ours when plain text is fine: %s, $PGSSLMODE %s", (url, mode) => {
    vi.stubEnv("PATH", "/usr/bin:/bin");
    vi.stubEnv("PGSSLMODE", mode);
    bring("a", 98);

    expect(target(98, { serverMajor: 98, url })).toContain("own-tools");
    expect(localToolsIssue({ serverMajor: 100, url })?.found).toMatch(/98 found$/);
  });

  it("are only those of BRANCHKIT_PG_DIR when it is set", () => {
    bring("a", 98);
    tools(join("97", "bin"), 97);
    vi.stubEnv("BRANCHKIT_PG_DIR", root);

    expect(pgToolsRoot(forServer(98))).toBe(root);
    expect(installedToolMajors(forServer(98))).toEqual([97]);
  });
});
