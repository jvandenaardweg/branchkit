/**
 * What a copy that was stopped left on the server. Which databases those are is core's decision (`listUnfinishedCopies`): a
 * copy that is being made right now is none.
 */
import { codeOf, messageOf } from "@branchkit/core/errors";
import { dropUnfinishedCopy, listUnfinishedCopies } from "@branchkit/core/worktree-ops";
import { databaseSizeBytes } from "@branchkit/node/pg-client";

import type { CliContext } from "../context";
import type { dropLeftOver } from "./left-over";

/** A copy that was never finished, as it is shown and as `--json` has it. Nothing of the user's is in one. */
export interface Unfinished {
  name: string;
  sizeBytes: number | null;
}

export async function lookForUnfinished({ ctx }: Pick<CliContext, "ctx">): Promise<Unfinished[]> {
  const names = await listUnfinishedCopies(ctx);

  return Promise.all(names.map(async (name) => ({ name, sizeBytes: await databaseSizeBytes(ctx.connector, name) })));
}

/** Drop the unfinished copy `name`. Never throws: what could not be done is in the result, as that of {@link dropLeftOver}. */
export async function dropUnfinished({ ctx }: Pick<CliContext, "ctx">, name: string): ReturnType<typeof dropLeftOver> {
  try {
    return (await dropUnfinishedCopy(ctx, name))
      ? { dropped: { checkpoints: [], name }, failed: [], skipped: null }
      : // A copy that went on after all has it under its own name by now, or the next one dropped it.
        { dropped: null, failed: [], skipped: { message: "it is no longer there", name, reason: "missing" } };
  } catch (error) {
    return { dropped: null, failed: [{ code: codeOf(error), error: messageOf(error), name }], skipped: null };
  }
}
