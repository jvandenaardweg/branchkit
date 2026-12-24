/**
 * The pg_dump and pg_restore inside Branchkit itself. Only the one-file builds have them, and say so when they start
 * (scripts/one-file.mjs). Every other build uses the tools on the machine: see pg-tools.ts.
 */
import { accessSync, constants, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { pgConnectionParams } from "@branchkit/node/pg-connection-url";
import { asksForTls } from "@branchkit/node/pg-tls";

import { normalHost } from "./env-refs";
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

function isThisMachine(url: string): boolean {
  const host = normalHost(decodeURIComponent(pgConnectionParams(url).host));
  return host === "localhost" || host.startsWith("/");
}

/**
 * Whether there are tools inside that are not for `url`, as they have no TLS. To another machine every other pg_dump tries
 * that first when nothing is said about it, so without it only works there when it is said to be fine.
 */
export const ownToolsLackTls = (url: string | null): boolean => own !== null && url !== null && (asksForTls(url) ?? !isThisMachine(url));

/** Whether there are tools inside for a connection to `url`, null when that is not known. */
export const hasOwnTools = (url: string | null): boolean => own !== null && !ownToolsLackTls(url);

/** Whether `file` can be started and has exactly `bytes`: a computer that lost power can leave one that is empty or damaged. */
function isWhole(file: string, bytes: Buffer): boolean {
  try {
    accessSync(file, constants.X_OK);
    return readFileSync(file).equals(bytes);
  } catch {
    return false;
  }
}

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
      const bytes = readFileSync(inside);
      if (!isWhole(file, bytes)) {
        mkdirSync(dir, { recursive: true });
        putInPlace(file, (staging) => writeFileSync(staging, bytes, { mode: 0o755 }));
      }
    }
    return dir;
  });
}
