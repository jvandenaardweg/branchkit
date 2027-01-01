/** The pages of the docs in a real Chrome, used as a visitor does. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

// Before ./page, which brings blog.css and docs.css: on the website those come last too.
import "../styles/app.css";
import "../home/home.css";

import * as cleanUp from "../../../../docs/clean-up.md";
import * as commands from "../../../../docs/commands.md";
import * as compare from "../../../../docs/compare-databases.md";
import * as find from "../../../../docs/find-branches.md";
import * as install from "../../../../docs/install.md";
import * as json from "../../../../docs/json-output.md";
import * as merge from "../../../../docs/merge.md";
import * as start from "../../../../docs/README.md";
import { ARTICLES, articlePath } from "../blog/articles";
import { INSTALL } from "../home/commands";
import { $, $$ } from "../home/stage";
import { DocsPage } from "./page";
import { ALL_PAGES, MENU, PAGES } from "./pages";
import type { DocPage } from "./pages";

import blogStyles from "../blog/blog.css?inline";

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

  it("has names above its groups that look like the one above the contents, also on a phone", async () => {
    const looks = (query: string) =>
      $$(query)
        .filter((name) => name.checkVisibility())
        .map((name) => [getComputedStyle(name).color, getComputedStyle(name).font].join(","));

    await open(PAGES.merge, merge);
    const [name] = looks(".graph .list-name");

    expect(name).toContain(getComputedStyle($("h1")).color);
    expect(looks(".doc-menu .list-name")).toEqual(MENU.map(() => name));

    await open(PAGES.merge, merge, PHONE);
    await userEvent.click($(".all-pages button"));
    expect(looks(".all-pages .list-name")).toEqual(MENU.map(() => name));
  });

  it("is a button that opens the same menu on a phone, over the text and as wide as fits", async () => {
    await open(PAGES.merge, merge, PHONE);
    expect(seen(".doc-menu a")).toBe(0);
    const button = $(".all-pages button");

    expect(button.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(seen(".all-pages a")).toBe(ALL_PAGES.length);
    const { left, right } = $(".all-pages .list").getBoundingClientRect();

    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(innerWidth);

    // Nothing lies on top of a link.
    $("#all-pages").scrollTop = 0;

    for (const link of $$(".all-pages a").slice(0, 8)) {
      const box = link.getBoundingClientRect();

      expect(document.elementFromPoint(box.left + 20, box.top + box.height / 2)).toBe(link);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }

    await userEvent.keyboard("{Escape}");
    expect(seen(".all-pages a")).toBe(0);
    expect(document.activeElement).toBe(button);
  });

  it("is in reach from the middle of a page on a phone, and never open together with the contents", async () => {
    await open(PAGES.merge, merge, PHONE);
    const [pages, parts] = [$(".all-pages button"), $(".parts button")];
    const areOpen = () => [pages, parts].map((button) => button.getAttribute("aria-expanded"));
    const atTheTop = parts.textContent;

    scrollTo({ top: 5000, behavior: "instant" });
    await expect.poll(() => pages.getBoundingClientRect().bottom).toBeLessThan(130);
    // The click looks for the button by its name, which is of the part you are in.
    await expect.poll(() => parts.textContent).not.toBe(atTheTop);
    await userEvent.click(parts);
    expect(areOpen()).toEqual(["false", "true"]);
    await userEvent.click(pages);
    expect(areOpen()).toEqual(["true", "false"]);
    expect($("#all-pages").getBoundingClientRect().bottom).toBeLessThan(innerHeight);
    // The first tap on something else closes it.
    await userEvent.click($("#all-pages .groups"), { position: { x: 4, y: 4 } });
    expect(areOpen()).toEqual(["false", "false"]);
  });

  it("leaves no dark page behind when a tablet is turned while the list is open", async () => {
    await open(PAGES.merge, merge, { width: 834, height: 1194 });
    await userEvent.click($(".all-pages button"));
    const layer = () => getComputedStyle($(".with-side"), "::before").content;

    expect(layer()).toBe('""');
    await page.viewport(1194, 834);
    expect($("#all-pages").checkVisibility()).toBe(false);
    expect(layer()).toBe("none");
    // The list with the parts of the page still has one.
    await userEvent.click($(".parts button"));
    expect(layer()).toBe('""');
  });

  it("keeps room above a heading for what sticks there, which is less on a phone on its side", async () => {
    const room = () => getComputedStyle(document.documentElement).scrollPaddingTop;

    await open(PAGES.merge, merge, { width: 844, height: 390 });
    expect(room()).toBe("112px");
    await page.viewport(390, 844);
    expect(room()).toBe("172px");
    await page.viewport(1180, 820);
    expect(room()).toBe("172px");
  });

  it("shows the page you are on, also on a low screen", async () => {
    const isShown = (link: HTMLElement) => {
      const [a, b] = [link, $(".doc-menu")].map((part) => part.getBoundingClientRect());

      return a.top >= b.top && a.bottom <= b.bottom;
    };

    await open(PAGES.how, merge, { width: 1440, height: 500 });
    expect($(".doc-menu").scrollTop).toBeGreaterThan(0);
    expect(isShown($(".doc-menu [aria-current]"))).toBe(true);
    // Only as far as it has to.
    await open(PAGES.start, start, { width: 1440, height: 500 });
    expect($(".doc-menu").scrollTop).toBe(0);
    // The last ones are below the edge on a small laptop, and the menu fades out there.
    await page.viewport(1440, 790);
    await expect.poll(() => getComputedStyle($(".doc-menu"), "::after").opacity).toBe("1");
    await page.viewport(1440, 900);
    await expect.poll(() => getComputedStyle($(".doc-menu"), "::after").opacity).toBe("0");
    expect($$(".doc-menu a").every(isShown)).toBe(true);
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

describe("the contents of a long page", () => {
  const list = () => $(".graph");

  it("scroll along with the reader", async () => {
    const FADE = 48;

    await open(PAGES.merge, merge, { width: 1440, height: 700 });
    expect(list().scrollHeight).toBeGreaterThan(list().clientHeight + 100);

    for (const [i, { id }] of merge.contents.entries()) {
      $(`[id="${id}"]`).scrollIntoView({ behavior: "instant" });

      // Of two headings right below each other, it is the second one.
      await expect
        .poll(() => $$(".graph a").indexOf($(".graph [aria-current]")))
        .toBeGreaterThanOrEqual(Math.min(i, merge.contents.length - 2));

      const [now, box] = [$(".graph [aria-current]"), list()].map((part) => part.getBoundingClientRect());
      const { scrollTop, scrollHeight, clientHeight } = list();

      // Clear of where it fades out, which it doesn't at its two ends.
      expect(now.top).toBeGreaterThanOrEqual(box.top + (scrollTop > 1 ? FADE : 0));
      expect(now.bottom).toBeLessThanOrEqual(box.bottom - (scrollTop < scrollHeight - clientHeight - 1 ? FADE : 0));
    }

    scrollTo({ top: 0, behavior: "instant" });
    await expect.poll(() => list().scrollTop).toBe(0);
  });

  it.each([
    [".graph", { width: 1440, height: 700 }],
    [".parts .list", PHONE],
  ])("fade out where there is more, in %s", async (query, screen) => {
    await open(PAGES.merge, merge, screen);

    if (screen === PHONE) {
      await userEvent.click($(".parts button"));
    }

    const edges = () => ["::before", "::after"].map((edge) => Number(getComputedStyle($(query), edge).opacity));

    await expect.poll(edges).toEqual([0, 1]);
    $(query).scrollTop = 200;
    await expect.poll(edges).toEqual([1, 1]);
    $(query).scrollTop = 10_000;
    await expect.poll(edges).toEqual([1, 0]);
  });

  it("don't fade out any more when the window grows, and all of it fits", async () => {
    await open(PAGES.merge, merge, { width: 1440, height: 700 });
    await expect.poll(() => list().dataset.more).toBe("after");
    list().scrollTop = 200;
    await expect.poll(() => list().dataset.more).toBe("before after");
    await page.viewport(1440, 1500);
    await expect.poll(() => list().dataset.more).toBeUndefined();
    await expect.poll(() => getComputedStyle(list(), "::before").opacity).toBe("0");
  });

  it("are in the bar above the text where there is no room for two lists", async () => {
    const width = () => $(".text > p").offsetWidth;

    await open(PAGES.merge, merge, { width: 1280, height: 800 });
    expect($(".graph").checkVisibility()).toBe(true);
    expect($(".where").checkVisibility()).toBe(false);
    expect(width()).toBeGreaterThan(590);
    await page.viewport(1100, 800);
    expect($(".graph").checkVisibility()).toBe(false);
    expect($(".where").checkVisibility()).toBe(true);
    expect($(".doc-menu").checkVisibility()).toBe(true);
    expect($(".all-pages").checkVisibility()).toBe(false);
    expect(width()).toBeGreaterThan(590);
    // An open list covers the rest of the page, with the menu, and makes nothing wider.
    await userEvent.click($(".parts button"));
    expect(document.elementFromPoint(100, 600)).toBe($(".with-side"));
    expect(document.elementFromPoint(1090, 780)).toBe($(".with-side"));
    expect(document.documentElement.scrollWidth).toBe(1100);
  });
});

it("keeps code in a heading on the line of the text around it", async () => {
  await open(PAGES.cleanUp, cleanUp, { width: 1440, height: 900 });
  const headings = $$(".text :is(h2, h3)").filter((heading) => heading.querySelector("code"));

  expect(headings.length).toBeGreaterThan(2);

  for (const heading of headings) {
    expect(heading.offsetHeight).toBeLessThan(Number(getComputedStyle(heading).fontSize.replace("px", "")) * 1.6);
  }
});

it("has no gap between commands and their answer, also in a list", async () => {
  await open(PAGES.install, install, { width: 390, height: 800 });
  const windows = $$(".code.commands");

  expect($$("li > .code.commands").length).toBeGreaterThan(0);

  for (const typed of windows) {
    const below = typed.nextElementSibling as HTMLElement;

    expect(below.classList.contains("answer")).toBe(true);
    // The band already has room for the button.
    expect(getComputedStyle($(".line", typed)).paddingRight).toBe("0px");
    expect(below.getBoundingClientRect().top).toBeCloseTo(typed.getBoundingClientRect().bottom, 0);
  }
});

describe("what a terminal prints", () => {
  const blocks = () => $$(".code.out pre");
  const scrolls = (block: HTMLElement) => block.scrollWidth > block.clientWidth;

  it("only scrolls where its columns don't fit, and only that can have the focus", async () => {
    await open(PAGES.find, find, { width: 1440, height: 900 });
    await expect.poll(() => blocks().filter(({ tabIndex }) => tabIndex === 0)).toEqual(blocks().filter(scrolls));
    expect(blocks().filter(scrolls).length).toBeGreaterThan(0);
    expect(blocks().filter(scrolls).length).toBeLessThan(blocks().length);

    for (const block of blocks().filter(scrolls)) {
      // The columns are what is too wide, and not a sentence below them.
      const { right } = block.getBoundingClientRect();
      const sentences = $$(".line:not(.columns)", block).filter(({ textContent }) => textContent.trim() !== "");

      expect($(".columns", block)).not.toBeNull();
      expect(sentences.every((line) => line.getBoundingClientRect().right <= right)).toBe(true);
    }

    expect($$(".code:not(.out) pre").every(({ tabIndex }) => tabIndex === -1)).toBe(true);
  });

  it("fades out where there is more to the right", async () => {
    await open(PAGES.find, find, { width: 1440, height: 900 });
    const [wide, narrow] = [blocks().find(scrolls), blocks().find((block) => !scrolls(block))] as HTMLElement[];
    const fade = (block: HTMLElement) => getComputedStyle(block.parentElement as HTMLElement, "::after").opacity;

    await expect.poll(() => fade(wide)).toBe("1");
    expect(fade(narrow)).toBe("0");
    wide.scrollLeft = 10_000;
    await expect.poll(() => fade(wide)).toBe("0");
  });

  it("is all there on paper, where nothing scrolls", async () => {
    await open(PAGES.find, find, { width: 720, height: 900 });
    const wide = blocks().find(scrolls) as HTMLElement;

    await cdp().send("Emulation.setEmulatedMedia", { media: "print" });
    const [cutOff, fade] = [scrolls(wide), getComputedStyle(wide.parentElement as HTMLElement, "::after").display];

    await cdp().send("Emulation.setEmulatedMedia", { media: "" });
    expect([cutOff, fade]).toEqual([false, "none"]);
  });
});

it.each([1440, 1180, 768, 390, 320])("breaks a command in the text only between two words, on a screen of %i px", async (width) => {
  await open(PAGES.json, json, { width, height: 800 });
  await open(PAGES.merge, merge, { width, height: 800 });

  for (const word of $$(".text code > :is(.whole, .long)").filter((part) => !part.closest("pre"))) {
    const line = Number(getComputedStyle(word).lineHeight.replace("px", ""));
    const box = (word.closest("p, li, td, th, h2, h3, h4") as HTMLElement).clientWidth;

    // Only what is longer than a whole line is on more than one.
    expect(word.offsetHeight < line * 1.6 || word.offsetWidth > box * 0.8, word.textContent).toBe(true);
  }

  expect($$(".text th code").map(({ textContent }) => textContent)).toContain("--take products=base,products:2=branch");
});

describe("the squares where lines cross", () => {
  /** How far the inside of a square is from its middle, and its outline. */
  const [INSIDE, OUTLINE] = [3, 5];

  /** Every square you can see: the corners of a cell, and the lower ones of the bar. Not under the top bar, the bar itself or its list. */
  function squares() {
    const bar = $(".where").getBoundingClientRect();
    const list = $$(".where .list").find(({ hidden }) => !hidden);
    const over = [bar, list?.getBoundingClientRect()].filter((box) => box !== undefined);

    return $$(".cell, .where")
      .filter((cell) => cell.checkVisibility() && getComputedStyle(cell, "::after").display !== "none")
      .flatMap((cell) => {
        const { left, right, top, bottom } = cell.getBoundingClientRect();
        const heights = cell.matches(".where, .a-head") ? [bottom - 1] : [top, bottom - 1];

        return heights.flatMap((y) => [left, right - 1].map((x) => ({ cell, x: Math.round(x), y: Math.round(y) })));
      })
      .filter(({ y }) => y - OUTLINE > $(".top").offsetHeight && y + OUTLINE < innerHeight)
      .filter(({ cell, y }) => cell.matches(".where") || !over.some((box) => y > box.top + 7 && y < box.bottom + 7));
  }

  /** The ones that are not whole, or that have a line through them. */
  async function broken() {
    // Not with page.screenshot(), which makes the window as high as the page.
    const { data } = await cdp().send("Page.captureScreenshot");
    const image = new Image();

    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d") as OffscreenCanvasRenderingContext2D;

    context.drawImage(image, 0, 0);
    expect([image.width, image.height]).toEqual([innerWidth, innerHeight]);
    const red = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[0];
    const steps = Array.from({ length: INSIDE * 2 + 1 }, (_, i) => i - INSIDE);

    return squares()
      .filter(({ x, y }) => {
        const filled = steps.every((i) => steps.every((j) => red(x + i, y + j) < 20));

        return !filled || [red(x - OUTLINE, y), red(x + OUTLINE, y), red(x, y - OUTLINE), red(x, y + OUTLINE)].some((edge) => edge < 50);
      })
      .map(({ cell, x, y }) => `${cell.className} at ${x}, ${y}`);
  }

  it.each([1440, 1280, 1279, 1100, 1099, 700])("are filled and on top of the lines on a screen of %i px", async (width) => {
    await open(PAGES.merge, merge, { width, height: 800 });

    for (const top of [0, 100, 3000, document.documentElement.scrollHeight]) {
      scrollTo({ top, behavior: "instant" });
      await expect.poll(broken).toEqual([]);
    }

    expect(squares().length).toBeGreaterThan(4);
  });

  it.each([1180, 768])("stay that way next to the bar and an open list on a screen of %i px", async (width) => {
    await open(PAGES.merge, merge, { width, height: 800 });
    await userEvent.click($(".parts button"));
    await expect.poll(broken).toEqual([]);
    expect(squares().some(({ cell }) => cell.matches(".where"))).toBe(true);
  });
});

