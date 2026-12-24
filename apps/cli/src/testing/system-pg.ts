import { execFileSync } from "node:child_process";

import { hasDocker } from "@branchkit/core/testing/postgres-container";

import { parsePgMajor } from "../pg-tools";

/** The major version of this machine's Postgres tools; null without them or without Docker, which the integration tests need. */
export function systemPgMajor(): number | null {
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
