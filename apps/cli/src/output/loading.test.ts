import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Io, progress } from "../io";
import { runCli } from "../program";
import { loadingLine, movingLine, waitingLine, waitingLines, whileLoading } from "./loading";

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => void vi.useRealTimers());

/** Clears the rest of a line: every line that is drawn over ends with it. */
const CLEAR = "\u001B[K";

/** An Io on a terminal of `columns`, and what the terminal then shows: a line per row. */
function terminal(columns = 80): { io: Io; screen: () => string[] } {
  let rows = [""];

  const write = (text: string): void => {
    for (const part of text.replaceAll(CLEAR, "").split(/(\r|\n)/)) {
      if (part === "\n") {
        rows.push("");
      } else {
        rows = [...rows.slice(0, -1), part === "\r" ? "" : `${rows.at(-1)}${part}`];
      }
    }
  };

  const moving = movingLine({ columns, write }, false);
  const print = (line: string): void => moving.print(() => write(`${line}\n`));
  const io: Io = { color: false, confirm: () => Promise.resolve(false), err: print, loading: moving.show, out: print };

  return { io, screen: () => rows };
}

/** An Io whose output goes to a file or a program, and the lines it got. */
function piped(): { io: Io; lines: string[] } {
  const lines: string[] = [];
  const print = (line: string): void => void lines.push(line);

  return { io: { color: false, confirm: () => Promise.resolve(false), err: print, out: print, waiting: waitingLines(print) }, lines };
}

describe("loadingLine", () => {
  it.each([
    ["table 12 of 64: orders", 38_000, "⠋ table 12 of 64: orders  ·  38s"],
    ["", 98_000, "⠋ 1m 38s"],
  ])("%s", (what, now, line) => {
    expect(loadingLine(what, 0, now)).toBe(line);
  });
});

describe("waitingLine", () => {
  it.each([
    ["table 12 of 64: orders", 20_000, "  table 12 of 64: orders  ·  20s"],
    ["", 90_000, "  still going  ·  1m 30s"],
  ])("%s", (what, now, line) => {
    expect(waitingLine(what, 0, now)).toBe(line);
  });
});

describe("progress", () => {
  it("says every ten seconds that a step is still going, and how far it is, where nothing can move", () => {
    const { io, lines } = piped();
    const onEvent = progress(io);

    onEvent({ data: "refresh shop_snapshot", step: "refresh", type: "step:start" });
    vi.advanceTimersByTime(9999);
    expect(lines).toEqual(["→ refresh shop_snapshot"]);
    vi.advanceTimersByTime(1);
    expect(lines.at(-1)).toBe("  still going  ·  10s");

    // Without the bar: the line stays where it is.
    onEvent({ bytes: 5, data: "5 MB / ~10 MB (50%)", totalBytes: 10, type: "progress" });
    expect(lines).toHaveLength(2);
    vi.advanceTimersByTime(10_000);
    expect(lines.at(-1)).toBe("  5 MB / ~10 MB (50%)  ·  20s");

    onEvent({ data: "refresh shop_snapshot", step: "refresh", type: "step:done" });
    onEvent({ data: "create shop_dev_add_sale", step: "create", type: "step:start" });
    vi.advanceTimersByTime(10_000);
    // Each step counts from its own start.
    expect(lines.slice(3)).toEqual(["→ create shop_dev_add_sale", "  still going  ·  10s"]);

    onEvent({ data: "create shop_dev_add_sale", step: "create", type: "step:done" });
    vi.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("moves a line on a terminal, and prints none every ten seconds there", () => {
    const { io, screen } = terminal();
    const waiting = vi.fn();

    progress({ ...io, waiting })({ data: "refresh shop_snapshot", step: "refresh", type: "step:start" });
    vi.advanceTimersByTime(12_000);
    expect(screen()).toEqual(["→ refresh shop_snapshot", "⠋ 12s"]);
    expect(waiting).not.toHaveBeenCalled();
    io.loading?.(null);
  });

  it("shows a step, and under it for how long and how far it is", () => {
    const { io, screen } = terminal(40);
    const onEvent = progress(io);

    vi.advanceTimersByTime(60_000);
    onEvent({ data: "refresh shop_snapshot", step: "refresh", type: "step:start" });
    expect(screen()).toEqual(["→ refresh shop_snapshot", ""]);
    vi.advanceTimersByTime(3000);
    expect(screen()).toEqual(["→ refresh shop_snapshot", "⠋ 3s"]);

    onEvent({ data: "table 2 of 3: orders", type: "progress" });
    onEvent({ data: "warning: look out", type: "log" });
    vi.advanceTimersByTime(1000);
    expect(screen()).toEqual(["→ refresh shop_snapshot", "warning: look out", "⠋ table 2 of 3: orders  ·  4s"]);

    onEvent({ bytes: 5, data: "5 MB / ~10 MB (50%)", totalBytes: 10, type: "progress" });
    vi.advanceTimersByTime(1000);
    // Cut to the terminal: a line that wraps could not be drawn over.
    expect(screen().at(-1)).toBe("⠋ ██████████░░░░░░░░░░ 5 MB / ~10 MB (…");

    onEvent({ data: "refresh shop_snapshot", step: "refresh", type: "step:done" });
    vi.advanceTimersByTime(1000);
    expect(screen()).toEqual(["→ refresh shop_snapshot", "warning: look out", ""]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("whileLoading", () => {
  it("takes its line away when the work fails", async () => {
    const { io, screen } = terminal();

    const failing = whileLoading(io, "→ download it", async () => {
      await vi.advanceTimersByTimeAsync(2000);
      expect(screen()).toEqual(["→ download it", "⠋ 2s"]);

      throw new Error("no such luck");
    });

    await expect(failing).rejects.toThrow("no such luck");
    expect(screen()).toEqual(["→ download it", ""]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("runCli", () => {
  it("leaves nothing moving after a failure", async () => {
    const { io, screen } = terminal();

    io.out = () => {
      progress(io)({ data: "half way", type: "step:start" });

      throw new Error("no such luck");
    };

    expect(await runCli(["skill"], io)).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(screen()).toEqual(["→ half way", "error: no such luck", ""]);
  });

  it("leaves nothing waiting after a failure where nothing can move", async () => {
    const { io, lines } = piped();

    io.out = () => {
      progress(io)({ data: "half way", type: "step:start" });

      throw new Error("no such luck");
    };

    expect(await runCli(["skill"], io)).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(lines).toEqual(["→ half way", "error: no such luck"]);
  });

  it("moves nothing with --json", async () => {
    const { io } = terminal();
    const loading = vi.fn();
    const argv = ["status", "--worktree", "/nowhere"];

    expect(await runCli([...argv, "--json"], { ...io, loading })).not.toBe(0);
    expect(loading).not.toHaveBeenCalled();
    // A failure takes the line away, if there is one.
    expect(await runCli(argv, { ...io, loading })).not.toBe(0);
    expect(loading).toHaveBeenCalledWith(null);
  });
});
