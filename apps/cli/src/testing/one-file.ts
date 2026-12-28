/**
 * The integration tests against a one-file build instead of this source: BRANCHKIT_BIN is the program that
 * scripts/one-file.mjs made, and BRANCHKIT_TEST_PG the version of the server, 18 without one.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";

import type { Io } from "../io";
import { setOwnTools } from "../own-tools";
import type { Ran } from "./project";

export const PROGRAM = process.env.BRANCHKIT_BIN ? resolve(process.env.BRANCHKIT_BIN) : null;

/** The system it is for: a Mac with Rosetta runs the one for Intel too. */
export const PROGRAM_SYSTEM = PROGRAM === null ? null : basename(dirname(PROGRAM));

/** The version of the server to test it on. */
export const SERVER_MAJOR = Number(process.env.BRANCHKIT_TEST_PG || 18);

/** The folder with the Postgres tools that were built for it. */
export const TOOLS_OF_PROGRAM = join(import.meta.dirname, "..", "..", "out", "pg-tools", `${process.platform}-${process.arch}`);

/** Give what still runs from this source the program's tools: only calls with --json go to the program. */
export function bringToolsOfProgram(): void {
  setOwnTools({ id: "test", pg_dump: join(TOOLS_OF_PROGRAM, "pg_dump"), pg_restore: join(TOOLS_OF_PROGRAM, "pg_restore") });
}

/** What a command that was started printed, and how it ended: with -1 by a signal. */
export function ended(child: ChildProcess): Promise<Ran> {
  return new Promise((done, fail) => {
    const text = { err: "", out: "" };

    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (text.out += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (text.err += chunk));
    child.on("error", fail);
    child.on("close", (code) => done({ code: code ?? -1, ...text }));
  });
}

/** One call of the program, with this process's environment and folder. */
export async function runProgram(program: string, argv: string[], io: Pick<Io, "err" | "out">): Promise<number> {
  // Or it could say that there is a newer Branchkit.
  const env = { BRANCHKIT_NO_UPDATE_CHECK: "1", ...process.env };
  const ran = await ended(spawn(program, argv, { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"] }));

  for (const to of ["out", "err"] as const) {
    for (const line of ran[to].split("\n").slice(0, -1)) {
      io[to](line);
    }
  }

  return ran.code;
}
