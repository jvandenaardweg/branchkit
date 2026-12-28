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
export function attempt<T>(label: string, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (error) {
    console.warn(`Branchkit page: ${label} skipped.`, error);
  }
}

/**
 * After a reload, the browser brings the reader back, and not the router (router.tsx). Nothing scrolls smoothly before the first click:
 * Safari on a phone would then end in a part that the reader never opened. It does go back to the part that they picked last, if any.
 */
function keepPlace({ signal }: Stage) {
  history.scrollRestoration = "auto";
  addEventListener("click", () => document.documentElement.classList.add("smooth"), { capture: true, once: true, signal });
}

/** Brings a static page to life: everything in `parts` starts. Returns how to stop it. */
export function startAll(parts: Record<string, (stage: Stage) => void>) {
  const controller = new AbortController();
  const stage = { reduced: matchMedia("(prefers-reduced-motion: reduce)").matches, signal: controller.signal };

  for (const [label, start] of Object.entries({ keepPlace, ...parts })) {
    attempt(label, () => start(stage));
  }

  return () => controller.abort();
}
