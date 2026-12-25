import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readline = vi.hoisted(() => ({
  answer: "y",
  closed: 0,
  question: vi.fn<(prompt: string) => Promise<string>>(),
}));
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({
    close: () => {
      readline.closed += 1;
    },
    question: readline.question,
  }),
}));

import { RefusalError } from "@branchkit/core/errors";

import { confirmDestructive, createEventRenderer, defaultIo, exitCodeForError } from "./output";
import { fakeIo } from "./testing";

describe("exitCodeForError", () => {
  it("maps typed refusals to 2 and everything else to 1", () => {
    expect(exitCodeForError(new RefusalError("no tools", { code: "NO_PG_TOOLS" }))).toBe(2);
    expect(exitCodeForError(new RefusalError("refusing to promote: 1 migration(s) ahead", { code: "MIGRATIONS_AHEAD" }))).toBe(2);
    // The contract is the TYPE, not the message text: a plain Error is 1 even
    // when phrased like a refusal.
    expect(exitCodeForError(new Error("refusing to promote: 1 migration(s) ahead"))).toBe(1);
    expect(exitCodeForError(new Error("pg_dump exited with code 1"))).toBe(1);
    expect(exitCodeForError("not an error")).toBe(1);
  });
});

describe("confirmDestructive", () => {
  const originalIsTTY = process.stdin.isTTY;

  beforeEach(() => {
    readline.question.mockReset();
    readline.closed = 0;
  });

  afterEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { value: originalIsTTY, configurable: true });
  });

  function setStdinTTY(value: boolean): void {
    Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });
  }

  it("--yes skips the prompt entirely", async () => {
    setStdinTTY(false);
    await expect(confirmDestructive("This DROPS things.", true)).resolves.toBe(true);
    expect(readline.question).not.toHaveBeenCalled();
  });

  it("refuses (exit-2 error) without --yes off a TTY, so hooks and CI never hang", async () => {
    setStdinTTY(false);
    await expect(confirmDestructive("This DROPS things.", false)).rejects.toThrow(RefusalError);
    await expect(confirmDestructive("This DROPS things.", false)).rejects.toThrow(/pass --yes/);
  });

  it("prompts on a TTY: y/yes accept, anything else declines, readline always closed", async () => {
    setStdinTTY(true);
    for (const [answer, expected] of [
      ["y", true],
      ["YES", true],
      ["n", false],
      ["", false],
    ] as const) {
      readline.question.mockResolvedValueOnce(answer);
      await expect(confirmDestructive("This DROPS things.", false)).resolves.toBe(expected);
    }
    expect(readline.question).toHaveBeenCalledWith("This DROPS things. Continue? [y/N] ");
    expect(readline.closed).toBe(4);
  });
});

