/**
 * `branchkit use-base`: this worktree stays on the base.
 */
import { chooseBase } from "../actions/branch-db";
import { type Globals, type Io, print } from "../io";
import { reportRedirect, withTarget } from "./target";

/** `use-base` — keep this worktree on the shared base database, and remember that so nothing asks again. */
export function runUseBase(globals: Globals, io: Io): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const { checkout, naming } = target;
    const { baseDbName } = naming;
    const redirect = await chooseBase(target, checkout);
    reportRedirect(redirect, baseDbName, io);
    print(
      globals,
      io,
      { changed: redirect.changed, database: baseDbName, left: redirect.left },
      checkout.state === "primary"
        ? `this checkout uses the base database ${baseDbName}`
        : `this worktree uses the shared ${baseDbName} — \`branchkit new\` gives it its own database`
    );
  });
}
