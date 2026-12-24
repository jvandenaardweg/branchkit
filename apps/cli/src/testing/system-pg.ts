import { execFileSync } from "node:child_process";

import { parsePgMajor } from "../pg-tools";
import { PROGRAM, SERVER_MAJOR, bringToolsOfProgram } from "./one-file";

/** The version of the server for the integration tests: that of this machine's Postgres tools, or null without them or without Docker. */
export function systemPgMajor(): number | null {
  if (PROGRAM !== null) {
    bringToolsOfProgram();
    return SERVER_MAJOR;
  }
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 8000 });
    execFileSync("sh", ["-c", "command -v pg_restore"], { stdio: "ignore" });
    return parsePgMajor(execFileSync("pg_dump", ["--version"], { encoding: "utf8" }));
  } catch {
    return null;
  }
}
