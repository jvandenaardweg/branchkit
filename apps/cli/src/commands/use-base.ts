/**
 * `branchkit use-base`: this worktree stays on the base.
 */
import { chooseBase, onBaseAnyhow } from "../actions/branch-db";
import { locateRepo } from "../context";
import { folderOf, type Globals, type Io, print } from "../io";
import { escaped } from "../output/text";
import { holderOf, rememberUrl, reportRedirect, sameBranch, withTarget } from "./target";

/** `use-base` — keep this worktree on the shared base database, and remember that so nothing asks again. */
export async function runUseBase(globals: Globals, io: Io): Promise<void> {
  const place = await locateRepo(folderOf(globals));

  await withTarget({ ...globals, place: { ...place, identity: onBaseAnyhow(place.identity) } }, io, async (target) => {
    const { checkout, naming } = target;
    const { baseDbName } = naming;
    const refusal = "refusal" in checkout ? checkout.refusal : null;
    const redirect = await chooseBase(target, checkout);

    reportRedirect(redirect, baseDbName, io);
    await rememberUrl(target, globals);

    print(
      globals,
      io,
      { changed: redirect.changed, database: baseDbName, left: redirect.left },
      checkout.identity.isPrimary
        ? `this checkout uses the base database ${baseDbName}. Nothing is remembered: every branch here uses it, until \`branchkit new\` gives one a database of its own`
        : `${holderOf(target)} uses the shared ${baseDbName}${refusal === null ? ` — \`${sameBranch("new", target)}\` gives it its own database` : `. It can't get its own: ${escaped(refusal.message)}`}`
    );
  });
}