// While the page starts, the browser loads the styles that are in it once more. blog.css can come after docs.css then, for a moment.
it.each([1440, 1180, 768, 390])("moves nothing on a screen of %i px when the styles of the blog come last", async (width) => {
  await open(PAGES.find, find, { width, height: 900 });

  const places = () =>
    $$(".blog *").map((part) => {
      const { left, top, width: wide, height } = part.getBoundingClientRect();

      return [part.className, left, top, wide, height, getComputedStyle(part).color];
    });

  const before = places();
  const late = document.createElement("style");

  late.textContent = blogStyles;
  document.head.append(late);
  const after = places();

  late.remove();
  expect(after).toEqual(before);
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

  it.each([320, 390, 640, 768, 1000, 1100, 1280, 1440])("are green and never behind the text on a screen of %i px", async (width) => {
    await motion("reduce");

    for (const [what, text] of [
      [PAGES.start, start],
      [PAGES.compare, compare],
      [PAGES.merge, merge],
    ] as const) {
      await open(what, text, { width, height: 800 });
      await document.fonts.ready;
      await expect.poll(() => drawn().length).toBeGreaterThan(300);
      const strong = drawn().filter(({ alpha }) => alpha > 100);

      expect(strong.length).toBeGreaterThan(0);
      expect(strong.every(({ color }) => color[1] - color[0] > 60)).toBe(true);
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
