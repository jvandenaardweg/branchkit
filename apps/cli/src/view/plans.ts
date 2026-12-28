/**
 * What a merge, a sync and a promote show in the interactive view before they ask, and a merge as the view does it: only what was shown.
 */
import { RefusalError } from "@branchkit/core/errors";
import { assertNotProtectedDb } from "@branchkit/core/worktree-ops";

import { assertNotElsewhere, assertStillOn } from "../actions/branch-db";
import { openMerge, type Place, resultOf, writeMerge } from "../actions/merge";
import { planPromote } from "../actions/promote";
import type { CliContext } from "../context";
import { lostDataLine, overviewLines } from "../output/diff-lines";
import { cameOver, DONE, isNothing, mergeLines, nothingLine } from "../output/merge-lines";
import { escaped, quoted } from "../output/text";
import { painter } from "../output/text-width";
import { type TreeDb, worktreeOf } from "../project-tree";
import type { Planned } from "./actions";
import { ANY_KEY, lineWidth, type PlanView } from "./frame";

/** No conflict is settled here: that takes a look at each, which the command is for. */
const settleNone = (): null => null;

const placeOf = (action: "merge" | "sync", db: TreeDb): Place => ({
  branchDb: db.name,
  branchPath: db.path,
  from: action === "merge" ? "branch" : "base",
});

const command = (action: string, db: TreeDb): string => `branchkit ${action} ${quoted(db.branch ?? db.name)}`;

/** What `action` would do with `db`, and what {@link writePlanned} needs to do only that. */
export async function planFor(
  action: Planned,
  db: TreeDb,
  context: CliContext,
  { color, signal, width }: { color: boolean; signal: AbortSignal; width: number }
): Promise<{ input: string; view: PlanView }> {
  if (action === "promote") {
    const { diff, notes, question } = await planPromote(context, db.name, worktreeOf(db), { signal });
    const lost = diff === null ? [] : [lostDataLine(diff, color)];
    const body = diff === null ? [] : overviewLines(diff, color, lineWidth(width) - 1);

    return { input: "", view: { body, notes: [...lost, ...notes], prompt: { kind: "confirm", question } } };
  }

  if (action === "sync") {
    await assertNotElsewhere(context, db.name);
    await assertNotProtectedDb(context.ctx.connector, db.name);
  }

  const place = placeOf(action, db);

  return openMerge(context, place, { signal, takes: [settleNone] }, async ({ merge, notes: said, plans: [plan] }) => {
    const result = { ...resultOf(context, plan, place, false), plan: null };
    const { conflicts, from, into } = result;
    const fromBranch = place.from === "branch";
    const isLost = fromBranch && merge.isReplaced;
    const title = isNothing(result) ? nothingLine(result, { isLost, verb: action }) : painter(color)("bold", `${from} into ${into}`);
    // The body is cut to the screen, and nobody may miss these.
    const body = mergeLines(title, { ...result, warnings: [] }, fromBranch, color);
    const notes = [...said.map((note) => `note: ${note}`), ...result.warnings.map((warning) => escaped(`warning: ${warning}`))];

    if (isNothing(result) || conflicts.length > 0) {
      const settle = conflicts.length === 0 ? [] : [`Only the command can settle a conflict: \`${command(action, db)} --take …\``];

      return { input: "", view: { body, notes: [...notes, ...settle], prompt: ANY_KEY } };
    }

    const question = `This writes these changes to ${into}. \`${command(`${action} --undo`, db)}\` takes them back. Continue?`;

    return { input: plan.digest, view: { body, notes, prompt: { kind: "confirm", question } } };
  });
}

/** Does the merge or sync whose plan has this `digest`, and says so. Refuses when it would do anything else by now. */
export async function writePlanned(action: "merge" | "sync", db: TreeDb, context: CliContext, digest: string): Promise<string> {
  if (db.path !== null) {
    await assertStillOn(context, db.path, db.name);
  }

  const place = placeOf(action, db);

  return openMerge(context, place, { takes: [settleNone] }, async ({ merge, plans: [shown] }) => {
    const written = shown.digest === digest ? await writeMerge(context, place, merge, { isExact: true, shown, take: settleNone }) : null;

    if (!written?.merged) {
      throw new RefusalError(`what a ${action} does changed since it was shown — nothing done`, { code: "CHANGED_MEANWHILE" });
    }

    const result = resultOf(context, written, place, true);
    const done = `${DONE[action]} ${result.from} into ${result.into}${cameOver(result)}`;

    return `${done} — \`${command(`${action} --undo`, db)}\` takes it back`;
  });
}
