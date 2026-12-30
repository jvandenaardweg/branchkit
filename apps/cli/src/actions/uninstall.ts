/**
 * What Branchkit made and keeps for one project: finding all of it, and taking it away. The base and its data stay, and so do the
 * user's env files and what the team shares through git: those are only named.
 */
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { kindOf } from "@branchkit/core/db-meta";
import { CodedError, RefusalError } from "@branchkit/core/errors";
import { type DbWithMeta, SEVERAL_REPOS } from "@branchkit/core/worktree-link";
import { parseBackupTimestamp } from "@branchkit/core/worktree-naming";
import { dropProjectDbs, forgetBase, listProjectDbs, type ProjectDb, type ProjectDbKind, step } from "@branchkit/core/worktree-ops";
import { listWorktrees } from "@branchkit/node/git";
import { databaseSizeBytes } from "@branchkit/node/pg-client";
import { isAskedBase, removeCounters } from "@branchkit/node/shared-counters";
import { forgetClone, readCloneRecords } from "@branchkit/node/worktree-link";

import { notedIn } from "../agents";
import type { CliContext, RepoPlace } from "../context";
import { findEnvRefs } from "../env-refs";
import { findHook, removeOwnHook } from "../git-hook";
import { plural, tilde } from "../output/text";
import { SETTINGS_FILENAME } from "../settings";
import { familyAt } from "./env-files";
import { type NotRemoved, notRemoved, type Part, wholePart } from "./parts";

/** A database that goes. */
export interface DoomedDb {
  /** The branch of a branch database, when that is recorded. */
  branch: string | null;
  /** The label of a checkpoint. */
  checkpoint: string | null;
  /** The database that a checkpoint is of. */
  checkpointOf: string | null;
  createdAt: string | null;
  kind: ProjectDbKind;
  name: string;
  /** The git folder of another clone that it belongs to. */
  otherClone: string | null;
  sizeBytes: number | null;
}

/** Settings in an env file that lead to a database that is gone after this. Never with their value, which has a password. */
export interface StaleEnv {
  database: string;
  file: string;
  keys: string[];
}

/** Another project on the same server that uses Branchkit. */
export interface OtherProject {
  base: string;
  /** Where its clones are, as far as its databases say. */
  paths: string[];
}

export interface ProjectDbs {
  databases: DoomedDb[];
  envFiles: StaleEnv[];
  /** Databases that stay, with why. */
  kept: string[];
  projects: OtherProject[];
}

/** The git folder of the clone in a database's `worktreeRepo`. */
const cloneOf = ({ meta: { worktreeRepo } }: DbWithMeta): string | null =>
  worktreeRepo === undefined || worktreeRepo === SEVERAL_REPOS ? null : worktreeRepo.slice(worktreeRepo.indexOf("@") + 1);

/** Every base but `own` that has a snapshot, with the clones that the branches from it name. */
function otherProjects(all: DbWithMeta[], own: string): OtherProject[] {
  const snapshots = all.filter(({ meta }) => kindOf(meta) === "snapshot" && meta.clonedFrom !== undefined && meta.clonedFrom !== own);
  const bases = [...new Set(snapshots.map(({ meta }) => String(meta.clonedFrom)))];

  return bases.map((base) => {
    const names = new Set(snapshots.filter(({ meta }) => meta.clonedFrom === base).map(({ name }) => name));
    const clones = all.filter(({ meta }) => names.has(String(meta.clonedFrom))).map(cloneOf);

    return { base, paths: [...new Set(clones)].filter((path) => path !== null) };
  });
}

/** The settings in the env files of all worktrees that lead to one of `gone`, or to a branch database that is not there any more. */
async function staleEnvs(context: CliContext, all: DbWithMeta[], gone: ReadonlySet<string>): Promise<StaleEnv[]> {
  const stays = new Set([context.naming.baseDbName, ...all.map(({ name }) => name).filter((name) => !gone.has(name))]);
  const found = new Map<string, StaleEnv>();

  for (const { path } of await listWorktrees(context.mainWorktreeRoot)) {
    for (const { database, file, key } of findEnvRefs(path, await familyAt(context, undefined, path))) {
      if (!stays.has(database)) {
        const at = join(path, file);
        const id = `${at}\n${database}`;

        found.set(id, { database, file: at, keys: [...(found.get(id)?.keys ?? []), key] });
      }
    }
  }

  return [...found.values()];
}

/** How to have a protected database dropped after all. */
const unprotectText = ({ kind, name }: ProjectDb): string =>
  kind === "backup" ? `${name} in the list that \`branchkit\` opens` : `\`branchkit unprotect ${name}\``;

