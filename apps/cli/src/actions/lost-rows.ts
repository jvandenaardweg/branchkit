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

/** What `table` has that the other database has not; null when that is nothing. */
function lostOf({ counts, ref, rowCount, status }: TableDataDiff): string | null {
  const name = dataDiffTableName(ref);

  if (counts === null) {
    // Without a primary key, or too large: that they differ is all there is to say.
    return status === "differs" && rowCount.worktree !== 0 ? `rows in ${name} (not counted)` : null;
  }

  const kinds = [
    ...(counts.added > 0 ? [plural(counts.added, "new row")] : []),
    ...(counts.changed > 0 ? [plural(counts.changed, "changed row")] : []),
  ];

  return kinds.length === 0 ? null : `${kinds.join(" and ")} in ${name}`;
}

/** The line about the rows that are only in `name`; null when `other` has them all. */
export function lostText({ tables }: Pick<DataDiff, "tables">, name: string, other: string): string | null {
  const lost = tables.map(lostOf).filter((text) => text !== null);
  const more = lost.length - MAX_TABLES;
  const shown = [...lost.slice(0, MAX_TABLES), ...(more > 0 ? [`and rows in ${plural(more, "more table", "more tables")}`] : [])];

  return lost.length === 0 ? null : `only in ${name}, compared with ${other}: ${shown.join(", ")}`;
}

/** What to say, before `name` is dropped or replaced, of the rows that `compare` finds only there. */
async function describe(
  { ctx }: CliContext,
  name: string,
  other: string,
  compare: () => Promise<Pick<DataDiff, "tables">>
): Promise<string | null> {
  try {
    // Unknown is 0.
    const size = Number(await databaseSizeBytes(ctx.connector, name));

    return size > MAX_BYTES
      ? `note: ${name} is ${formatSize(size)}, so it was not compared with ${other}`
      : lostText(await compare(), name, other);
  } catch (error) {
    // No reason not to go on: it only helps with the answer.
    return `warning: could not compare ${name} with ${other}, so what is lost is not known: ${messageOf(error)}`;
  }
}

/** Of the rows that the base lacks. `worktreePath`: the folder of the branch, null when it has none. */
export const notInBase = (context: CliContext, name: string, worktreePath: string | null): Promise<string | null> =>
  describe(context, name, context.naming.baseDbName, async () => (await compareWithBase(context, name, worktreePath)).diff.data);

/** Of the rows that the checkpoint `checkpointDb` lacks, which its user calls `called`. */
export const notInCheckpoint = (context: CliContext, name: string, checkpointDb: string, called: string): Promise<string | null> =>
  describe(context, name, `checkpoint "${called}"`, async () => (await computeDataDiff(context.ctx.connector, checkpointDb, name)).summary);
