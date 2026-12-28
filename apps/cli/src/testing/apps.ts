/** Apps that have a database open, as processes of their own: they end with the test that started them. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";

import { afterEach } from "vitest";

import type { Server } from "./server";

export interface Apps {
  /** Start one in `cwd` that has `db` open. */
  app(cwd: string, db: string): Promise<void>;
  started: ChildProcess[];
}

export function useApps({ uriFor }: Pick<Server, "uriFor">): Apps {
  const started: ChildProcess[] = [];

  afterEach(async () => {
    // One whose connection was closed has ended by itself.
    for (const child of started.splice(0).filter(({ exitCode }) => exitCode === null)) {
      child.kill();
      await once(child, "close");
    }
  });

  return {
    async app(cwd, db) {
      const script = `const { Client } = require("pg"); const c = new Client({ connectionString: process.env.DATABASE_URL }); c.on("error", () => {}); c.connect().then(() => console.log("up"));`;

      const child = spawn(process.execPath, ["-e", script], {
        cwd,
        env: { ...process.env, DATABASE_URL: uriFor(db), NODE_PATH: join(import.meta.dirname, "..", "..", "node_modules") },
        stdio: ["ignore", "pipe", "inherit"],
      });

      started.push(child);
      await once(child.stdout as NodeJS.ReadableStream, "data");
    },
    started,
  };
}
