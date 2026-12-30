/** What an uninstall takes away besides databases: one file, folder or setting at a time, each with what to call it. */
import { codeOf, type ErrorCode, messageOf } from "@branchkit/core/errors";

export interface Part {
  name: string;
  /** Removed only when all before it are: without it, those could not be tried again. */
  needsRest?: true;
  /** What to call it in a list that is short: several parts can have the same one. */
  short: string;
  /** Resolves to what is left of it and why, if anything is. */
  remove(): Promise<string | null>;
}

/** One of which nothing is left. */
export const wholePart = (name: string, short: string, remove: () => unknown): Part => ({
  name,
  short,
  async remove() {
    await remove();

    return null;
  },
});

/** Something that could not be removed. */
export interface NotRemoved {
  code: ErrorCode;
  error: string;
  name: string;
}

export const notRemoved = (name: string, error: unknown): NotRemoved => ({ code: codeOf(error), error: messageOf(error), name });

/** Remove `parts` in this order. One that fails only stops what `needsRest`. `kept`: what they left on purpose. */
export async function removeParts(parts: Part[]): Promise<{ failed: NotRemoved[]; kept: string[]; removed: string[] }> {
  const failed: NotRemoved[] = [];
  const kept: string[] = [];
  const removed: string[] = [];

  for (const { name, needsRest, remove } of parts) {
    if (needsRest && failed.length > 0) {
      kept.push(`${name}: it is needed to try again`);
      continue;
    }

    try {
      const left = await remove();

      removed.push(name);
      kept.push(...(left === null ? [] : [left]));
    } catch (error) {
      failed.push(notRemoved(name, error));
    }
  }

  return { failed, kept, removed };
}
