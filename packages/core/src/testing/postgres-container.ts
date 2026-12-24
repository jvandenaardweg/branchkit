/** A real Postgres server for a test suite, in Docker. */
import { execFileSync } from "node:child_process";

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";

/**
 * Of version `major`, or of the one in `TEST_POSTGRES`, which CI runs the same suites on. Nothing in it has to survive a crash,
 * so it keeps its data in memory and never waits for the disk.
 */
export function startPostgres(major: number): Promise<StartedPostgreSqlContainer> {
  const version = Number(process.env.TEST_POSTGRES ?? major);
  // From 18 on, the image has its volume one directory up.
  const volume = version >= 18 ? "/var/lib/postgresql" : "/var/lib/postgresql/data";
  return new PostgreSqlContainer(`postgres:${version}`)
    .withCommand(["postgres", "-c", "fsync=off"])
    .withTmpFs({ [volume]: "rw" })
    .start();
}

/** Whether a suite that needs {@link startPostgres} can run. Always in CI: skipping it there would pass without a word. */
export function hasDocker(): boolean {
  if (process.env.CI) {
    return true;
  }
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}
