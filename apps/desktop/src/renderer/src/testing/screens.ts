/** Test-only: opens a screen of the app with a main process that is made up, and presses what is on it. */
import { toast } from "@branchkit/ui/components/sonner";
import type { Api } from "@shared/api";

import { fakeApi, GRAPH } from "./fake-api";

// The app reads `window.api` while it loads: the preload script has put it there by then.
window.api = fakeApi();

// The app saves and tests a moment after somebody typed. Here nobody types on, so that moment is short.
const wait = window.setTimeout.bind(window);

window.setTimeout = ((run: () => void, ms = 0) => wait(run, ms > 100 && ms < 1000 ? 10 : ms)) as typeof window.setTimeout;

const [{ renderApp }, { APP_SECTIONS }, { PROJECT_SECTIONS }] = await Promise.all([
  import("../app"),
  import("../components/app-settings"),
  import("../components/project-form"),
]);

const WORKTREES = GRAPH.worktrees.map(({ path }) => `/projects/shop?sel=${encodeURIComponent(`wt:${path}`)}`);

export const SCREENS = [
  "/add",
  ...APP_SECTIONS.map((section) => `/settings?section=${section}`),
  "/projects/shop",
  ...["base", "snapshot", "orphans", "orphan:shop_dev_old", "orphan:shop_dev_x"].map((sel) => `/projects/shop?sel=${sel}`),
  ...WORKTREES,
  `${WORKTREES[1]}&tab=schema`,
  `${WORKTREES[1]}&tab=data`,
  ...PROJECT_SECTIONS.map((section) => `/projects/shop/edit?section=${section}`),
];

let stop = (): void => {};

export async function openScreen(screen: string, api = fakeApi()): Promise<void> {
  const place = document.createElement("div");

  window.api = api;
  // Without the query that Vitest puts before the `#`: the router would read it as part of the address of the screen.
  history.replaceState(null, "", `${location.pathname}#${screen}`);
  document.documentElement.className = "dark";
  place.id = "root";
  document.body.append(place);

  stop = renderApp(place);
  await settled();
}

export function closeScreen(): void {
  // They outlive the page: the next one would show them again.
  toast.dismiss();
  stop();
  document.body.replaceChildren();
  localStorage.clear();
}

/**
 * Waits until nothing on the page has changed for a moment. That is counted in turns and not in time: on a slow machine the time
 * can pass before the app had its turn.
 */
async function settled(): Promise<void> {
  let quiet = 0;

  const observer = new MutationObserver((records) => {
    // What only moves is not waited for.
    if (records.some(({ attributeName }) => attributeName !== "style")) {
      quiet = 0;
    }
  });

  observer.observe(document, { attributes: true, characterData: true, childList: true, subtree: true });

  for (let turn = 0; quiet < 4 && turn < 100; turn++) {
    await new Promise((resolve) => wait(resolve, 10));
    quiet++;
  }

  observer.disconnect();
}

const CONTROLS = [
  "button",
  ...["checkbox", "combobox", "menuitem", "option", "radio", "switch", "tab"].map((role) => `[role=${role}]`),
].join(", ");

function nameOf(control: HTMLElement): string {
  const label = control.getAttribute("aria-labelledby") ?? "";

  const name =
    control.getAttribute("aria-label") ?? (document.querySelector(`[id="${CSS.escape(label)}"]`)?.textContent || control.textContent);

  const place = control.closest("[role=dialog], [role=alertdialog]") ? "dialog " : "";

  return `${place}${control.getAttribute("role") ?? "button"} ${name}`;
}

/** What can be pressed now, by its name. */
export const controls = (): Map<string, HTMLElement> =>
  new Map(
    [...document.querySelectorAll<HTMLElement>(CONTROLS)]
      .filter((control) => !control.matches(":disabled, [aria-disabled=true]") && control.checkVisibility())
      .map((control) => [nameOf(control), control] as const)
      // Only in a development build: examples, also of errors.
      .filter(([name]) => name !== "button Components")
  );

// A made-up press has no pointer that can be captured.
Element.prototype.setPointerCapture = () => {};

export async function press(name: string): Promise<void> {
  const control = controls().get(name);

  control?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
  control?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  control?.click();
  await settled();
}

/** The made-up main process. Every call goes through `on`, which can answer for it. */
export function watchedApi(on: (method: string, answer: () => unknown) => unknown): Api {
  const wrap = (value: unknown, name: string): unknown => {
    if (typeof value === "function") {
      return (...args: unknown[]) => on(name, () => value(...args) as unknown);
    }

    return typeof value === "object" && value !== null
      ? Object.fromEntries(Object.entries(value).map(([key, part]) => [key, wrap(part, `${name}.${key}`.replace(/^\./, ""))]))
      : value;
  };

  return wrap(fakeApi(), "") as Api;
}
