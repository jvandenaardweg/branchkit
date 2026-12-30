/** What `uninstall` says: short before its question and at the end, and all of it for a dry run. */
import { formatSize } from "@branchkit/core/format-size";
import type { ProjectDbKind } from "@branchkit/core/worktree-ops";

import type { Part } from "../actions/parts";
import type { DoomedDb, OtherProject, StaleEnv } from "../actions/uninstall";
import { escaped, formatAge, plural, tilde } from "./text";
import { type Paint, table } from "./text-width";

/** `lines` under a heading, with an empty line before that; nothing without any. */
export const section = (heading: string, lines: string[]): string[] =>
  lines.length === 0 ? [] : ["", heading, ...lines.map((line) => `  ${escaped(line)}`)];

function aboutDb({ branch, checkpoint, createdAt, kind, otherClone, sizeBytes }: DoomedDb, home: string, now: number): string {
  const what = {
    backup: null,
    branch: branch === null ? null : `branch ${branch}`,
    checkpoint: `checkpoint "${checkpoint}"`,
    copy: "a copy to work with",
  }[kind];

  const facts = [
    what,
    sizeBytes === null ? null : formatSize(sizeBytes),
    createdAt === null ? null : `made ${kind === "backup" ? `${createdAt.slice(0, 10)}, ` : ""}${formatAge(createdAt, now)}`,
    otherClone === null ? null : `of another clone: ${tilde(otherClone, home)}`,
  ];

  return facts.filter((fact) => fact !== null).join(" · ");
}

const listDbs = (dbs: DoomedDb[], home: string, now: number): string[] =>
  dbs.length === 0 ? [] : table(dbs.map((db) => [escaped(db.name), escaped(aboutDb(db, home, now))])).split("\n");

/** Every database that goes, the backups of the base apart. */
export function databaseLines(databases: DoomedDb[], base: string, home: string, now: number): string[] {
  const isBackup = ({ kind }: DoomedDb): boolean => kind === "backup";

  return [
    ...section(
      "Drops these databases:",
      listDbs(
        databases.filter((db) => !isBackup(db)),
        home,
        now
      )
    ),
    ...section(`Drops these backups of ${base} too, which a promote made:`, listDbs(databases.filter(isBackup), home, now)),
  ];
}

const placeOf = ({ file, keys }: StaleEnv, home: string): string => `${keys.join(" and ")} in ${tilde(file, home)}`;

/** The env files that are left alone, before anything is dropped. */
export const envLinesBefore = (envFiles: StaleEnv[], home: string): string[] =>
  section(
    "Leaves these settings alone, which lead to a database that is gone then:",
    envFiles.map((env) => `${placeOf(env, home)}: ${env.database}`)
  );

/** Those files, one on a line. */
const envRows = (envFiles: StaleEnv[], home: string): string[] => envFiles.map((env) => placeOf(env, home));

/** What to change in those, once it is gone. */
export const envLinesAfter = (envFiles: StaleEnv[], base: string, home: string): string[] =>
  section(`Put ${base} back in:`, envRows(envFiles, home));

const projectName = ({ base, paths }: OtherProject, home: string): string =>
  [base, ...paths.map((path) => tilde(path.replace(/\/\.git$/, ""), home))].join(" · ");

/** The projects that lose Branchkit with it. */
export const projectLines = (projects: OtherProject[], home: string): string[] =>
  section(
    "Other projects on this server still use Branchkit. Their databases and setup stay, so run `branchkit uninstall` there first:",
    projects.map((project) => projectName(project, home))
  );

/** `3 databases and 1 backup`. */
export function countDbs(databases: DoomedDb[]): string {
  const backups = databases.filter(({ kind }) => kind === "backup").length;
  const others = databases.length - backups;

  return [...(others > 0 ? [plural(others, "database")] : []), ...(backups > 0 ? [plural(backups, "backup")] : [])].join(" and ");
}

/** The size of all of `dbs`, as far as it is known. */
function sizeOf(dbs: DoomedDb[]): string[] {
  const bytes = dbs.reduce((sum, { sizeBytes }) => sum + Number(sizeBytes ?? 0), 0);

  return bytes === 0 ? [] : [formatSize(bytes)];
}

/** `2 checkpoints`, for those of the database `name`. */
function checkpointsOf(databases: DoomedDb[], name: string): string[] {
  const { length } = databases.filter(({ checkpointOf }) => checkpointOf === name);

  return length === 0 ? [] : [plural(length, "checkpoint")];
}

/** The days on which `backups` were made. */
function daysOf(backups: DoomedDb[]): string[] {
  const days = backups.flatMap(({ createdAt }) => (createdAt === null ? [] : [createdAt.slice(0, 10)])).toSorted();

  return days.length === 0 ? [] : [[...new Set([days[0], days[days.length - 1]])].join(" to ")];
}

/** `parts` in one line, each kind once. */
export const shortParts = (parts: Part[]): string => [...new Set(parts.map(({ short }) => short))].join(", ");

/** What goes, a line for each branch and each kind of the rest: enough to say yes or no to. `lost`: what only a database has. */
export function shortRows(databases: DoomedDb[], parts: Part[], lost: ReadonlyMap<string, string>, home: string, paint: Paint): string[] {
  const of = (wanted: ProjectDbKind): DoomedDb[] => databases.filter(({ kind }) => kind === wanted);
  const [backups, branches, copies] = [of("backup"), of("branch"), of("copy")];
  const alone = of("checkpoint").filter(({ checkpointOf }) => !branches.some(({ name }) => name === checkpointOf));

  const setup = [...(copies.length > 0 ? [plural(copies.length, "copy", "copies")] : []), ...parts.map(({ short }) => short)];

  const rows = [
    ...branches.map((db) => {
      const { branch, name, otherClone } = db;
      const clone = otherClone === null ? [] : [`of another clone: ${tilde(otherClone, home)}`];
      const facts = [...sizeOf([db]), ...checkpointsOf(databases, name), ...clone].map(escaped);
      const only = lost.get(name);

      return [branch ?? name, [...facts, ...(only === undefined ? [] : [paint("yellow", escaped(only))])].join(" · ")];
    }),
    ...(alone.length > 0 ? [[plural(alone.length, "checkpoint"), [...sizeOf(alone), "of a database that is gone"].join(" · ")]] : []),
    ...(backups.length > 0 ? [[plural(backups.length, "backup"), [...sizeOf(backups), ...daysOf(backups)].join(" · ")]] : []),
    ...(setup.length > 0 ? [["the setup", escaped([...sizeOf(copies), [...new Set(setup)].join(", ")].join(" · "))]] : []),
  ];

  return table(rows.map(([label, facts]) => [`  ${escaped(label)}`, facts])).split("\n");
}

const MAX_FILES = 3;

/** What stays, and which env files have to change then. */
export function staysLine(envFiles: StaleEnv[], base: string, home: string): string {
  const files = [...new Set(envFiles.map(({ file }) => tilde(file, home)))];
  const more = files.length > MAX_FILES ? [`and ${files.length - MAX_FILES} more`] : [];
  const stale = files.length === 0 ? "" : `. Put ${base} back afterwards in ${[...files.slice(0, MAX_FILES), ...more].join(", ")}`;

  return escaped(`Keeps ${base} and your env files${stale}`);
}

/** Who else needs Branchkit, on one line; none when nobody does. */
export const usedByLines = (projects: OtherProject[], home: string): string[] =>
  projects.length === 0 ? [] : [escaped(`Branchkit is still used by ${projects.map((project) => projectName(project, home)).join(", ")}`)];
