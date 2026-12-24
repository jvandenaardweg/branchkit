/**
 * `branchkit update`: install the newest Branchkit, and show what changed since this version, also in the versions it skips.
 * With --check it only shows that. It asks nothing, unless something no longer works as it did.
 */
import { isRefusalError, RefusalError } from "@branchkit/core/errors";

import { changesIn } from "../changelog";
import { confirmed, type Globals, type Io, print } from "../io";
import { changeLines } from "../output/changelog-lines";
import { whileLoading } from "../output/loading";
import { plural } from "../output/text";
import { painter } from "../output/text-width";
import { assertManaged, canBecomeProgram, fetchLatest, installRelease, isNewer } from "../update";
import { VERSION } from "../version";

export async function runUpdate(globals: Globals, io: Io, { check }: { check?: boolean }): Promise<void> {
  const release = await fetchLatest();
  // An older release has nothing for this one, also not a program.
  const becomesProgram = release.version === VERSION && canBecomeProgram(release);
  if (!(isNewer(release.version, VERSION) || (becomesProgram && !check))) {
    const result = { from: VERSION, to: VERSION, updated: false, changes: [], notes: [] };
    const more = becomesProgram ? ". `branchkit update` replaces it with the program that needs no Node" : "";
    print(globals, io, result, `branchkit ${VERSION} is the newest version${more}`);
    return;
  }
  const changes = changesIn(release);
  const show = (updated: boolean, title: string, notes: string[]): void => {
    const text = [title, changeLines(changes).join("\n"), notes.join("\n")].filter((part) => part !== "").join("\n\n");
    print(globals, io, { from: VERSION, to: release.version, updated, changes, notes }, text);
  };
  if (check) {
    show(false, painter(io.color)("green", `branchkit ${release.version} is available, this is ${VERSION}`), []);
    return;
  }

  // First: a yes to what can't be installed is worth nothing.
  assertManaged();
  const breaking = changes.flatMap((version) => version.breaking);
  if (breaking.length > 0 && !globals.yes) {
    const what = `branchkit ${release.version} has ${plural(breaking.length, "breaking change")}`;
    io.err([`${what}:`, ...breaking.map((item) => `- ${item}`)].join("\n"));
    const agreed = await confirmed(globals, io, `This replaces branchkit ${VERSION}.`).catch((error: unknown) => {
      if (!isRefusalError(error)) {
        throw error;
      }
      if (globals.json) {
        show(false, "", []);
      }
      throw new RefusalError(`${what}: show the user what changes, and pass --yes once they agree`);
    });
    if (!agreed) {
      return;
    }
  }
  const notes = await whileLoading(io, `→ download branchkit ${release.version}`, () => installRelease(release));
  show(true, becomesProgram ? `installed branchkit ${VERSION} again` : `updated branchkit ${VERSION} to ${release.version}`, notes);
}
