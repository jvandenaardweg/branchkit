/**
 * `branchkit changelog`: what changed in the installed version, or since an earlier one. It comes from inside the program, so it
 * needs no connection, and says nothing about versions that are not installed: `update --check` does.
 */
import { changesSince, ownChangelog } from "../changelog";
import { type Globals, type Io, print } from "../io";
import { changeLines } from "../output/changelog-lines";
import { VERSION } from "../version";

export function runChangelog(globals: Globals, io: Io, since: string | undefined): void {
  const versions = ownChangelog();
  const changes = since === undefined ? versions.slice(0, 1) : changesSince(versions, since);
  const text = changes.length === 0 ? `nothing changed since ${since}: this is branchkit ${VERSION}` : changeLines(changes).join("\n");
  print(globals, io, { from: since ?? null, to: VERSION, changes }, text);
}
