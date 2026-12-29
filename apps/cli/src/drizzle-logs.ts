/**
 * Where Drizzle notes the migrations that it ran, also when `drizzle.config.ts` gives that table another name. Branchkit doesn't read
 * that file: it is code, which can do anything. What is in a table tells.
 */
import { DrizzleMigrationAdapter, type DrizzleLogs, findDrizzleLogs } from "@branchkit/core/adapters/drizzle";
import { askGit } from "@branchkit/node/git";

import type { CliContext } from "./context";
import { uncheckedDrizzle } from "./migration-folders";

interface FoundLogs extends DrizzleLogs {
  /** Drizzle's folders that Branchkit doesn't check, when a table can be the log of one: what is in that is no data, so what differs in it has to be told. */
  unchecked: DrizzleMigrationAdapter[];
}

/** Whether one of the checkouts at `dirs` has a config of Drizzle. */
async function hasDrizzleConfig(dirs: string[]): Promise<boolean> {
  const listed = await Promise.all(
    dirs.map((dir) => askGit(dir, "ls-files", "--cached", "--others", "--exclude-standard", "--", ":(glob)**/drizzle*.config.*"))
  );

  return listed.some(Boolean);
}

/** Those of the base and of the database `name`. `dirs`: the checkouts to read migrations from. */
export async function findLogs(context: CliContext, name: string, dirs: string[]): Promise<FoundLogs> {
  const { ctx, naming } = context;
  const checked = ctx.migrations instanceof DrizzleMigrationAdapter ? [ctx.migrations] : [];
  const unchecked: DrizzleMigrationAdapter[] = [];

  const { logs, unsure } = await findDrizzleLogs(ctx.connector, [naming.baseDbName, name], async () => {
    unchecked.push(...(await uncheckedDrizzle(context, dirs)).map((folder) => new DrizzleMigrationAdapter(folder, undefined, false)));

    return Promise.all([...checked, ...unchecked].map((folder) => folder.readLocal(dirs)));
  });

  // In a project without Drizzle, it is one of the project itself.
  const usesDrizzle = unsure.length > 0 && (checked.length + unchecked.length > 0 || (await hasDrizzleConfig(dirs)));

  return { logs, unchecked, unsure: usesDrizzle ? unsure : [] };
}
