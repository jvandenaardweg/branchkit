/** What `uninstall` says: short before its question and at the end, and all of it for a dry run. */
import { formatSize } from "@branchkit/core/format-size";

import type { DoomedDb, OtherProject, StaleEnv } from "../actions/uninstall";
import { escaped, formatAge, tilde } from "./text";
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

/** The folder of a clone, by its git folder. */
const placeName = (gitFolder: string, home: string): string => tilde(gitFolder.replace(/\/\.git$/, ""), home);

/** The projects that lose Branchkit with it. */
export const projectLines = (projects: OtherProject[], home: string): string[] =>
  section(
    "Other projects on this server still use Branchkit. Their databases and setup stay, so run `branchkit uninstall` there first:",
    projects.map(({ base, paths }) => [base, ...paths.map((path) => placeName(path, home))].join(" · "))
  );

const MAX_NAMES = 3;

/** `a, b and c`, and no more names than fit in a question. */
function listed(names: string[]): string {
  const shown = names.length > MAX_NAMES ? [...names.slice(0, MAX_NAMES), `${names.length - MAX_NAMES} more`] : names;

  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/** The databases that go, by name. `lost`: what only a database has. */
export function doomedRows(databases: DoomedDb[], lost: ReadonlyMap<string, string>, home: string, paint: Paint): string[] {
  const rows = databases.map(({ name, otherClone }) => {
    const only = lost.get(name);

    const facts = [
      ...(otherClone === null ? [] : [escaped(`of another clone: ${placeName(otherClone, home)}`)]),
      ...(only === undefined ? [] : [paint("yellow", escaped(only))]),
    ];

    return [`  ${escaped(name)}`, facts.join(" · ")];
  });

  return rows.length === 0 ? [] : table(rows).split("\n");
}

/** `, which ~/blog still uses`: who else needs Branchkit; empty when nobody does. */
export function usedByText(projects: OtherProject[], home: string): string {
  const names = projects.flatMap(({ base, paths }) => (paths.length === 0 ? [base] : paths.map((path) => placeName(path, home))));

  return names.length === 0 ? "" : `, which ${listed(names)} still ${names.length === 1 ? "uses" : "use"}`;
}
