import { stripVTControlCharacters } from "node:util";

import { describe, expect, it, vi } from "vitest";

import type { Key, Terminal } from "../../terminal";
import { Screen, withProgress } from "./screen";

/** A terminal that keeps what is drawn, and gives `keys` one by one. */
function fakeTerminal(keys: Key[] = [], columns = 60): { frames: string[]; terminal: Terminal; written: string[] } {
  const [frames, written]: [string[], string[]] = [[], []];

  const terminal: Terminal = {
    color: false,
    columns: () => columns,
    copy: () => Promise.reject(new Error("copied")),
    enter: () => undefined,
    leave: () => undefined,
    readKey: () => (keys.length > 0 ? Promise.resolve(keys.shift() as Key) : Promise.reject(new Error("no more keys"))),
    rows: () => 24,
    write(text) {
      written.push(text);
      frames.push(stripVTControlCharacters(text).replaceAll("\r", ""));
    },
  };

  return { frames, terminal, written };
}

const named = (...names: string[]): Key[] => names.map((name) => ({ name }));

describe("the setup's screen", () => {
  it("draws each frame over the last one, and below it once that is kept", () => {
    const { terminal, written } = fakeTerminal([], 8);
    const screen = new Screen(terminal);

    screen.draw(["one", "two", "three is too wide"]);
    screen.draw(["four"]);
    screen.draw(["five", "six"]);
    screen.keep();
    screen.draw(["seven"]);

    // One column stays free, as everywhere.
    expect(written).toEqual([
      "\r\u001B[Jone\r\ntwo\r\nthree i",
      "\r\u001B[2A\u001B[Jfour",
      "\r\u001B[Jfive\r\nsix",
      "\r\n",
      "\r\u001B[Jseven",
    ]);
  });

  it("begins with a text without what moves the cursor", async () => {
    const { terminal } = fakeTerminal(named("return"));

    expect(await new Screen(terminal).input("URL", "postgres://a\u001B[2K\r/b", () => null)).toBe("postgres://a[2K/b");
  });

  it("moves between the choices, and not past them", async () => {
    const choices = ["a", "b", "c"].map((label) => ({ label, value: label }));

    const pick = (initial: number, ...names: string[]): Promise<string | null> =>
      new Screen(fakeTerminal(named(...names)).terminal).choose("Which?", [], choices, initial);

    expect(await pick(0, "return")).toBe("a");
    // None is chosen yet.
    expect(await pick(-1, "return")).toBe("a");
    expect(await pick(0, "up", "return")).toBe("a");
    expect(await pick(1, "k", "return")).toBe("a");
    expect(await pick(1, "down", "down", "enter")).toBe("c");
    expect(await pick(0, "j", "x", "return")).toBe("b");
    expect([await pick(1, "escape"), await pick(1, "q")]).toEqual([null, null]);
  });

  it("takes a yes or no as after a command, and nothing on esc", async () => {
    const yesNo = (enterIsYes: boolean, ...names: string[]): Promise<boolean | null> =>
      new Screen(fakeTerminal(names.map((name) => ({ name, sequence: name.length === 1 ? name : undefined }))).terminal).confirm(
        "Sure?",
        [],
        enterIsYes
      );

    expect(await yesNo(true, "return")).toBe(true);
    expect(await yesNo(false, "return")).toBe(false);
    expect(await yesNo(true, "n", "return")).toBe(false);
    expect(await yesNo(false, "y", "return")).toBe(true);
    expect(await yesNo(true, "y", "escape")).toBeNull();
    const { frames, terminal } = fakeTerminal(named("return"), 24);

    await new Screen(terminal).confirm("Leave them all behind?", ["They stay."], true);
    expect(frames[0].split("\n").map((line) => line.trimEnd())).toEqual(["", "They stay.", "", "? Leave them all", "  behind? [Y/n]"]);
  });

  it("asks for text until it is right, and takes the problem away while it looks at the next one", async () => {
    const typed = (value: string): Key[] => [...value].map((char) => ({ name: char, sequence: char }));
    const { frames, terminal } = fakeTerminal([...named("return"), ...typed(" a"), ...named("return"), ...typed("b "), ...named("return")]);
    const checked: Array<[value: string, shown: string | undefined]> = [];

    const answer = await new Screen(terminal).input("Name", "", (value) => {
      checked.push([value, frames.at(-1)]);

      return value === "ab" ? null : `not ${value}`;
    });

    expect(answer).toBe("ab");
    expect(checked.map(([value]) => value)).toEqual(["a", "ab"]);
    expect(frames.some((frame) => frame.includes("Type a value, or press Esc to go back."))).toBe(true);
    expect(frames.some((frame) => frame.includes("not a"))).toBe(true);
    expect(checked[1][1]).toContain(" ab");
    expect(checked[1][1]).not.toContain("not a");
  });
});

describe("withProgress", () => {
  it("shows how far the work is on one line, and takes that away when it is done", async () => {
    vi.useFakeTimers({ now: 0 });

    try {
      const { frames, terminal } = fakeTerminal();

      await withProgress(terminal, "build the first snapshot", async (onEvent) => {
        expect(frames).toEqual(["⠋ build the first snapshot  ·  0s"]);
        onEvent({ data: "a step of core with a long name", step: "copy", type: "step:start" });
        onEvent({ bytes: 50, data: "50 MB / ~200 MB (25%)", totalBytes: 200, type: "progress" });
        await vi.advanceTimersByTimeAsync(2000);
        expect(frames.at(-1)).toMatch(/^\S build the first snapshot {2}█{5}░{15} 50 MB/);
      });

      expect(frames.at(-1)).toBe("");
      const drawn = frames.length;

      await vi.advanceTimersByTimeAsync(2000);
      expect(frames).toHaveLength(drawn);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the tool's own reason when the work fails", async () => {
    const { frames, terminal } = fakeTerminal();

    const failed = withProgress(terminal, "copy", async (onEvent) => {
      onEvent({ data: "pg_dump: error: no such table", type: "log" });

      throw new Error("pg_dump exited with code 1");
    });

    await expect(failed).rejects.toThrow(/^pg_dump exited with code 1 — pg_dump: error: no such table$/);
    expect(frames.at(-1)).toBe("");
  });
});
