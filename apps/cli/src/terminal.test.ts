import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { osc52 } from "./clipboard";
import { type Key, processTerminal } from "./terminal";
import { type FakeTty, fakeTty } from "./testing/fake-tty";
import { pretendPlatform } from "./testing/on-path";

const io = { color: true, confirm: () => Promise.resolve(false), err: () => undefined, out: () => undefined };
const EVENTS = ["exit", "SIGHUP", "SIGINT", "SIGTERM"] as const;

let tty: FakeTty;

beforeEach(() => {
  tty = fakeTty({ columns: 100, rows: 30 });
});

afterEach(() => {
  tty.restore();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const names = (keys: Key[]): Array<string | undefined> => keys.map((key) => (key.ctrl ? `ctrl+${key.name}` : (key.name ?? key.sequence)));

describe("the terminal of the view and of init", () => {
  it.each([
    { enter: "\u001B[?1049h\u001B[?25l", inline: false, leave: "\u001B[?25h\u001B[?1049l" },
    { enter: "\u001B[?25l", inline: true, leave: "\u001B[?25h" },
  ])("takes the keys, and with inline: $inline gives back the screen as it was", ({ enter, inline, leave }) => {
    const before = EVENTS.map((event) => process.listenerCount(event));
    const terminal = processTerminal(io, { inline });

    terminal.enter();
    expect([tty.written(), tty.isRaw()]).toEqual([enter, true]);
    terminal.write("shop");
    terminal.leave();
    expect([tty.written(), tty.isRaw()]).toEqual([`${enter}shop${leave}`, false]);
    expect(process.stdin.isPaused()).toBe(true);
    expect(EVENTS.map((event) => process.listenerCount(event))).toEqual(before);
    expect([process.stdin.listenerCount("keypress"), process.stdout.listenerCount("resize")]).toEqual([0, 0]);
  });

  it("gives every key once and in order, to who waits for it or later; a new size is one too", async () => {
    const terminal = processTerminal(io);

    terminal.enter();
    const first = terminal.readKey();
    const second = terminal.readKey();

    tty.type("n");
    tty.type("\u001B[A\r\u0003?é");
    expect(names([await first, await second])).toEqual(["n", "up"]);
    tty.resize(60, 10);
    expect([terminal.columns(), terminal.rows()]).toEqual([60, 10]);
    const rest = [];

    for (let left = 5; left > 0; left -= 1) {
      rest.push(await terminal.readKey());
    }

    expect(names(rest)).toEqual(["return", "ctrl+c", "?", "é", "resize"]);
    terminal.leave();
  });

  it("falls back to 80 by 24 when the terminal doesn't say how big it is", () => {
    tty.resize(0, 0);
    const terminal = processTerminal(io);

    expect([terminal.color, terminal.columns(), terminal.rows()]).toEqual([true, 80, 24]);
  });

  it.each([
    ["SIGTERM", 143],
    ["SIGHUP", 129],
    ["SIGINT", 130],
  ] as const)("gives the screen back when the process is ended by %s, with exit code %i", (signal, code) => {
    const known = EVENTS.map((event) => new Set<unknown>(process.listeners(event as "exit")));

    const added = (event: (typeof EVENTS)[number]): Array<(arg: unknown) => void> =>
      (process.listeners(event as "exit") as Array<(arg: unknown) => void>).filter((found) => !known[EVENTS.indexOf(event)].has(found));

    // As node does it: `process.exit` runs what waits for the exit. The signal itself would end the tests.
    const exit = vi.spyOn(process, "exit").mockImplementation((given) => {
      for (const listener of added("exit")) {
        listener(given);
      }

      return undefined as never;
    });

    const terminal = processTerminal(io);

    terminal.enter();

    for (const listener of added(signal)) {
      listener(signal);
    }

    expect(exit).toHaveBeenCalledExactlyOnceWith(code);
    expect(tty.written()).toMatch(/\[\?25h.\[\?1049l$/);
    terminal.leave();
  });

  it("leaves an interrupt to what has to finish first, and ends on the next one", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const terminal = processTerminal(io);

    terminal.enter();
    // As a promote does it while it replaces the base.
    const hold = vi.fn();

    process.once("SIGINT", hold);

    try {
      process.emit("SIGINT", "SIGINT");
      expect([hold.mock.calls.length, exit.mock.calls]).toEqual([1, []]);
      process.emit("SIGINT", "SIGINT");
      expect(exit).toHaveBeenCalledExactlyOnceWith(130);
    } finally {
      terminal.leave();
    }
  });

  it("still ends on a kill when something listened before it did, as what says that a command was stopped does", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const earlier = vi.fn();

    process.on("SIGTERM", earlier);
    const terminal = processTerminal(io);

    terminal.enter();

    try {
      process.emit("SIGTERM", "SIGTERM");
      expect(exit).toHaveBeenCalledExactlyOnceWith(143);
    } finally {
      terminal.leave();
      process.off("SIGTERM", earlier);
    }
  });

  it("copies through the terminal where there is no other way", async () => {
    const restore = pretendPlatform("linux");

    vi.stubEnv("DISPLAY", undefined);
    vi.stubEnv("WAYLAND_DISPLAY", undefined);

    try {
      expect(await processTerminal(io).copy("postgres://localhost/shop")).toBe("terminal");
      expect(tty.written()).toBe(osc52("postgres://localhost/shop"));
    } finally {
      restore();
    }
  });
});
