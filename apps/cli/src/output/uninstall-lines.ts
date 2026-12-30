/** What `uninstall` says: short before its question and at the end, and all of it for a dry run. */
import { formatSize } from "@branchkit/core/format-size";

import type { Part } from "../actions/parts";
import type { DoomedDb, OtherProject, StaleEnv } from "../actions/uninstall";
import { escaped, formatAge, plural, tilde } from "./text";
import { table } from "./text-width";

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
  section(`Put ${base} back in these env files, or the app there finds no database:`, envRows(envFiles, home));

/** The projects that lose Branchkit with it. */
export const projectLines = (projects: OtherProject[], home: string): string[] =>
  section(
    "Other projects on this server still use Branchkit. Their databases and setup stay, so run `branchkit uninstall` there first:",
    projects.map(({ base, paths }) => [base, ...paths.map((path) => tilde(path.replace(/\/\.git$/, ""), home))].join(" · "))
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

/** What is not of a branch that is listed: a line for each kind. */
function otherDbs(databases: DoomedDb[], base: string): string[] {
  const branches = new Set(databases.filter(({ kind }) => kind === "branch").map(({ name }) => name));
  const alone = databases.filter(({ checkpointOf, kind }) => kind === "checkpoint" && !branches.has(String(checkpointOf)));
  const backups = databases.filter(({ kind }) => kind === "backup");
  const copies = databases.filter(({ kind }) => kind === "copy");

  const lines = [
    alone.length > 0 && [`${plural(alone.length, "checkpoint")} of databases that are gone`, ...sizeOf(alone)],
    backups.length > 0 && [`${plural(backups.length, "backup")} of ${base}`, ...sizeOf(backups), ...daysOf(backups)],
    copies.length > 0 && [`${plural(copies.length, "copy", "copies")} that Branchkit works with`, ...sizeOf(copies)],
  ];

  return lines.flatMap((facts) => (facts === false ? [] : [facts.join(" · ")]));
}

/** `parts` in one line, each kind once. */
export const shortParts = (parts: Part[]): string => [...new Set(parts.map(({ short }) => short))].join(", ");

/** What goes, by branch: enough to say yes or no to. */
export function shortLines(databases: DoomedDb[], parts: Part[], envFiles: StaleEnv[], base: string, home: string): string[] {
  const branches = databases
    .filter(({ kind }) => kind === "branch")
    .map((db) => {
      const { branch, name, otherClone } = db;
      const clone = otherClone === null ? [] : [`of another clone: ${tilde(otherClone, home)}`];

      return [escaped(branch ?? "(no branch)"), escaped([name, ...sizeOf([db]), ...checkpointsOf(databases, name), ...clone].join(" · "))];
    });

  return [
    ...section("Drops the databases of these branches:", branches.length === 0 ? [] : table(branches).split("\n")),
    ...section(branches.length === 0 ? "Removes:" : "Also removes:", [
      ...otherDbs(databases, base),
      ...(parts.length === 0 ? [] : [shortParts(parts)]),
    ]),
    ...section("Your env files stay as they are, so you change these yourself afterwards:", envRows(envFiles, home)),
  ];
}
