import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Command } from "commander";
import { describe, expect, it } from "vitest";

import { buildProgram } from "./program";

const io = { color: false, confirm: () => Promise.resolve(false), err: () => undefined, out: () => undefined };

/** Every `--flag` of the program and its verbs, at any depth. */
const longFlags = (command: Command): string[] => [
  ...command.options.flatMap((option) => (option.long ? [option.long] : [])),
  ...command.commands.flatMap(longFlags),
];

describe("buildProgram", () => {
  // node reads some flags for itself even after the script name: `--env-file <missing>` ends it
  // with "node: <file>: not found" (exit 9) before a line of the CLI runs. In-process tests can't see that.
  it("has no flag that node takes for itself", () => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-flags-"));
    try {
      const script = join(dir, "argv.cjs");
      writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
      const flags = longFlags(buildProgram(io));
      for (const flag of flags) {
        const args = [flag, join(dir, "no-such-file")];
        const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
        expect({ flag, status: result.status, stdout: result.stdout }).toEqual({ flag, status: 0, stdout: JSON.stringify(args) });
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
});
