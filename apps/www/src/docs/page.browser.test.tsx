/** The pages of the docs in a real Chrome, used as a visitor does. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

// Before ./page, which brings blog.css and docs.css: on the website those come last too.
import "../styles/app.css";
import "../home/home.css";

import * as commands from "../../../../docs/commands.md";
import * as compare from "../../../../docs/compare-databases.md";
import * as merge from "../../../../docs/merge.md";
import * as start from "../../../../docs/README.md";
import { ARTICLES, articlePath } from "../blog/articles";
import { INSTALL } from "../home/commands";
import { $, $$ } from "../home/stage";
import { DocsPage } from "./page";
import { ALL_PAGES, PAGES } from "./pages";
import type { DocPage } from "./pages";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;
/** What was asked for: the text of a page, and the addresses that count a click. */
let asked: string[];
/** What the .md address of a page answers. */
let answer: () => Promise<Response>;

const PHONE = { width: 390, height: 844 };

async function open(what: DocPage, text: typeof start, screen = { width: 1280, height: 800 }): Promise<void> {
  await page.viewport(screen.width, screen.height);
  await act(() => root.render(<DocsPage page={what} text={text} />));
}

beforeEach(() => {
  asked = [];
  answer = () => Promise.resolve(new Response("# The page\n"));
  scrollTo({ top: 0, behavior: "instant" });

  vi.spyOn(window, "fetch").mockImplementation((address) => {
    asked.push(String(address));

    return String(address).endsWith(".md") ? answer() : Promise.resolve(new Response());
  });

  const place = document.createElement("div");

  document.body.append(place);
  root = createRoot(place);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await act(() => root.unmount());
  document.body.replaceChildren();
  history.replaceState(null, "", location.pathname);
  await page.viewport(1280, 800);
});

describe("the button to copy the page", () => {
  const button = () => $(".copy-page .btn");

  it("copies the file that the website has at its .md address", async () => {
    await open(PAGES.merge, merge);
    await userEvent.click(button());
    await expect.poll(() => button().textContent).toBe("Copied");
    expect(asked).toEqual(["/docs/merge.md"]);
    expect(await navigator.clipboard.readText()).toBe("# The page\n");
  });

  it("asks the browser for the clipboard at once, because Safari refuses that after the text came", async () => {
    let come: (text: Response) => void = () => {};

    answer = () => new Promise((done) => (come = done));
    const write = vi.spyOn(navigator.clipboard, "write");

    await open(PAGES.merge, merge);
    button().click();
    expect(write).toHaveBeenCalledOnce();
    come(new Response("Later"));
    await expect.poll(() => button().textContent).toBe("Copied");
    expect(await navigator.clipboard.readText()).toBe("Later");
  });

  it("still copies where the browser can't wait for a text", async () => {
    vi.spyOn(navigator.clipboard, "write").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
    await open(PAGES.merge, merge);
    await userEvent.click(button());
    await expect.poll(() => button().textContent).toBe("Copied");
    expect(await navigator.clipboard.readText()).toBe("# The page\n");
  });

  it("says so when the text doesn't come", async () => {
    answer = () => Promise.resolve(new Response("", { status: 500 }));
    await open(PAGES.merge, merge);
    await userEvent.click(button());
    await expect.poll(() => button().textContent).toBe("Copy failed");
  });
});

describe("the way through the docs", () => {
  const seen = (query: string) => $$(query).filter((part) => part.checkVisibility()).length;

  it("is a menu next to the text on a large screen", async () => {
    await open(PAGES.merge, merge);
    expect(seen(".doc-menu a")).toBe(ALL_PAGES.length);
    expect(seen(".all-pages")).toBe(0);
    expect($(".doc-menu [aria-current]").textContent).toBe("Merge data");
  });

  it("is a button that opens the same menu on a phone, over the text and as wide as fits", async () => {
    await open(PAGES.merge, merge, PHONE);
    expect(seen(".doc-menu a")).toBe(0);
    const button = $(".all-pages button");

    expect(button.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(seen(".all-pages a")).toBe(ALL_PAGES.length);
    const { left, right } = $(".all-pages nav").getBoundingClientRect();

    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(innerWidth);

    // Nothing lies on top of a link.
    for (const link of $$(".all-pages a").slice(0, 8)) {
      const box = link.getBoundingClientRect();

      expect(document.elementFromPoint(box.left + 20, box.top + box.height / 2)).toBe(link);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }

    await userEvent.keyboard("{Escape}");
    expect(seen(".all-pages a")).toBe(0);
    expect(document.activeElement).toBe(button);
  });

  it("goes on to the page before and after it", async () => {
    const around = () => $$(".around a").map((link) => link.getAttribute("href"));

    await open(PAGES.start, start);
    expect(around()).toEqual(["/docs/ai-agents"]);
    await open(PAGES.merge, merge);
    expect(around()).toEqual(["/docs/compare-databases", "/docs/promote"]);
  });

  it("starts at the docs, except on that page itself", async () => {
    await open(PAGES.start, start);
    expect($("[aria-label=Breadcrumb]").textContent).toBe("Docs");
    expect($(".related a").getAttribute("href")).toBe(articlePath(ARTICLES.worktrees.slug));
    await open(PAGES.merge, merge);
    expect($("[aria-label=Breadcrumb]").textContent).toBe("Docs/Merge data");
    expect($$(".related")).toEqual([]);
  });
});

it.each([1440, 1100, 1099, 768, 641, 640, 390, 320])("fits on a screen of %i px", async (width) => {
  for (const [what, text] of [
    [PAGES.commands, commands],
    [PAGES.merge, merge],
  ] as const) {
    await open(what, text, { width, height: 800 });
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);

    const cut = $$(".text :is(a, code, td, th, li)").filter(
      (part) => !part.closest("pre") && part.checkVisibility() && part.getBoundingClientRect().right > width
    );

    expect(cut.map(({ textContent }) => textContent)).toEqual([]);
  }
});

