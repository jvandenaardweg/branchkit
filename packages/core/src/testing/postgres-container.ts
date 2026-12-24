/** A real Postgres server for a test suite, in Docker. */
import { execFileSync } from "node:child_process";

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";

/** Nothing in it has to survive a crash, so it keeps its data in memory and never waits for the disk. */
export function startPostgres(major: number): Promise<StartedPostgreSqlContainer> {
  // From 18 on, the image has its volume one directory up.
  const volume = major >= 18 ? "/var/lib/postgresql" : "/var/lib/postgresql/data";
  return new PostgreSqlContainer(`postgres:${major}`)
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
