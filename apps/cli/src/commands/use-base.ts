/**
 * `branchkit use-base`: this worktree stays on the base.
 */
import { chooseBase, onBaseAnyhow } from "../actions/branch-db";
import { locateRepo } from "../context";
import { folderOf, type Globals, type Io, print } from "../io";
import { escaped } from "../output/text";
import { placeTree } from "../project-tree";
import { alsoOnBaseText, missingLines, readSharedBase, type SharedBase } from "../shared-base";
import { rememberUrl, reportRedirect, withTarget } from "./target";

/** What to know of the base now that it is chosen: who uses it too, and what others left on it. */
function sharedLines(base: string, shared: SharedBase): string[] {
  const others = alsoOnBaseText(shared);
  const [use, them] = shared.alsoOnBase?.length === 1 ? ["uses", "it"] : ["use", "them"];
  return [
    ...(others === null ? [] : [`${others} also ${use} ${base}, so a migration or a bulk change here reaches ${them} too`]),
    ...missingLines(base, shared),
  ];
}

/** `use-base` — keep this worktree on the shared base database, and remember that so nothing asks again. */
export async function runUseBase(globals: Globals, io: Io): Promise<void> {
  const place = await locateRepo(folderOf(globals));
  await withTarget({ ...globals, place: { ...place, identity: onBaseAnyhow(place.identity) } }, io, async (target) => {
    const { checkout, naming } = target;
    const { baseDbName } = naming;
    const refusal = "refusal" in checkout ? checkout.refusal : null;
    const redirect = await chooseBase(target, checkout);
    reportRedirect(redirect, baseDbName, io);
    rememberUrl(target, globals);
    const shared = await readSharedBase(target, placeTree(target));
    print(
      globals,
      io,
      { ...shared, changed: redirect.changed, database: baseDbName, left: redirect.left },
      checkout.identity.isPrimary
        ? `this checkout uses the base database ${baseDbName}. Nothing is remembered: every branch here uses it, until \`branchkit new\` gives one a database of its own`
        : `this worktree uses the shared ${baseDbName}${refusal === null ? " — `branchkit new` gives it its own database" : `. It can't get its own: ${escaped(refusal.message)}`}`
    );
    for (const line of sharedLines(baseDbName, shared)) {
      io.err(escaped(`warning: ${line}`));
    }
  });
}
