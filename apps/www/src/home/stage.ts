export interface Stage {
  /** The visitor asked for less motion: every picture is there at once, finished. */
  reduced: boolean;
  /** Aborts when the page goes away. */
  signal: AbortSignal;
}

export const $ = (query: string, el: ParentNode = document) => {
  const found = el.querySelector<HTMLElement>(query);
  if (!found) {
    throw new Error(`${query} is missing`);
  }
  return found;
};
export const $$ = (query: string, el: ParentNode = document) => [...el.querySelectorAll<HTMLElement>(query)];

/** The pictures are decoration: one that fails must not take the copy buttons down with it. */
function attempt(label: string, fn: () => void) {
  try {
    fn();
  } catch (error) {
    console.warn(`Branchkit page: ${label} skipped.`, error);
  }
}

/** Brings a static page to life: everything in `parts` starts, and the browser keeps the place of the reader. Returns how to stop it. */
export function startAll(parts: Record<string, (stage: Stage) => void>) {
  history.scrollRestoration = "auto";
  const controller = new AbortController();
  const stage = { reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, signal: controller.signal };
  for (const [label, start] of Object.entries(parts)) {
    attempt(label, () => start(stage));
  }
  return () => controller.abort();
}
