import { execFileSync } from "node:child_process";

import { parsePgMajor } from "../pg-tools";
import { builtForPg, PROGRAM } from "./one-file";

/** The major version of this machine's Postgres tools; null without them or without Docker, which the integration tests need. */
export function systemPgMajor(): number | null {
  if (PROGRAM !== null) {
    return builtForPg();
  }
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 8000 });
    execFileSync("sh", ["-c", "command -v pg_restore"], { stdio: "ignore" });
    return parsePgMajor(execFileSync("pg_dump", ["--version"], { encoding: "utf8" }));
  } catch {
    return null;
  }
}
