/**
 * What goes when a branch's database is dropped or replaced: the rows that nothing else has. Only for who still has to say yes.
 */
import { computeDataDiff, type DataDiff, type TableDataDiff } from "@branchkit/core/data-diff";
import { messageOf } from "@branchkit/core/errors";
import { formatSize } from "@branchkit/core/format-size";
import { dataDiffTableName } from "@branchkit/core/promote-presentation";
import { databaseSizeBytes } from "@branchkit/node/pg-client";

import type { CliContext } from "../context";
import { compareWithBase } from "../diff";
import { plural } from "../output/text";

/** Every row is read, and above this that takes too long to do unasked. */
const MAX_BYTES = 1_000_000_000;
const MAX_TABLES = 5;

/** What `table` has that the other database has not; null when that is nothing, or not known. */
function lostOf({ counts, ref }: TableDataDiff): string | null {
  const kinds = [
    ...(counts?.added ? [plural(counts.added, "new row")] : []),
    ...(counts?.changed ? [plural(counts.changed, "changed row")] : []),
  ];

  return kinds.length === 0 ? null : `${kinds.join(" and ")} in ${dataDiffTableName(ref)}`;
}

/** A table that has rows, and differs, but without a primary key or with too many rows to tell which side changed. */
const isUncounted = ({ counts, rowCount, status }: TableDataDiff): boolean =>
  status === "differs" && counts === null && rowCount.worktree !== 0;

const listed = (names: string[]): string =>
  [...names.slice(0, MAX_TABLES), ...(names.length > MAX_TABLES ? [`and ${names.length - MAX_TABLES} more`] : [])].join(", ");

/** The line about the rows that are only in `name`; null when `other` has them all. `label`: what to call it in a line that is short. */
export function lostText({ tables }: Pick<DataDiff, "tables">, name: string, other: string, label?: string): string | null {
  const lost = tables.map(lostOf).filter((text) => text !== null);
  const uncounted = tables.filter(isUncounted).map(({ ref }) => dataDiffTableName(ref));

  const parts = [
    ...(lost.length > 0 ? [`only in ${label ?? `${name}, compared with ${other}`}: ${listed(lost)}`] : []),
    ...(uncounted.length > 0 ? [`not known whether ${label ?? name} has rows of its own in: ${listed(uncounted)}`] : []),
  ];

  return parts.length === 0 ? null : parts.join("; ");
}

/** The same context, but a table that a migration holds makes the comparison fail, where it would wait without end. */
function impatient(context: CliContext): CliContext {
  const { connector } = context.ctx;

  const withClient: typeof connector.withClient = (database, fn) =>
    connector.withClient(database, async (client) => {
      await client.query("SET lock_timeout = '3s'");

      return fn(client);
    });

  return { ...context, ctx: { ...context.ctx, connector: { withClient } } };
}

interface Other {
  called: string;
  compare: (context: CliContext) => Promise<Pick<DataDiff, "tables">>;
  dbName: string;
  label?: string;
}

/** What to say, before `name` is dropped or replaced, of the rows that are only there. */
async function describe(context: CliContext, name: string, { called, compare, dbName, label }: Other): Promise<string | null> {
  try {
    // An unknown size is 0.
    const sizes = await Promise.all([name, dbName].map((db) => databaseSizeBytes(context.ctx.connector, db)));
    const largest = Math.max(...sizes.map(Number));

    if (largest > MAX_BYTES) {
      return label === undefined
        ? `note: ${name} was not compared with ${called}, as that takes too long at ${formatSize(largest)}`
        : `${label} is too large to compare with ${called}`;
    }

    return lostText(await compare(impatient(context)), name, called, label);
  } catch (error) {
    // No reason not to go on: it only helps with the answer.
    return label === undefined
      ? `warning: could not compare ${name} with ${called}, so what is lost is not known: ${messageOf(error)}`
      : `could not compare ${label} with ${called}`;
  }
}

/** Of the rows that the base lacks. `worktreePath`: the folder of the branch, null when it has none. `label`: see {@link lostText}. */
export const notInBase = (context: CliContext, name: string, worktreePath: string | null, label?: string): Promise<string | null> =>
  describe(context, name, {
    called: context.naming.baseDbName,
    compare: async (quick) => (await compareWithBase(quick, name, worktreePath)).diff.data,
    dbName: context.naming.baseDbName,
    label,
  });

/** Of the rows that the checkpoint `checkpointDb` lacks, which its user calls `checkpoint`. */
export function notInCheckpoint(context: CliContext, name: string, checkpointDb: string, checkpoint: string): Promise<string | null> {
  const called = `checkpoint "${checkpoint}"`;
  const step = `compare ${name} with ${called}`;

  return describe(context, name, {
    called,
    compare: async ({ ctx }) => {
      ctx.onEvent({ data: step, type: "step:start" });

      const { summary } = await computeDataDiff(ctx.connector, checkpointDb, name).finally(() =>
        ctx.onEvent({ data: step, type: "step:done" })
      );

      return summary;
    },
    dbName: checkpointDb,
  });
}
