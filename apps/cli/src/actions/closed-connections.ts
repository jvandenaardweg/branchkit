/**
 * How many connections of apps something closed, for what is said afterwards.
 */
import type { PgConnector } from "@branchkit/core/pg-ports";

import { isApp, listBackends } from "../connections";
import { plural } from "../output/text";

/** Run `fn`, which closes every connection to `dbName`. `closed`: how many those were, and what to do about it; null without any. */
export async function countingClosed<T>(
  connector: PgConnector,
  dbName: string,
  fn: () => Promise<T>
): Promise<{ closed: string | null; result: T }> {
  // Only for what it says afterwards: nothing is left undone because this can't be seen.
  // oxlint-disable-next-line branchkit/no-error-as-empty -- as above
  const open = (await listBackends(connector).catch(() => [])).filter((backend) => backend.database === dbName && isApp(backend)).length;
  const result = await fn();

  const closed =
    open === 0 ? null : `closed ${plural(open, "open connection")} to ${dbName}: restart an app that does not connect again by itself`;

  return { closed, result };
}
