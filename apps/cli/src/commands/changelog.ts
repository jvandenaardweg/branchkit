/**
 * `branchkit changelog`: what the last update brought, or what changed since the version that is named. It comes from inside the program, so it
 * needs no connection, and says nothing about versions that are not installed: `update --check` does.
 */
import { changesSince, ownChangelog, type VersionChanges } from "../changelog";
import { type Globals, type Io, print } from "../io";
import { changeLayout, changeLines } from "../output/changelog-lines";
import { runsForAgent, updatedFrom } from "../update-notice";
import { VERSION } from "../version";

/** What changed, for who reads it: laid out for a person at a terminal, plain lines for a script, a file or an agent. */
export const changesText = ({ color, columns }: Io, versions: VersionChanges[]): string =>
  (columns === undefined || runsForAgent() ? changeLines(versions) : changeLayout(versions, color, columns)).join("\n");

export function runChangelog(globals: Globals, io: Io, named: string | undefined): void {
  const versions = ownChangelog();
  const from = named ?? updatedFrom();
  const changes = from === null ? versions.slice(0, 1) : changesSince(versions, from);
  const text = changes.length === 0 ? `nothing changed since ${from}: this is branchkit ${VERSION}` : changesText(io, changes);

  print(globals, io, { from, to: VERSION, changes }, text);
}
