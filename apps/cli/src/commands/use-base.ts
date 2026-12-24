/**
 * `branchkit use-base`: this worktree stays on the base.
 */
import { chooseBase, onBaseAnyhow } from "../actions/branch-db";
import { locateRepo } from "../context";
import { folderOf, type Globals, type Io, print } from "../io";
import { reportRedirect, withTarget } from "./target";

/** `use-base` — keep this worktree on the shared base database, and remember that so nothing asks again. */
export async function runUseBase(globals: Globals, io: Io): Promise<void> {
  const place = await locateRepo(folderOf(globals));
  await withTarget({ ...globals, place: { ...place, identity: onBaseAnyhow(place.identity) } }, io, async (target) => {
    const { checkout, naming } = target;
    const { baseDbName } = naming;
    const redirect = await chooseBase(target, checkout);
    reportRedirect(redirect, baseDbName, io);
    print(
      globals,
      io,
      { changed: redirect.changed, database: baseDbName, left: redirect.left },
      checkout.identity.isPrimary
        ? `this checkout uses the base database ${baseDbName}`
        : `this worktree uses the shared ${baseDbName} — \`branchkit new\` gives it its own database`
    );
  });
}
