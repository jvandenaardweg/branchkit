/**
 * `branchkit use-base`: this worktree, or in the primary checkout its branch, stays on the base.
 */
import { chooseBase, onBaseAnyhow } from "../actions/branch-db";
import { type Globals, type Io, print } from "../io";
import { escaped } from "../output/text";
import { atBranch, holderOf, rememberUrl, reportRailsTests, reportRedirect, sameBranch, withTarget } from "./target";

/**
 * `use-base` — keep this worktree, or this branch in the primary checkout, on the shared base database, and remember that so nothing asks
 * again. `name`: the branch to do that for from here.
 */
export async function runUseBase(globals: Globals, io: Io, name?: string): Promise<void> {
  const at = await atBranch(globals, name);
  const { place } = at;

  await withTarget({ ...at, place: { ...place, identity: onBaseAnyhow(place.identity) } }, io, async (target) => {
    const { checkout, naming } = target;
    const { baseDbName } = naming;
    const refusal = "refusal" in checkout ? checkout.refusal : null;
    const { branch, isPrimary } = checkout.identity;
    const redirect = await chooseBase(target, checkout);

    reportRedirect(redirect, baseDbName, io);
    reportRailsTests(target, io);
    await rememberUrl(target, globals);

    const inPrimary = redirect.isRemembered
      ? `${branch} stays on the base database ${baseDbName} — \`${sameBranch("new", target)}\` gives it its own database`
      : `${target.named ?? "this checkout"} uses the base database ${baseDbName}. Nothing is remembered: every branch here uses it, until \`branchkit new\` gives one a database of its own`;

    print(
      globals,
      io,
      { changed: redirect.changed, database: baseDbName, left: redirect.left },
      isPrimary
        ? inPrimary
        : `${holderOf(target)} uses the shared ${baseDbName}${refusal === null ? ` — \`${sameBranch("new", target)}\` gives it its own database` : `. It can't get its own: ${escaped(refusal.message)}`}`
    );
  });
}
