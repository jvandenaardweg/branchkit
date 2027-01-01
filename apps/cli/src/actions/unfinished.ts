/**
 * What a copy that was stopped left on the server. Which databases those are is core's decision (`listUnfinishedCopies`): a
 * copy that is being made right now is none.
 */
import { listUnfinishedCopies } from "@branchkit/core/worktree-ops";
import { databaseSizeBytes } from "@branchkit/node/pg-client";

import type { CliContext } from "../context";

/** A copy that was never finished, as it is shown and as `--json` has it. Nothing of the user's is in one. */
export interface Unfinished {
  name: string;
  sizeBytes: number | null;
}

export async function lookForUnfinished({ ctx }: Pick<CliContext, "ctx">): Promise<Unfinished[]> {
  const names = await listUnfinishedCopies(ctx);

  return Promise.all(names.map(async (name) => ({ name, sizeBytes: await databaseSizeBytes(ctx.connector, name) })));
}
