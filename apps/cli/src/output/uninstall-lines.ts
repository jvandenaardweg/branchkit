/** What `uninstall` says before its question and at the end. */
import { formatSize } from "@branchkit/core/format-size";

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

/** What to change in those, once it is gone. */
export const envLinesAfter = (envFiles: StaleEnv[], base: string, home: string): string[] =>
  section(
    `Change these yourself, or the app there finds no database. For your dev database, put ${base} in place of the name:`,
    envFiles.map((env) => `${placeOf(env, home)}: ${env.database}`)
  );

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