/** The databases that go, and who else notices. Refuses when one of them is protected. */
export async function findProjectDbs(context: CliContext, { commonDir, repo = null }: RepoPlace["identity"]): Promise<ProjectDbs> {
  const { ctx, naming } = context;
  const { all, needed, own, unsure } = await listProjectDbs(ctx.connector, naming, repo);
  const pinned = own.filter(({ meta }) => meta.protectedAt !== undefined);

  if (pinned.length > 0) {
    throw new RefusalError(
      `${plural(pinned.length, "database is", "databases are")} protected, so nothing is done: ${pinned.map(({ name }) => name).join(", ")}. If it can go, unprotect it first: ${pinned.map(unprotectText).join(", ")}`,
      { code: "PROTECTED" }
    );
  }

  const databases = await Promise.all(
    own.map(async (db): Promise<DoomedDb> => {
      const { kind, meta, name } = db;
      const clone = cloneOf(db);

      return {
        branch: meta.worktreeBranch ?? null,
        checkpoint: meta.checkpointName ?? null,
        checkpointOf: meta.checkpointOf ?? null,
        createdAt: (kind === "backup" ? parseBackupTimestamp(name, naming) : meta.clonedAt) ?? null,
        kind,
        name,
        otherClone: clone === commonDir ? null : clone,
        sizeBytes: await databaseSizeBytes(ctx.connector, name),
      };
    })
  );

  return {
    databases,
    kept: [
      ...(unsure === null ? [] : unsure.names.map((name) => `${name}: it can be of another project, whose base is ${unsure.base}`)),
      ...needed.map((name) => `${name}: a database that stays began with it, and a merge needs that`),
    ],
    envFiles: await staleEnvs(context, all, new Set(own.map(({ name }) => name))),
    projects: otherProjects(all, naming.baseDbName),
  };
}

/** Drop those databases. */
export async function dropAll(
  { ctx }: CliContext,
  { repo = null }: RepoPlace["identity"],
  names: string[]
): Promise<{ dropped: string[]; failed: NotRemoved[] }> {
  if (names.length === 0) {
    return { dropped: [], failed: [] };
  }

  const { dropped, failed } = await step(ctx, "uninstall", `drop ${plural(names.length, "database")}`, () =>
    dropProjectDbs(ctx, repo, names)
  );

  return { dropped, failed: failed.map(({ error, name }) => notRemoved(name, error)) };
}

/** What is in the base itself, for once the other databases are gone. */
export async function partsInBase({ connectionStringForDb, ctx, naming }: CliContext): Promise<Part[]> {
  const { baseDbName } = naming;
  const url = connectionStringForDb(baseDbName);
  const { all } = await listProjectDbs(ctx.connector, naming, null);
  const short = `the notes in ${baseDbName}`;
  const hasRecord = all.some(({ meta, name }) => name === baseDbName && kindOf(meta) === "base");

  return [
    ...((await isAskedBase(url, baseDbName))
      ? [{ name: `the function in ${baseDbName} that gave branches their ids`, short, remove: () => removeCounters(url, baseDbName) }]
      : []),
    ...(hasRecord ? [wholePart(`the note on ${baseDbName} about its last promote or merge`, short, () => forgetBase(ctx))] : []),
  ];
}

async function removeFoundHook(repoDir: string): Promise<void> {
  if (!(await removeOwnHook(repoDir))) {
    throw new CodedError(`could not write to the git config of ${repoDir}`, { code: "GIT_CONFIG" });
  }
}

/** What is in the git folder of the clone. The setup goes last: after a failure, that still says where the base is. */
export async function partsInGit({ identity, mainWorktreeRoot, settingsFile }: RepoPlace): Promise<Part[]> {
  const [records, hook] = await Promise.all([readCloneRecords(mainWorktreeRoot), findHook(mainWorktreeRoot)]);
  const shown = tilde(identity.commonDir, homedir());
  const short = "the setup in .git";

  return [
    ...(hook.isOwn ? [wholePart("the git hook", "the git hook", () => removeFoundHook(mainWorktreeRoot))] : []),
    ...(records.files.length + records.variables.length > 0
      ? [wholePart(`the ids of branches and worktrees in ${shown}`, short, () => forgetClone(mainWorktreeRoot, records))]
      : []),
    ...(existsSync(settingsFile)
      ? [{ ...wholePart(tilde(settingsFile, homedir()), short, () => rmSync(settingsFile, { force: true })), needsRest: true as const }]
      : []),
  ];
}

/** What a team can share through git, and so is theirs to remove. */
export async function sharedInGit({ mainWorktreeRoot }: RepoPlace): Promise<string[]> {
  const { byHand } = await findHook(mainWorktreeRoot);
  const at = (file: string): string => tilde(join(mainWorktreeRoot, file), homedir());

  return [
    ...notedIn(mainWorktreeRoot).map(
      (file) => `${at(file)}: it has a note for coding agents, from <!-- branchkit --> to <!-- /branchkit -->`
    ),
    ...(existsSync(join(mainWorktreeRoot, SETTINGS_FILENAME)) ? [`${at(SETTINGS_FILENAME)}: the settings that your team shares`] : []),
    ...(byHand === null ? [] : [`${tilde(byHand, homedir())}: it has a line with \`branchkit hook\``]),
  ];
}
