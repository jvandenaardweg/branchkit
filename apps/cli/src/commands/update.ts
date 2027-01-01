/**
 * `branchkit update`: install the newest Branchkit, and show what changed since this version, also in the versions it skips.
 * With --check it only shows that, or what the last update brought when there is nothing newer. It asks nothing, unless something no longer works as it did.
 */
import { isRefusalError, RefusalError } from "@branchkit/core/errors";

import { changesIn, type VersionChanges } from "../changelog";
import { confirmed, type Globals, type Io, print } from "../io";
import { breakingLayout } from "../output/changelog-lines";
import { whileLoading } from "../output/loading";
import { plural } from "../output/text";
import { painter } from "../output/text-width";
import { assertManaged, canBecomeProgram, fetchLatest, installRelease, isNewer } from "../update";
import { runsForAgent } from "../update-notice";
import { VERSION } from "../version";
import { changesText, lastUpdate } from "./changelog";

/** What breaks, above the question. It goes to stderr, which can be a file while stdout is a terminal. */
function breakingText({ json }: Globals, { color, columns, loading }: Io, versions: VersionChanges[]): string {
  if (json || columns === undefined || loading === undefined || runsForAgent()) {
    return versions.flatMap(({ breaking }) => breaking.map((item) => `\n- ${item}`)).join("");
  }

  return `\n\n${breakingLayout(versions, color, columns).join("\n")}\n`;
}

export async function runUpdate(globals: Globals, io: Io, { check }: { check?: boolean }): Promise<void> {
  const release = await fetchLatest();
  const newest = `branchkit ${VERSION} is the newest version`;
  const becomesProgram = canBecomeProgram(release);

  if (!isNewer(release.version, VERSION) && (check || !becomesProgram)) {
    const notes = becomesProgram ? ["`branchkit update` replaces it with the version that needs no Node"] : [];

    const last = check ? lastUpdate() : null;
    const brought = last === null || last.changes.length === 0 ? [] : ["What the last update brought:", changesText(io, last.changes)];

    print(
      globals,
      io,
      { from: VERSION, to: VERSION, updated: false, changes: [], lastUpdate: last, notes },
      [newest, ...notes, ...brought].join("\n\n")
    );

    return;
  }

  const changes = changesIn(release);

  const show = (updated: boolean, title: string, notes: string[]): void => {
    const text = [title, changesText(io, changes), notes.join("\n")].filter((part) => part !== "").join("\n\n");

    print(globals, io, { from: VERSION, to: release.version, updated, changes, lastUpdate: null, notes }, text);
  };

  if (check) {
    show(false, painter(io.color)("green", `branchkit ${release.version} is available, this is ${VERSION}`), []);

    return;
  }

  // First: a yes to what can't be installed is worth nothing.
  assertManaged();
  const breaking = changes.flatMap((version) => version.breaking).length;

  if (breaking > 0 && !globals.yes) {
    const what = `branchkit ${release.version} has ${plural(breaking, "breaking change")}`;

    io.err(`${what}:${breakingText(globals, io, changes)}`);

    const agreed = await confirmed(globals, io, `This replaces branchkit ${VERSION}.`).catch((error: unknown) => {
      if (!isRefusalError(error)) {
        throw error;
      }

      if (globals.json) {
        show(false, "", []);
      }

      throw new RefusalError(`${what}: show the user what changes, and pass --yes once they agree`, { code: "NEEDS_YES" });
    });

    if (!agreed) {
      return;
    }
  }

  const { notes, updated } = await whileLoading(io, `→ download branchkit ${release.version}`, () => installRelease(release));
  const done = becomesProgram ? `installed branchkit ${VERSION} again` : `updated branchkit ${VERSION} to ${release.version}`;

  show(updated, updated ? done : newest, notes);
}
