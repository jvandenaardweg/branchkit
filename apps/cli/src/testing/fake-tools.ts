/** Stand-ins for pg_dump and pg_restore, which only say their version. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Makes the folder `dir` with tools of version `major`, and returns it. */
export function fakeTools(dir: string, major: number, mode = 0o755): string {
  mkdirSync(dir, { recursive: true });

  for (const tool of ["pg_dump", "pg_restore"]) {
    writeFileSync(join(dir, tool), `#!/bin/sh\necho "${tool} (PostgreSQL) ${major}.0"\n`, { mode });
  }

  return dir;
}
