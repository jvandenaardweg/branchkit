/**
 * The pg_dump and pg_restore inside Branchkit itself. Only the one-file builds have them, and say so when they start
 * (scripts/one-file.mjs). Every other build uses the tools on the machine: see pg-tools.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { asksForTls } from "@branchkit/node/pg-tls";

import { inToolsCache, putInPlace } from "./tools-cache";

export interface OwnTools {
  /** Another one for other tools, so an update never replaces those that a running Branchkit uses. */
  id: string;
  pg_dump: string;
  pg_restore: string;
}

let own: OwnTools | null = null;

export function setOwnTools(tools: OwnTools | null): void {
  own = tools;
}

/** Whether there are tools inside that can't be used for `url`: they have no TLS, and it has to be encrypted. */
export const ownToolsLackTls = (url: string | null): boolean => own !== null && url !== null && asksForTls(url);

/** Whether there are tools inside for a connection to `url`, null when that is not known. */
export const hasOwnTools = (url: string | null): boolean => own !== null && !ownToolsLackTls(url);

/** The folder with our own tools for `url`, or null without any. They are written there first: nothing can be started from inside a file. */
export function ownToolsDir(url: string | null): string | null {
  if (own === null || ownToolsLackTls(url)) {
    return null;
  }
  const { id, ...tools } = own;
  return inToolsCache((cache) => {
    const dir = join(cache, "own-tools", id);
    for (const [name, inside] of Object.entries(tools)) {
      const file = join(dir, name);
      if (!existsSync(file)) {
        mkdirSync(dir, { recursive: true });
        putInPlace(file, (staging) => writeFileSync(staging, readFileSync(inside), { mode: 0o755 }));
      }
    }
    return dir;
  });
}
