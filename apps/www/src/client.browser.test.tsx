/** What starts a page in the browser, also when one of its scripts isn't there. */
import { afterEach, expect, it, vi } from "vitest";

import { whenLoaded } from "./scripts";

const hydrateRoot = vi.hoisted(() => vi.fn());

vi.mock("react-dom/client", () => ({ hydrateRoot }));
vi.mock("@tanstack/react-start/client", () => ({ StartClient: () => null }));

const HERE = "data:text/javascript,export default 1";
const MISSING = `${location.origin}/assets/not-there.js`;

function addScripts(...files: string[]) {
  for (const href of files) {
    document.head.append(Object.assign(document.createElement("link"), { rel: "modulepreload", href, className: "test" }));
  }
}

afterEach(() => document.querySelectorAll("link.test").forEach((link) => link.remove()));

it("starts the page, and does without a file with styles, which are in the page itself too", async () => {
  await import("./client");
  await expect.poll(() => hydrateRoot.mock.calls.length).toBe(1);
  expect(hydrateRoot.mock.calls[0][0]).toBe(document);
  const missing = new Event("vite:preloadError", { cancelable: true });

  dispatchEvent(missing);
  expect(missing.defaultPrevented).toBe(true);
});

it("leaves the page as it is when a script stays missing", async () => {
  const start = vi.fn();

  addScripts(HERE, MISSING);
  await whenLoaded(start, [0, 1]);
  expect(start).not.toHaveBeenCalled();
});

it("starts the page when a missing script is there on a later try", async () => {
  const start = vi.fn();
  let tries = 0;

  addScripts(HERE, MISSING);

  await whenLoaded(start, [0, 1, 1, 1], (file) =>
    file === MISSING && ++tries < 3 ? Promise.reject(new Error("Not there yet")) : Promise.resolve()
  );

  expect(tries).toBe(3);
  expect(start).toHaveBeenCalledOnce();
});