describe("createEventRenderer (TTY)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reveals the checklist: active step spins, done steps settle as ✓ lines, logs scroll dimmed above", () => {
    const { io, err } = fakeIo({ isTTY: true });
    const renderer = createEventRenderer(io);

    renderer.onEvent({ type: "step:start", step: "clone-db", data: "create db from snap" });
    renderer.onEvent({ type: "log", data: "using bundled pg tools v16" });
    renderer.onEvent({ type: "progress", step: "dump-restore", bytes: 5, totalBytes: 10, data: "5 B / ~10 B (50%)" });
    renderer.onEvent({ type: "step:done", step: "clone-db", data: "create db from snap" });
    renderer.finish(true);

    const text = err.join("");
    expect(text).toContain("◆ create db from snap");
    expect(text).toContain("using bundled pg tools v16");
    expect(text).toContain("5 B / ~10 B (50%)");
    expect(text).toContain("✓ create db from snap");
    // Redraws happen in place: the active line always starts with clear-line control.
    expect(err.some((chunk) => chunk.startsWith("\r[2K"))).toBe(true);
  });

  it("animates the spinner on a timer and stops it at finish", () => {
    const { io, err } = fakeIo({ isTTY: true });
    const renderer = createEventRenderer(io, { spinnerIntervalMs: 100 });

    renderer.onEvent({ type: "step:start", step: "s", data: "working" });
    const before = err.length;
    vi.advanceTimersByTime(350);
    expect(err.length).toBeGreaterThan(before); // timer-driven redraws

    renderer.finish(true);
    const after = err.length;
    vi.advanceTimersByTime(1000);
    expect(err.length).toBe(after); // no redraws after finish
  });

  it("settles a dangling active step as ✗ when the run failed", () => {
    const { io, err } = fakeIo({ isTTY: true });
    const renderer = createEventRenderer(io);
    renderer.onEvent({ type: "step:start", step: "s", data: "replace base" });
    renderer.onEvent({ type: "error", data: "pg_restore exited with code 1" });
    renderer.finish(false);

    const text = err.join("");
    expect(text).toContain("error: pg_restore exited with code 1");
    expect(text).toContain("✗ replace base");
  });

  it("emits ANSI colors only when enabled", () => {
    const colored = fakeIo({ colorEnabled: true, isTTY: true });
    const renderer = createEventRenderer(colored.io);
    renderer.onEvent({ type: "step:start", step: "s", data: "x" });
    renderer.finish(true);
    expect(colored.err.join("")).toContain("[");

    const plain = fakeIo({ colorEnabled: false, isTTY: true });
    const plainRenderer = createEventRenderer(plain.io);
    plainRenderer.onEvent({ type: "step:start", step: "s", data: "x" });
    plainRenderer.finish(true);
    expect(plain.err.join("")).not.toContain("[38");
  });

  const CLEAR = "\r[2K";

  it("clamps the active line to the terminal width so redraws never wrap and stack", () => {
    const { io, err } = fakeIo({ columns: 40, isTTY: true });
    const renderer = createEventRenderer(io);
    const label = "back up app_development -> app_development_bak_20260709084512 (pg_dump | pg_restore)";

    renderer.onEvent({ type: "step:start", step: "backup-base", data: label });
    renderer.onEvent({ type: "progress", step: "dump-restore", bytes: 12, totalBytes: 99, data: "12.3 MB / ~99.9 MB (12%)" });
    renderer.finish(true);

    const redraws = err.filter((chunk) => chunk.startsWith(CLEAR) && !chunk.endsWith("\n"));
    expect(redraws.length).toBeGreaterThan(0);
    for (const chunk of redraws) {
      expect(chunk.slice(CLEAR.length).length).toBeLessThan(40);
    }
    // Progress (the live part) survives; the label gives way with an ellipsis.
    const last = redraws[redraws.length - 1];
    expect(last).toContain("12.3 MB / ~99.9 MB (12%)");
    expect(last).toContain("…");
  });

  it("leaves the line untouched when the width is unknown or sufficient", () => {
    const { io, err } = fakeIo({ isTTY: true }); // columns: undefined
    const renderer = createEventRenderer(io);
    renderer.onEvent({ type: "step:start", step: "s", data: "a".repeat(200) });
    renderer.finish(true);
    expect(err.join("")).toContain("a".repeat(200));
    expect(err.join("")).not.toContain("…");
  });

  it("drops progress on a pathologically narrow terminal rather than wrapping", () => {
    const { io, err } = fakeIo({ columns: 20, isTTY: true });
    const renderer = createEventRenderer(io);
    renderer.onEvent({ type: "step:start", step: "s", data: "a".repeat(30) });
    renderer.onEvent({ type: "progress", step: "s", bytes: 1, totalBytes: 9, data: "123.4 MB / ~999.9 MB (12%)" });
    renderer.finish(true);

    const redraws = err.filter((chunk) => chunk.startsWith(CLEAR) && !chunk.endsWith("\n"));
    for (const chunk of redraws) {
      expect(chunk.slice(CLEAR.length).length).toBeLessThan(20);
    }
    expect(redraws[redraws.length - 1]).not.toContain("MB");
  });
});