it("draws the line of the contents to the next dot, also past a name on two lines", async () => {
  await open(PAGES.merge, merge);
  const parts = $$(".graph li");
  const heights = parts.map((part) => part.offsetHeight);

  expect(Math.max(...heights)).toBeGreaterThan(Math.min(...heights));

  for (const [i, part] of parts.slice(0, -1).entries()) {
    const line = $("svg", part).getBoundingClientRect();

    // Both start halfway the first line of their row.
    expect(line.bottom - line.top).toBeCloseTo(parts[i + 1].getBoundingClientRect().top - part.getBoundingClientRect().top, 0);
  }
});

it("skips the menu and the contents with the first link", async () => {
  await open(PAGES.merge, merge);
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe($(".skip"));
  await userEvent.keyboard("{Enter}{Tab}");
  expect($(".text").contains(document.activeElement)).toBe(true);
});

it("scrolls what a terminal prints with the keyboard, and not a block of commands", async () => {
  await open(PAGES.merge, merge);
  const [output, block] = [$(".code.out pre"), $(".code:not(.out) pre")];

  expect(output.tabIndex).toBe(0);
  expect(block.tabIndex).toBe(-1);
});

describe("the squares at the top", () => {
  const motion = (value: "reduce" | "no-preference") =>
    cdp().send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });

  /** The pixels that are drawn in a part of the canvas. */
  function drawn(box?: DOMRect) {
    const canvas = $(".a-head canvas") as HTMLCanvasElement;
    const at = canvas.getBoundingClientRect();
    const { left, top, width, height } = box ?? at;
    const context = canvas.getContext("2d") as CanvasRenderingContext2D;
    const { data } = context.getImageData(left - at.left, top - at.top, width, height);

    return Array.from({ length: data.length / 4 }, (_, i) => ({ color: data.slice(i * 4, i * 4 + 3), alpha: data[i * 4 + 3] })).filter(
      ({ alpha }) => alpha > 0
    );
  }

  afterEach(() => motion("no-preference"));

  it.each([320, 390, 640, 768, 1000, 1100, 1280, 1440])("are gray and never behind the text on a screen of %i px", async (width) => {
    await motion("reduce");

    for (const [what, text] of [
      [PAGES.start, start],
      [PAGES.compare, compare],
      [PAGES.merge, merge],
    ] as const) {
      await open(what, text, { width, height: 800 });
      await document.fonts.ready;
      await expect.poll(() => drawn().length).toBeGreaterThan(300);
      // On green squares, green would be far above red.
      const strong = drawn().filter(({ alpha }) => alpha > 100);

      expect(strong.length).toBeGreaterThan(0);
      expect(strong.every(({ color }) => Math.max(...color) - Math.min(...color) < 20)).toBe(true);
      const range = document.createRange();

      for (const part of $$(".a-head :is(h1, p)")) {
        range.selectNodeContents(part);

        for (const box of range.getClientRects()) {
          expect(drawn(box)).toEqual([]);
        }
      }
    }
  });

  it("come in after the page is there, and move nothing", async () => {
    let moved = 0;

    const shifts = new PerformanceObserver((list) => {
      moved += list.getEntries().length;
    });

    await open(PAGES.merge, merge);
    shifts.observe({ type: "layout-shift" });
    const early = drawn().length;

    await expect.poll(() => drawn().length).toBeGreaterThan(early + 300);
    expect(moved).toBe(0);
    shifts.disconnect();
  });
});

it.each([360, 390, 768, 1280, 1440])(
  "shows a picture that fits a screen of %i pixels, with letters of 12 pixels or more",
  async (width) => {
    await open(PAGES.merge, merge, { width, height: 800 });
    await expect.element(page.getByRole("img", { name: /^The same products table in two databases/ })).toBeVisible();
    const [shown, ...others] = $$(".drawing svg").filter((svg) => svg.getClientRects().length > 0);

    expect(others).toEqual([]);
    expect(shown.closest(width < 768 ? ".narrow" : ".wide")).not.toBeNull();
    const { left, right, width: size } = shown.getBoundingClientRect();
    const scale = size / Number(shown.getAttribute("width"));

    for (const text of $$("text", shown)) {
      const box = text.getBoundingClientRect();

      expect(Number(text.getAttribute("font-size")) * scale).toBeGreaterThanOrEqual(11.9);
      expect(box.left).toBeGreaterThanOrEqual(left);
      expect(box.right).toBeLessThanOrEqual(right);
    }
  }
);

it("counts a copied install command for the docs", async () => {
  await open(PAGES.start, start);
  await userEvent.click($(".close [data-copy=install]"));
  await expect.poll(() => $(".close [data-copy=install]").textContent).toBe("Copied");
  expect(await navigator.clipboard.readText()).toBe(INSTALL);
  expect(asked).toEqual(["/c/install-docs"]);
});
