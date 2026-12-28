/**
 * `branchkit changelog`: what the last update brought, or what changed since the version that is named. It comes from inside the program, so it
 * needs no connection, and says nothing about versions that are not installed: `update --check` does.
 */
import { changesSince, ownChangelog } from "../changelog";
import { type Globals, type Io, print } from "../io";
import { changeLines } from "../output/changelog-lines";
import { updatedFrom } from "../update-notice";
import { VERSION } from "../version";

export function runChangelog(globals: Globals, io: Io, named: string | undefined): void {
  const versions = ownChangelog();
  const from = named ?? updatedFrom();
  const changes = from === null ? versions.slice(0, 1) : changesSince(versions, from);
  const text = changes.length === 0 ? `nothing changed since ${from}: this is branchkit ${VERSION}` : changeLines(changes).join("\n");

  print(globals, io, { from, to: VERSION, changes }, text);
}
