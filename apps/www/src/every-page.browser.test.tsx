/**
 * Every page of the website as the server sends it, in a real Chrome at the widths of a phone, a tablet and a computer. A page
 * that is added is in here by itself.
 */
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import axe, { type RunOptions } from "axe-core";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it } from "vitest";

import { getRouter } from "./router";

/** For every route that is a page: a file such as /feed.xml has no component. */
const PATHS = Object.values(getRouter().routesByPath)
  .filter(({ options, path }) => options.component && !path.includes("$"))
  .map(({ fullPath }) => fullPath);

const WIDTHS = [320, 390, 768, 1280];

afterEach(() => document.querySelector("iframe")?.remove());

/** The page at `path`, without its scripts: they are what comes late, or not at all. */
async function open(path: string): Promise<HTMLIFrameElement> {
  const router = getRouter();

  router.update({ history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  const { documentElement } = new DOMParser().parseFromString(renderToString(<RouterProvider router={router} />), "text/html");

  for (const script of documentElement.querySelectorAll("script")) {
    script.remove();
  }

  const frame = document.createElement("iframe");

  frame.style.cssText = "position: fixed; inset: 0; height: 800px; border: 0";
  document.body.append(frame);
  const page = frame.contentDocument as Document;

  page.open();
  page.write(`<!doctype html>${documentElement.outerHTML}`);
  page.close();
  page.head.append(...[...document.querySelectorAll("style")].map((style) => style.cloneNode(true)));
  await page.fonts.ready;

  return frame;
}

const nameOf = (element: Element): string =>
  `<${element.tagName.toLowerCase()} class="${element.getAttribute("class") ?? ""}"> ${element.textContent.trim().slice(0, 40)}`;

/** What is wider than the page, but for what is in a box that scrolls or cuts it off on purpose. */
function tooWide(page: Document): string[] {
  const width = page.documentElement.clientWidth;

  const isCut = (element: Element | null): boolean =>
    element !== null && element !== page.body && (getComputedStyle(element).overflowX !== "visible" || isCut(element.parentElement));

  return [...page.body.querySelectorAll("*")]
    .filter((element) => element.getBoundingClientRect().right > width + 1 && !isCut(element.parentElement))
    .map(nameOf);
}

it.each(PATHS)("%s fits on every screen", async (path) => {
  const frame = await open(path);
  const page = frame.contentDocument as Document;
  const wrong: Record<number, string[]> = {};

  for (const width of WIDTHS) {
    frame.style.width = `${width}px`;
    const { clientWidth, scrollWidth } = page.documentElement;

    if (scrollWidth > clientWidth) {
      wrong[width] = tooWide(page);
    }
  }

  expect(wrong).toEqual({});
});

it.each(PATHS)("%s has no mistakes that axe knows of", async (path) => {
  const frame = await open(path);
  const page = frame.contentWindow as Window & typeof globalThis & { axe: typeof axe };
  const wrong: Record<number, unknown[]> = {};

  page.eval(axe.source);

  for (const width of [390, 1280]) {
    frame.style.width = `${width}px`;
    // The scripts of the page do that, for the code that is too wide.
    const { violations } = await page.axe.run({ rules: { "scrollable-region-focusable": { enabled: false } } } satisfies RunOptions);

    if (violations.length > 0) {
      wrong[width] = violations.map(({ id, nodes }) => [id, ...nodes.map(({ html }) => html.slice(0, 160))]);
    }
  }

  expect(wrong).toEqual({});
});
