import { execFileSync } from "node:child_process";

import { hasDocker } from "@branchkit/core/testing/postgres-container";

import { parsePgMajor } from "../pg-tools";
import { PROGRAM, SERVER_MAJOR, bringToolsOfProgram } from "./one-file";

/** Not while a program is tested: that brings its own. */
export const toolsCanBeMissing = PROGRAM === null;

/** The version of the server for the integration tests: that of this machine's Postgres tools, or null without them or without Docker. */
export function systemPgMajor(): number | null {
  if (PROGRAM !== null) {
    bringToolsOfProgram();

    return SERVER_MAJOR;
  }

  if (!hasDocker()) {
    return null;
  }

  try {
    execFileSync("sh", ["-c", "command -v pg_restore"], { stdio: "ignore" });

    return parsePgMajor(execFileSync("pg_dump", ["--version"], { encoding: "utf8" }));
  } catch (error) {
    // Skipping the tests there would pass without a word.
    if (process.env.CI) {
      throw error;
    }

    return null;
  }
}