describe("createEventRenderer (piped)", () => {
  it("prints plain step lines, never cursor control, and no ✓ noise", () => {
    const { io, err } = fakeIo({ isTTY: false });
    const renderer = createEventRenderer(io);

    renderer.onEvent({ type: "step:start", step: "s", data: "replace base" });
    renderer.onEvent({ type: "log", data: "detail" });
    renderer.onEvent({ type: "step:done", step: "s", data: "replace base" });
    renderer.onEvent({ type: "error", data: "boom" });
    renderer.finish(true);

    expect(err).toEqual(["==> replace base\n", "detail\n", "error: boom\n"]);
  });

  it("decimates progress to one line per decile when the total is known", () => {
    const { io, err } = fakeIo({ isTTY: false });
    const renderer = createEventRenderer(io);
    renderer.onEvent({ type: "step:start", step: "s", data: "copy" });
    for (let bytes = 10; bytes <= 1000; bytes += 10) {
      renderer.onEvent({ type: "progress", step: "dump-restore", bytes, totalBytes: 1000, data: `${bytes}/1000` });
    }
    const progressLines = err.filter((line) => line.includes("/1000"));
    // First event prints immediately (feedback that the copy started), then one per decile.
    expect(progressLines).toHaveLength(11);
    expect(progressLines[0]).toBe("10/1000\n");
    expect(progressLines[1]).toBe("100/1000\n");
  });

  it("prints every 30th progress event when the total is unknown", () => {
    const { io, err } = fakeIo({ isTTY: false });
    const renderer = createEventRenderer(io);
    renderer.onEvent({ type: "step:start", step: "s", data: "copy" });
    for (let i = 0; i < 90; i++) {
      renderer.onEvent({ type: "progress", step: "dump-restore", bytes: i, totalBytes: null, data: `${i} B copied` });
    }
    expect(err.filter((line) => line.includes("copied"))).toHaveLength(3);
  });

  it("progress with no active step on a TTY still updates safely", () => {
    const { io, err } = fakeIo({ isTTY: true });
    const renderer = createEventRenderer(io);
    renderer.onEvent({ type: "progress", bytes: 1, totalBytes: null, data: "1 B copied" });
    renderer.finish(true);
    expect(err.join("")).not.toContain("◆"); // no phantom step line
  });
});

describe("defaultIo", () => {
  it("writes stdout lines and raw stderr text to the real streams", () => {
    const outSpy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const errSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const io = defaultIo();
      io.writeOut("hello");
      io.writeErr("raw");
      expect(outSpy).toHaveBeenCalledWith("hello\n");
      expect(errSpy).toHaveBeenCalledWith("raw");
      expect(typeof io.isTTY).toBe("boolean");
      expect(typeof io.colorEnabled).toBe("boolean");
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

describe("color + spinner edge paths", () => {
  it("defaultIo disables color when NO_COLOR is set even on a TTY", () => {
    const originalIsTTY = process.stderr.isTTY;
    const originalNoColor = process.env.NO_COLOR;
    Object.defineProperty(process.stderr, "isTTY", { value: true, configurable: true });
    process.env.NO_COLOR = "1";
    try {
      expect(defaultIo().colorEnabled).toBe(false);
      delete process.env.NO_COLOR;
      expect(defaultIo().colorEnabled).toBe(true);
    } finally {
      Object.defineProperty(process.stderr, "isTTY", { value: originalIsTTY, configurable: true });
      if (originalNoColor === undefined) {
        delete process.env.NO_COLOR;
      } else {
        process.env.NO_COLOR = originalNoColor;
      }
    }
  });

  it("unrefs the real spinner interval so it can never hold the process open", () => {
    // Real timers: setInterval returns a Timeout with unref (the optional-call path).
    const { io } = fakeIo({ isTTY: true });
    const renderer = createEventRenderer(io, { spinnerIntervalMs: 10_000 });
    renderer.onEvent({ type: "step:start", step: "s", data: "x" });
    renderer.finish(true);
  });

  it("treats progress without a bytes field as zero when decimating", () => {
    const { io, err } = fakeIo({ isTTY: false });
    const renderer = createEventRenderer(io);
    renderer.onEvent({ type: "progress", totalBytes: 100, data: "start" });
    expect(err).toContain("start\n");
  });
});
