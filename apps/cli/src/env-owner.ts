/**
 * Whose database this worktree's env files lead to. After `git switch` they still name the one of the branch that
 * was checked out before, and an app that is started without `branchkit run` writes to that without a word.
 */
import { branchNow } from "@branchkit/core/branch-id";
import { listWorktreeDbsWithMeta } from "@branchkit/core/worktree-ops";
import { listLocalBranches, readWorktreeIdentity } from "@branchkit/node/worktree-link";

import type { CliContext } from "./context";
import { type EnvRef, familyOf, findEnvRefs } from "./env-refs";

/** A setting that leads to another database of the project than the one this worktree uses. */
export interface OtherSetting extends Pick<EnvRef, "database" | "file" | "key"> {
  /** The other branch whose database that is; null for the base, and when there is no telling. */
  branch: string | null;
}

/** The settings in this worktree's env files that don't lead to `expected`. `here`: the branch it is on, read only when one can be another branch's. */
export async function otherSettings(context: CliContext, expected: string): Promise<{ here: string | null; settings: OtherSetting[] }> {
  const { ctx, isPrimaryCheckout, naming, worktreePath } = context;
  const refs = findEnvRefs(worktreePath, familyOf(context.connectionStringForDb(naming.baseDbName), naming)).filter(
    (ref) => ref.database !== expected
  );
  const owners = new Map<string, string>();
  let here: string | null = null;
  if (!isPrimaryCheckout && refs.some((ref) => ref.database !== naming.baseDbName)) {
    const [identity, dbs, localBranches] = await Promise.all([
      readWorktreeIdentity(worktreePath),
      listWorktreeDbsWithMeta(ctx.connector, naming),
      listLocalBranches(worktreePath),
    ]);
    here = identity.branch;
    for (const { meta, name } of dbs) {
      const branch = branchNow(meta, localBranches);
      if (branch !== undefined && branch !== here) {
        owners.set(name, branch);
      }
    }
  }
  return { here, settings: refs.map(({ database, file, key }) => ({ branch: owners.get(database) ?? null, database, file, key })) };
}

/** What to say of the settings that lead to another branch's database, one line for each database. `here`: the branch this worktree is on. */
export function otherBranchLines(here: string | null, settings: OtherSetting[]): string[] {
  const others = settings.filter(({ branch }) => branch !== null);
  return [...new Set(others.map(({ database }) => database))].map((database) => {
    const refs = others.filter((ref) => ref.database === database);
    const places = [...new Set(refs.map(({ file }) => file))].map((file) => {
      const keys = refs.filter((ref) => ref.file === file).map(({ key }) => key);
      return `${keys.join(" and ")} in ${file}`;
    });
    const on = here === null ? "on a detached HEAD" : `on ${here}`;
    return `you're ${on}, but ${places.join(" and ")} ${refs.length === 1 ? "leads" : "lead"} to ${database}, the database of ${refs[0].branch}`;
  });
}
