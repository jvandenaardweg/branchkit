/**
 * Whose database this worktree's env files lead to. After `git switch` they still name the one of the branch that
 * was checked out before, and an app that is started without `branchkit run` writes to that without a word.
 */
import { dirname } from "node:path";

import { branchNow } from "@branchkit/core/branch-id";
import { envFileProblem } from "@branchkit/core/env-injection";
import { listBranchDbs } from "@branchkit/node/checkout";
import { listLocalBranches, readWorktreeIdentity } from "@branchkit/node/worktree-link";

import { familyAt } from "./actions/env-files";
import type { CliContext } from "./context";
import { type EnvRef, isOtherMode, type LookedAt, scanEnvFiles } from "./env-refs";

/** A setting that leads to another database of the project than the one this worktree uses. */
export interface OtherSetting extends Pick<EnvRef, "database" | "file" | "key"> {
  /** The other branch whose database that is; null for the base, and when there is no telling. */
  branch: string | null;
  /** The host that it names the database on, when that is one that a container knows: such a setting is never changed. */
  host?: string;
}

interface OtherSettings {
  /** The branch this worktree is on, read only when a setting can be another branch's. */
  here: string | null;
  /** Those of `settings` that can lead an app to the base: `new` can change them, or no file beside them sets the same variable to something else. */
  onBase: OtherSetting[];
  settings: OtherSetting[];
}

/** The settings in this worktree's env files that don't lead to `expected`. `family`: {@link familyAt} it, when known. */
export async function otherSettings(context: CliContext, expected: string, family?: LookedAt): Promise<OtherSettings> {
  const { ctx, naming, worktreePath } = context;
  const scans = scanEnvFiles(worktreePath, family ?? (await familyAt(context, expected)));
  const all = [...scans.values()].flatMap((scan) => scan.refs);
  const refs = all.filter((ref) => ref.database !== expected);
  // A file that git tracks keeps the base, with the branch's database in an env file beside it. One that can be changed was
  // added since: `new` changes those, and an app that only reads that file is on the base.
  const toBase = refs.filter((ref) => ref.database === naming.baseDbName && !isOtherMode(ref.file));
  const fixed = new Set([...new Set(toBase.map(({ file }) => file))].filter((file) => envFileProblem(worktreePath, file) !== null));

  const isOverridden = ({ file, key }: EnvRef): boolean =>
    fixed.has(file) &&
    [...scans].some(
      ([other, { keys, refs: found }]) =>
        !isOtherMode(other) &&
        dirname(other) === dirname(file) &&
        keys.has(key) &&
        found.findLast((ref) => ref.key === key)?.database !== naming.baseDbName
    );

  const onBase = toBase.filter((ref) => !isOverridden(ref));
  const owners = new Map<string, string>();
  let here: string | null = null;

  if (refs.some((ref) => ref.database !== naming.baseDbName)) {
    const [identity, dbs, localBranches] = await Promise.all([
      readWorktreeIdentity(worktreePath),
      listBranchDbs(ctx.connector, naming, worktreePath),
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

  const settingOf = ({ database, file, key }: EnvRef): OtherSetting => ({ branch: owners.get(database) ?? null, database, file, key });

  const inContainers = [...scans.values()]
    .flatMap((scan) => scan.inContainers)
    .filter((ref) => ref.database !== expected && !isOtherMode(ref.file));

  return {
    here,
    onBase: onBase.map(settingOf),
    settings: [...refs.map(settingOf), ...inContainers.map((ref) => ({ ...ref, branch: null }))],
  };
}

/** `DATABASE_URL and DIRECT_URL in .env lead`. */
function placesOf(refs: OtherSetting[]): string {
  const places = [...new Set(refs.map(({ file }) => file))].map((file) => {
    const keys = refs.filter((ref) => ref.file === file).map(({ key }) => key);

    return `${keys.join(" and ")} in ${file}`;
  });

  return `${places.join(" and ")} ${refs.length === 1 ? "leads" : "lead"}`;
}

/** What to say of the settings that lead to the base (`onBase`) in a worktree that has a database of its own: one line, or none. */
export function onBaseLines(onBase: OtherSetting[]): string[] {
  return onBase.length === 0 ? [] : [`${placesOf(onBase)} to the shared ${onBase[0].database}`];
}

/** What to say of the settings for a container that lead to another database: `new` leaves those alone. A line for each host. */
export function inContainerLines(settings: OtherSetting[]): string[] {
  const where = ({ database, host }: OtherSetting): string => `${database} on the host "${host}"`;
  const refs = settings.filter(({ host }) => host !== undefined);

  return [...new Set(refs.map(where))].map(
    (place) => `${placesOf(refs.filter((ref) => where(ref) === place))} to ${place}, which Branchkit leaves alone`
  );
}

/** What to say of the settings that lead to `dbName`, which was dropped: one line, or none. */
export function goneLines(settings: OtherSetting[], dbName: string): string[] {
  const refs = settings.filter(({ database }) => database === dbName);

  return refs.length === 0 ? [] : [`${placesOf(refs)} to ${dbName}, which is gone`];
}

/** What to say of the settings that lead to another branch's database, one line for each database. `here`: the branch this worktree is on. `named`: it is that of a branch that was named. */
export function otherBranchLines(here: string | null, settings: OtherSetting[], named?: string): string[] {
  const others = settings.filter(({ branch }) => branch !== null);

  return [...new Set(others.map(({ database }) => database))].map((database) => {
    const refs = others.filter((ref) => ref.database === database);
    const on = here === null ? "you're on a detached HEAD, but" : `you're on ${here}, but`;

    return `${named === undefined ? on : `in the folder of ${named},`} ${placesOf(refs)} to ${database}, the database of ${refs[0].branch}`;
  });
}
