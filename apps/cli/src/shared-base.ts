/**
 * Who else uses the base, and what others left on it: what to know before the work here goes to the base too. It goes by what
 * is recorded, in git and on the base, and not by who is connected: an agent is only that while one of its commands runs.
 */
import { missingFrom } from "@branchkit/core/worktree-migrations";
import { findMainBranch, listTreeDirectories, readTreeFile } from "@branchkit/node/git";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import type { CliContext } from "./context";
import { few } from "./output/text";
import type { WorktreeUse } from "./project-tree";

/** A checkout, the primary one or a worktree. */
export type Place = Pick<WorktreeUse, "branch" | "path">;

/** A migration that ran on the base, and is not in the folder of this checkout. */
export interface MissingMigration {
  name: string;
  /** Committed on the main branch: this branch is only behind. */
  onMain: boolean;
  /** The other checkouts that have it. */
  worktrees: Place[];
}

export interface SharedBase {
  /** The other worktrees that chose the base, and the primary checkout while another branch than the main one uses it there. Null when that can't be told. */
  alsoOnBase: Place[] | null;
  /** Null when that can't be told. */
  missingMigrations: MissingMigration[] | null;
}

interface Tree {
  worktrees: WorktreeUse[];
}

type Checkouts = Pick<CliContext, "ctx" | "inPrimary" | "mainWorktreeRoot" | "naming" | "worktreePath">;

async function alsoOnBase({ inPrimary, mainWorktreeRoot, worktreePath }: Checkouts, worktrees: WorktreeUse[]): Promise<Place[]> {
  const others = worktrees.filter(({ path, usesBase }) => usesBase && path !== worktreePath).map(({ branch, path }) => ({ branch, path }));
  if (inPrimary) {
    return others;
  }
  const [{ branch, worksOnBase }, main] = await Promise.all([readWorktreeIdentity(mainWorktreeRoot), findMainBranch(mainWorktreeRoot)]);
  // The main branch always uses the base, which says nothing.
  return worksOnBase && branch !== null && main !== null && branch !== main.name ? [{ branch, path: mainWorktreeRoot }, ...others] : others;
}

async function missingMigrations(
  { ctx, mainWorktreeRoot, naming, worktreePath }: Checkouts,
  worktrees: WorktreeUse[]
): Promise<MissingMigration[] | null> {
  const { connector, migrations } = ctx;
  if (!migrations.guardsPromote) {
    return [];
  }
  const folders = [...new Set([worktreePath, mainWorktreeRoot, ...worktrees.map(({ path }) => path)])];
  const reader = { listTreeDirectories, readTreeFile };
  const main = await findMainBranch(mainWorktreeRoot);
  const onRef = main === null ? undefined : { reader, ref: main.ref, repoDir: mainWorktreeRoot };
  const [applied, here] = await Promise.all([
    migrations.listAppliedMigrations(connector, naming.baseDbName, folders, onRef),
    migrations.listOnDiskMigrations(worktreePath),
  ]);
  if (applied === null) {
    return null;
  }
  const missing = missingFrom(here, applied);
  if (missing.length === 0) {
    return [];
  }
  const { branch } = await readWorktreeIdentity(mainWorktreeRoot);
  const [onMain, others] = await Promise.all([
    main === null ? ([] as string[]) : migrations.listMigrationsOnRef(reader, mainWorktreeRoot, main.ref),
    Promise.all(
      [{ branch, path: mainWorktreeRoot }, ...worktrees]
        .filter(({ path }) => path !== worktreePath)
        .map(async (place) => ({ names: await migrations.listOnDiskMigrations(place.path), place }))
    ),
  ]);
  return missing.map((name) => ({
    name,
    onMain: onMain.includes(name),
    worktrees: others.filter(({ names }) => names.includes(name)).map(({ place }) => ({ branch: place.branch, path: place.path })),
  }));
}

/** What this checkout shares the base with. Never throws: no command depends on it. `tree`: what `placeTree` finds, or is looking for. */
export async function readSharedBase(context: Checkouts, tree: Promise<Tree> | Tree): Promise<SharedBase> {
  const look = async <T>(read: (context: Checkouts, worktrees: WorktreeUse[]) => Promise<T>): Promise<T | null> => {
    try {
      return await read(context, (await tree).worktrees);
    } catch {
      return null;
    }
  };
  const [others, missing] = await Promise.all([look(alsoOnBase), look(missingMigrations)]);
  return { alsoOnBase: others, missingMigrations: missing };
}

const nameOf = ({ branch, path }: Place): string => branch ?? path;

/** The checkouts that use the base too, by name; null when there are none, or that can't be told. */
export const alsoOnBaseText = ({ alsoOnBase: others }: SharedBase): string | null => (others?.length ? few(others.map(nameOf)) : null);

/** Drizzle records no names: a migration that is in no folder any more only has its hash. */
const shownName = ({ name }: MissingMigration): string => (/^[\da-f]{64}$/.test(name) ? `${name.slice(0, 12)}…` : name);

/** What to say of the migrations on the base that this folder lacks: a line for those of the main branch, and one for each group of checkouts that has the others. */
export function missingLines(base: string, { missingMigrations: missing }: SharedBase): string[] {
  const groups = new Map<string, MissingMigration[]>();
  for (const migration of missing ?? []) {
    const { onMain, worktrees } = migration;
    const pronoun = worktrees.length === 1 ? "has" : "have";
    const who = onMain ? "" : worktrees.length === 0 ? "no worktree here has" : `${few(worktrees.map(nameOf))} ${pronoun}`;
    groups.set(who, [...(groups.get(who) ?? []), migration]);
  }
  return [...groups].map(([who, found]) => {
    const [is, it] = found.length === 1 ? ["is", "it"] : ["are", "them"];
    const has = `${base} has ${few(found.map(shownName))}`;
    return who === ""
      ? `${has}, which ${is} on the main branch but not in this folder: merge the main branch into this one`
      : `${has}, which this folder lacks (${who} ${it}). Until this folder has ${it} too, a new migration here can fail or be skipped, also in a copy of ${base}`;
  });
}
