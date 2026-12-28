/**
 * The single provisioning entry point shared by the desktop app and the CLI:
 * ensure-or-create the worktree database, optionally its Prisma shadow, and
 * ALWAYS inject the connection into the worktree's env file — including when the
 * database already existed, so a re-run repairs an env file that a copy-files
 * convention (or a human) pointed back at the base database.
 *
 * Keeping clone + shadow + injection in one core orchestrator is what guarantees
 * a hook-triggered CLI run and an app action can never provision differently.
 */
import { type InjectionOutcome, type InjectionSettings, injectConnection, shadowKeyFor } from "./env-injection";
import type { WorktreeLink } from "./worktree-link";
import { createWorktreeDb, ensureShadowDb, ensureWorktreeDb, findShadowDb, type WorktreeOpsContext } from "./worktree-ops";

export interface ProvisionRequest {
  /** Connection string for a given database on the project's server. */
  connectionStringForDb(dbName: string): string;
  /** true = create (drop + re-clone); false = ensure (clone only if missing). */
  destructive: boolean;
  injection: InjectionSettings;
  /** Ties the database to its worktree (see worktree-link.ts); omitted, the provenance carries no link. */
  link?: WorktreeLink;
  /** Also provision `<dbName>_shadow` and inject SHADOW_<key>. */
  shadowDb: boolean;
  worktreePath: string;
}

/** The injection outcome plus the database that was provisioned. */
export interface ProvisionOutcome extends InjectionOutcome {
  dbName: string;
}

export async function provisionWorktreeDb(ctx: WorktreeOpsContext, dbName: string, req: ProvisionRequest): Promise<ProvisionOutcome> {
  if (req.shadowDb) {
    // Before anything is made: a refusal must not leave a database that the env file doesn't name.
    await findShadowDb(ctx, dbName);
  }

  if (req.destructive) {
    await createWorktreeDb(ctx, dbName, req.link);
  } else {
    await ensureWorktreeDb(ctx, dbName, req.link);
  }

  let shadowConnectionString: string | undefined;

  if (req.shadowDb) {
    const shadowName = await ensureShadowDb(ctx, dbName);

    shadowConnectionString = req.connectionStringForDb(shadowName);
  }

  const outcome = await injectConnection(req.injection, req.worktreePath, req.connectionStringForDb(dbName), shadowConnectionString);

  // wroteFile implies file mode with a key (injectConnection's own guard).
  if (outcome.wroteFile && req.injection.key) {
    const keys = [req.injection.key, ...(outcome.shadowConnectionString ? [shadowKeyFor(req.injection.key)] : [])].join(", ");

    ctx.onEvent({ type: "log", data: `wrote ${keys} to ${outcome.wroteFile}` });
  } else if (outcome.ranCommand) {
    // Command mode writes no file, so report the command instead (otherwise the
    // provision looks like it did nothing at the injection step).
    ctx.onEvent({ type: "log", data: `ran command: ${outcome.ranCommand}` });
  }

  return { dbName, ...outcome };
}
