/** Which merge, sync or promote was the last one, for the commands that take it back. */
import { listStartCopies } from "@branchkit/core/db-catalog";
import { readDbMeta, readDbMetas } from "@branchkit/core/db-meta";
import { RefusalError } from "@branchkit/core/errors";
import { type KeptMerge, keptMerges } from "@branchkit/node/merge/undo";
import { mergesIn } from "@branchkit/node/merge/write";

import type { CliContext } from "../context";
import { plural } from "../output/text";

/** One merge or sync that was done, by the names of its databases. */
export type Done = Pick<KeptMerge, "from" | "into" | "mergedAt">;

export const findKept = async ({ connectionStringForDb, ctx, naming }: CliContext): Promise<KeptMerge[]> =>
  keptMerges(connectionStringForDb(naming.baseDbName), await listStartCopies(ctx.connector, naming));

/**
 * The last one into one of `targets` that is about `branch`. When that is null, it is the last one that wrote to the target, which is
 * there once: a second undo does not go on with the one before. One that is not in the list any more is still the last one, and
 * the undo says why it can't be undone. `kept`: all that can be undone.
 */
async function findLast(
  context: CliContext,
  targets: string[],
  branch: string | null
): Promise<{ found: Done | undefined; kept: KeptMerge[] }> {
  const [metas, kept] = await Promise.all([readDbMetas(context.ctx.connector, targets), findKept(context)]);

  const last = targets.flatMap((into): Done[] => {
    const { mergedAt, mergedFrom: from } = metas.get(into) ?? {};

    return mergedAt === undefined || from === undefined ? [] : [{ from, into, mergedAt }];
  });

  const [found] = [...(branch === null ? [] : kept), ...last]
    .filter(({ from, into }) => targets.includes(into) && (branch === null || from === branch || into === branch))
    .toSorted((a, b) => b.mergedAt.localeCompare(a.mergedAt));

  return { found, kept };
}

/** Refuses with `none`, and says where to look when something else can be undone. */
function refuseNothing(none: string, kept: KeptMerge[]): never {
  const others = kept.length > 0 ? "\n`branchkit undo --list` shows what can be undone, and how" : "";

  throw new RefusalError(`${none}${others}`, { code: "NOTHING_TO_UNDO" });
}

/** The last merge into one of `targets` that is about `branch`, or about any when that is null. Refuses with `none` when there is none. */
export async function lastMerge(context: CliContext, targets: string[], branch: string | null, none: string): Promise<Done> {
  const { found, kept } = await findLast(context, targets, branch);

  return found ?? refuseNothing(none, kept);
}

/**
 * What was done last with the database `branch`, or with the base when that is null. A promote is only the last thing while nothing
 * was merged into the base after it: undoing it takes that along, also what is of another branch or can't be undone by itself any more.
 */
export async function lastChange(context: CliContext, branch: string | null): Promise<Done | "promote"> {
  const { ctx, naming } = context;
  const { baseDbName } = naming;

  const [{ found, kept }, base] = await Promise.all([
    findLast(context, branch === null ? [baseDbName] : [baseDbName, branch], branch),
    readDbMeta(ctx.connector, baseDbName),
  ]);

  const { promotedAt = "", promotedFrom } = base;
  const isPromoted = promotedFrom !== undefined && (branch === null || branch === promotedFrom);

  if (found !== undefined && !(isPromoted && found.mergedAt < promotedAt)) {
    return found;
  }

  if (isPromoted) {
    // A promote starts the record of the base anew, so these came after it.
    const since = mergesIn(base).length;

    return since === 0
      ? "promote"
      : refuseNothing(
          `the promote of ${promotedFrom} is not the last change of ${baseDbName}: ${plural(since, "merge")} came after it. To take back all of that at once: \`branchkit promote --undo\``,
          kept
        );
  }

  if (branch !== null) {
    return refuseNothing(`there is no merge, sync or promote of ${branch} to undo`, kept);
  }

  return refuseNothing(
    kept.some(({ into }) => into === baseDbName)
      ? `the last merge into ${baseDbName} is undone already. For an earlier one, name its branch`
      : `there is no merge into ${baseDbName}, and no promote, to undo`,
    kept
  );
}
