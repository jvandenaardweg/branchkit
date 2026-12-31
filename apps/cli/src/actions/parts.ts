/** What an uninstall takes away besides databases: one file, folder or setting at a time, each with what to call it. */
import { codeOf, type ErrorCode, messageOf } from "@branchkit/core/errors";

export interface Part {
  name: string;
  /** Removed only when all before it are: without it, those could not be tried again. */
  needsRest?: true;
  /** `left`: what stays and why, if anything does. */
  remove(): Promise<{ isRemoved: boolean; left: string | null }>;
}

/** One of which nothing is left. */
export const wholePart = (name: string, remove: () => unknown): Part => ({
  name,
  async remove() {
    await remove();

    return { isRemoved: true, left: null };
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
      const { isRemoved, left } = await remove();

      removed.push(...(isRemoved ? [name] : []));
      kept.push(...(left === null ? [] : [left]));
    } catch (error) {
      failed.push(notRemoved(name, error));
    }
  }

  return { failed, kept, removed };
}
