export interface Stage {
  /** The visitor asked for less motion: every picture is there at once, finished. */
  reduced: boolean;
  /** Aborts when the page goes away. */
  signal: AbortSignal;
}

export const $ = <T extends Element = HTMLElement>(query: string, el: ParentNode = document): T => {
  const found = el.querySelector<T>(query);
  if (!found) {
    throw new Error(`${query} is missing`);
  }
  return found;
};
export const $$ = <T extends Element = HTMLElement>(query: string, el: ParentNode = document): T[] => [...el.querySelectorAll<T>(query)];

/** The pictures are decoration: one that fails must not take the copy buttons down with it. */
export function attempt(label: string, fn: () => void) {
  try {
    fn();
  } catch (error) {
    console.warn(`Branchkit page: ${label} skipped.`, error);
  }
}
