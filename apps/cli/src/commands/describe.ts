/**
 * `branchkit describe`: say what a branch's database is for, so that it is known again in a list of them.
 */
import { RefusalError } from "@branchkit/core/errors";
import { setWorktreeDbAbout } from "@branchkit/core/worktree-ops";
import { readLocalBranches } from "@branchkit/node/worktree-link";

import { type Globals, type Io, print } from "../io";
import { escaped, quoted } from "../output/text";
import { meantDb, withTarget } from "./target";

/** `describe` — `words`: the text for the database of this checkout, or the name of a branch and then the text for that one's. */
export function runDescribe(globals: Globals, io: Io, words: string[]): Promise<void> {
  return withTarget(globals, io, async (target) => {
    const [text, name] = words.toReversed();
    if (words.length > 2) {
      throw new RefusalError('put the text in quotes: branchkit describe [branch] "<text>"', { code: "USAGE" });
    }
    // Else a text that was forgotten would name this branch after another one.
    if (name === undefined && (await readLocalBranches(target.mainWorktreeRoot)).has(text)) {
      throw new RefusalError(`"${text}" is a branch. To say what it is about: branchkit describe ${quoted(text)} "<text>"`, {
        code: "USAGE",
      });
    }
    const database = await meantDb(target, name, "describe");
    const description = await setWorktreeDbAbout(target.ctx.connector, target.naming, database, text);
    print(
      globals,
      io,
      { database, description },
      description === null ? `${database} has no description any more` : `described ${database} as "${escaped(description)}"`
    );
  });
}
