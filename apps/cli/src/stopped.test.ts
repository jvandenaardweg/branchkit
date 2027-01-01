import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Io } from "./io";
import { runCli } from "./program";
import { sayWhenStopped } from "./stopped";

const SIGNALS = ["SIGINT", "SIGTERM"] as const;

type Listener = (signal: NodeJS.Signals) => void;

/** What listened before the test, by signal: the test runner can have listeners of its own. */
let others: Map<NodeJS.Signals, Listener[]>;

beforeEach(() => {
  others = new Map(SIGNALS.map((signal) => [signal, process.listeners(signal) as Listener[]]));

  for (const signal of SIGNALS) {
    process.removeAllListeners(signal);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();

  for (const [signal, listeners] of others) {
    process.removeAllListeners(signal);

    for (const listener of listeners) {
      process.on(signal, listener);
    }
  }
});

/** An Io that keeps what is printed, a line that moves included. */
function recorded(): { io: Io; said: string[] } {
  const said: string[] = [];

  const io: Io = {
    color: false,
    confirm: () => Promise.resolve(false),
    err: (line) => void said.push(line),
    loading: (what) => void said.push(what === null ? "(the moving line is gone)" : "(a line moves)"),
    out: (line) => void said.push(line),
  };

  return { io, said };
}

describe("sayWhenStopped", () => {
  it.each(SIGNALS)("says on %s that the command was stopped, and then lets the signal end it", (signal) => {
    const { io, said } = recorded();
    const end = vi.fn();

    sayWhenStopped(io, end);
    process.emit(signal, signal);

    expect(said).toEqual(["(the moving line is gone)", "stopped before it was done"]);
    expect(end).toHaveBeenCalledExactlyOnceWith(signal);
    // Nothing listens any more, so that the signal itself ends the process.
    expect(SIGNALS.map((name) => process.listenerCount(name))).toEqual([0, 0]);
  });

  it("ends the process by the signal itself, once its line is out", () => {
    vi.useFakeTimers();

    const written = vi.spyOn(process.stderr, "write").mockImplementation((_text: unknown, done?: unknown) => {
      (done as () => void)();

      return true;
    });

    const kill = vi.spyOn(process, "kill").mockReturnValue(true);

    sayWhenStopped({ ...recorded().io, loading: undefined });
    process.emit("SIGTERM", "SIGTERM");

    expect(written).toHaveBeenCalledBefore(kill);
    expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, "SIGTERM");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still ends when nothing reads what it printed, so that its line never gets out", () => {
    vi.useFakeTimers();
    vi.spyOn(process.stderr, "write").mockReturnValue(false);
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);

    sayWhenStopped({ ...recorded().io, loading: undefined });
    process.emit("SIGINT", "SIGINT");
    vi.advanceTimersByTime(249);
    expect(kill).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, "SIGINT");
  });

  it("leaves the signal to anything else that listens for it", () => {
    const { io, said } = recorded();
    const end = vi.fn();
    // As a promote does that first finishes: for one signal only.
    const hold = vi.fn();

    sayWhenStopped(io, end);
    process.once("SIGINT", hold);
    process.emit("SIGINT", "SIGINT");

    expect(hold).toHaveBeenCalledOnce();
    expect(said).toEqual([]);

    process.emit("SIGINT", "SIGINT");
    expect(said).toEqual(["(the moving line is gone)", "stopped before it was done"]);
    expect(end).toHaveBeenCalledExactlyOnceWith("SIGINT");
  });

  it("stops listening when the command is over", () => {
    const { io, said } = recorded();
    const leave = sayWhenStopped(io, vi.fn());

    expect(SIGNALS.map((name) => process.listenerCount(name))).toEqual([1, 1]);
    leave();
    expect(SIGNALS.map((name) => process.listenerCount(name))).toEqual([0, 0]);
    expect(said).toEqual([]);
  });
});

describe("runCli", () => {
  it("listens for a signal while a command runs, and no longer after it", async () => {
    const { io } = recorded();
    const during: number[] = [];

    io.out = () => void during.push(...SIGNALS.map((name) => process.listenerCount(name)));

    expect(await runCli(["--version"], io)).toBe(0);
    expect(during).toEqual([1, 1]);
    expect(SIGNALS.map((name) => process.listenerCount(name))).toEqual([0, 0]);
  });
});
