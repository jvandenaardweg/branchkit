import { spawn } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, expect, it, vi } from "vitest";

import { fakeTty } from "./testing/fake-tty";

/**
 * An unknown verb, which the error on stdout names with --json. Linux takes no longer argument than 128 KB, and a pipe with
 * its reader holds as much: as JSON this is twice as long.
 */
const LONG = '"'.repeat(120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

it("writes all of a long result to a pipe that is read slowly, and then exits with the command's code", async () => {
  const args = ["--import", import.meta.resolve("tsx"), join(import.meta.dirname, "index.ts"), LONG, "--json"];
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "ignore"] });

  const code = new Promise((resolve) => {
    child.on("close", resolve);
  });

  await sleep(1500);
  let out = "";

  for await (const chunk of child.stdout.setEncoding("utf8")) {
    out += chunk;
    await sleep(5);
  }

  expect(JSON.parse(out).error).toContain(LONG);
  expect(await code).toBe(2);
}, 20_000);

it("exits only once what it wrote is out, also when nobody reads it any more", async () => {
  const [argv, tty] = [process.argv, fakeTty({ terminals: [] })];
  const exit = vi.spyOn(process, "exit").mockReturnValue(undefined as never);
  const written: Array<() => void> = [];

  try {
    process.argv = [argv[0], "branchkit", "--version"];

    vi.spyOn(process.stdout, "write").mockImplementation(((text: string, done?: () => void) => {
      written.push(done ?? (() => undefined));

      return true;
    }) as typeof process.stdout.write);

    await import("./index");
    await vi.waitFor(() => expect(written).toHaveLength(2));
    expect(exit).not.toHaveBeenCalled();
    written[1]();
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
    // `branchkit tree | head -1`
    process.stdout.emit("error", new Error("EPIPE"));
    expect(exit).toHaveBeenCalledTimes(2);
  } finally {
    process.argv = argv;
    tty.restore();
  }
});
