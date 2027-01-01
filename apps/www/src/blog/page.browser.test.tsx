/** The articles in a real Chrome, used as a visitor does. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

// Before ./page, which brings blog.css: on the website that comes last too.
import "../styles/app.css";
import "../home/home.css";

import { INSTALL, PROMPT } from "../home/commands";
import { FromBlog } from "../home/from-blog";
import { $, $$ } from "../home/stage";
import { ALL, ARTICLES, AUTHOR, AUTHOR_PATH, type Article } from "./articles";
import { articleMarkdown } from "./markdown";
import { ArticlePage, AuthorPage, BlogPage } from "./page";
import * as text from "./postgres-database-per-git-worktree.mdx";
import * as prismaText from "./prisma-reset-keep-your-data.mdx";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;
/** The addresses that were asked for to count a click. */
let counted: string[];

/** The block of commands that starts with `command`. */
const block = (command: string): HTMLElement => {
  const found = $$(".code:not(.out)").find(({ textContent }) => textContent.startsWith(command));

  if (!found) {
    throw new Error(`No block starts with ${command}`);
  }

  return found;
};

/** Articles that don't exist, about two subjects. The third is one to begin with. */
const made = (count: number): Article[] =>
  Array.from({ length: count }, (_, i) => ({
    ...ARTICLES.worktrees,
    slug: `article-${i + 1}`,
    title: `Article ${i + 1}`,
    subject: i % 2 ? "Data" : "Branches",
    first: i === 2,
    updated: ARTICLES.worktrees.published,
  }));

const titles = (selector = ".a-card"): string[] => $$(`${selector} :is(h2, h3)`).map(({ textContent }) => textContent);
const show = (node: ReactNode) => act(() => root.render(node));

/** As in a browser that doesn't let the page copy anything. */
function blockCopying(): void {
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
  vi.spyOn(document, "execCommand").mockReturnValue(false);
}

beforeEach(async () => {
  counted = [];
  // Also stops a smooth scroll that the test before this one started.
  scrollTo({ top: 0, behavior: "instant" });
  const real = window.fetch.bind(window);

  vi.spyOn(window, "fetch").mockImplementation((address, options) => {
    if (!String(address).startsWith("/c/")) {
      return real(address, options);
    }

    counted.push(String(address));

    return Promise.resolve(new Response());
  });

  const place = document.createElement("div");

  document.body.append(place);
  root = createRoot(place);
  await show(<ArticlePage article={ARTICLES.worktrees} text={text} />);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await act(() => root.unmount());
  document.body.replaceChildren();
  history.replaceState(null, "", location.pathname);
  await page.viewport(1280, 800);
});

it("copies a block of commands as it is written, and says so for two seconds", async () => {
  const commands = block("git worktree add");
  const button = $(".copy", commands);

  await userEvent.click(button);
  await expect.poll(() => button.classList.contains("copied")).toBe(true);
  expect(await navigator.clipboard.readText()).toBe("git worktree add -b fix-tax ../shop-fix-tax\ncp .env ../shop-fix-tax/.env");
  await expect.poll(() => $("#live").textContent).toBe("Copied.");
  await expect.poll(() => button.classList.contains("copied"), { timeout: 3000 }).toBe(false);
  // Only the buttons for the install command and the prompt are counted.
  expect(counted).toEqual([]);
});

describe("the box to install Branchkit", () => {
  const button = (kind: string): HTMLElement => $(`.install-box [data-copy=${kind}]`);

  it.each([
    ["prompt", PROMPT, "Prompt copied, ready to paste into your coding agent."],
    ["install", INSTALL, "Command copied, ready to run in your terminal."],
  ])("copies the %s, which is what it shows", async (kind, copied, said) => {
    const label = button(kind).textContent;

    await userEvent.click(button(kind));
    await expect.poll(() => button(kind).textContent).toBe("Copied");
    expect(await navigator.clipboard.readText()).toBe(copied);
    expect($("code", button(kind).parentElement as HTMLElement).textContent).toBe(copied);
    expect(counted).toEqual([`/c/${kind}-article`]);
    await expect.poll(() => $("#live").textContent).toBe(said);
    // The text is next to the button, so there is no panel that says it again.
    expect($$(".said")).toEqual([]);
    await expect.poll(() => button(kind).textContent, { timeout: 3000 }).toBe(label);
  });

  it("selects the text when copying does not work", async () => {
    blockCopying();
    await userEvent.click(button("install"));
    await expect.poll(() => button("install").textContent).toBe("Copy failed");
    expect(String(getSelection())).toBe(INSTALL);
    await expect.poll(() => $("#live").textContent).toBe("Copying failed, so copy this text yourself.");
  });
});

it("selects the commands when copying does not work, and says so", async () => {
  blockCopying();
  const button = $(".copy", block("branchkit init"));

  await userEvent.click(button);
  await expect.poll(() => $("#live").textContent).toBe("Copying did not work. The text is selected, so you can copy it yourself.");
  expect(button.classList.contains("copied")).toBe(false);
  expect(String(getSelection())).toBe("branchkit init");
});

it("copies one command of a window with several, without the prompt or the answer", async () => {
  await show(<ArticlePage article={ARTICLES.prismaReset} text={prismaText} />);

  const [first, second, ...others] = $$(".copy", block("git checkout -b add-sale"));

  expect(others).toEqual([]);
  await expect.element(page.getByRole("button", { name: "Copy: git checkout -b add-sale" })).toBeInTheDocument();
  await userEvent.click(second);
  await expect.poll(() => second.classList.contains("copied")).toBe(true);
  expect(first.classList.contains("copied")).toBe(false);
  expect(await navigator.clipboard.readText()).toBe("branchkit new");
});

it("has nothing to copy on what a terminal prints", () => {
  expect($$(".code.out").length).toBeGreaterThan(0);
  expect($$(".code.out .copy")).toEqual([]);
});

it("copies the command with the big button, and counts it for the blog", async () => {
  await userEvent.click($("[data-place=blog]"));
  await expect.poll(() => navigator.clipboard.readText()).toBe(INSTALL);
  expect(counted).toEqual(["/c/install-blog"]);
});

it("names the column of every cell in the table, for phones", () => {
  const [, ...columns] = $$("thead th").map(({ textContent }) => textContent);

  for (const row of $$("tbody tr")) {
    expect($$("td", row).map(({ dataset }) => dataset.name)).toEqual(columns);
  }
});

it("keeps a name in the text on one line, and lets a command go on at the next word", () => {
  const code = (words: string): Element | undefined => $$(".prose p code, .prose li code").find(({ textContent }) => textContent === words);

  expect(code("add-sale")?.firstElementChild?.className).toBe("whole");

  expect($$("span", code("branchkit undo") as HTMLElement).map(({ textContent }) => textContent)).toEqual(["branchkit", "undo"]);
});

describe("a heading", () => {
  it("has a link to itself, which also copies its address", async () => {
    const link = $("#merge .to-here");

    await expect.element(page.getByRole("link", { name: "Copy link to: Merge your code and your data" })).toBeInTheDocument();
    await userEvent.click(link);
    await expect.poll(() => link.classList.contains("copied")).toBe(true);
    expect(await navigator.clipboard.readText()).toBe(`${location.href.replace(/#.*/, "")}#merge`);
    expect(location.hash).toBe("#merge");
  });

  it("is called what it says, without the link", () => {
    for (const heading of $$(".prose :is(h2, h3)[aria-labelledby]")) {
      expect($(`#${heading.getAttribute("aria-labelledby")}`).textContent).toBe(heading.textContent);
    }
  });
});

describe("the button to copy the article", () => {
  const [main, more] = [".copy-page .btn", ".copy-page [aria-expanded]"];
  const isOpen = () => $("#copy-ways").checkVisibility();

  it("copies it as markdown, the same as in its file", async () => {
    await userEvent.click($(main));
    await expect.poll(() => $(main).textContent).toBe("Copied");
    expect(await navigator.clipboard.readText()).toBe(articleMarkdown(ARTICLES.worktrees, text));
    await expect.poll(() => $("#live").textContent).toBe("Copied.");
    await expect.poll(() => $(main).textContent, { timeout: 3000 }).toBe("Copy page");
  });

  it("opens a list with the markdown file and the address", async () => {
    expect(isOpen()).toBe(false);
    await userEvent.click($(more));
    expect(isOpen()).toBe(true);
    expect($("#copy-ways a").getAttribute("href")).toBe("/blog/postgres-database-per-git-worktree.md");
    await userEvent.click($("#copy-ways li:last-child button"));
    await expect.poll(() => $(main).textContent).toBe("URL copied");
    expect(await navigator.clipboard.readText()).toBe("https://branchkit.dev/blog/postgres-database-per-git-worktree");
    // The list closes, and the keyboard goes on from the button that says what happened.
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe($(main));
  });

  it("closes the list with Escape", async () => {
    await userEvent.click($(more));
    await userEvent.keyboard("{Escape}");
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe($(more));
  });

  it("says so when copying does not work", async () => {
    blockCopying();
    await userEvent.click($(main));
    await expect.poll(() => $(main).textContent).toBe("Copy failed");
    await expect.poll(() => $("#live").textContent).toBe("Copying did not work.");
  });
});

describe("the figures", () => {
  it("have one drawing for a phone and one for a desktop, which say the same", () => {
    expect($$(".fig")).toHaveLength(3);
    const words = (drawing: Element) => $$("text", drawing as HTMLElement).map(({ textContent }) => textContent);

    for (const figure of $$(".fig")) {
      const [phone, desktop] = $$(".pic", figure);

      expect(words(phone).length).toBeGreaterThan(5);
      expect(words(phone).toSorted()).toEqual(words(desktop).toSorted());
      // And in words, for who can't see it.
      expect($("figcaption > p + p", figure).textContent).not.toBe("");
    }
  });

  it.each([320, 390, 1280])("have all their text in the picture on a screen of %d pixels", async (width) => {
    await page.viewport(width, 800);
    const drawings = $$(".plate .pic").filter((drawing) => drawing.checkVisibility());

    expect(drawings).toHaveLength(3);

    for (const drawing of drawings) {
      const frame = drawing.getBoundingClientRect();

      for (const line of $$("text", drawing)) {
        const { left, right } = line.getBoundingClientRect();

        expect(left).toBeGreaterThan(frame.left);
        expect(right).toBeLessThan(frame.right);
      }
    }
  });

  it("have their colors on paper, also when nobody scrolled to them", async () => {
    const last = $$(".fig .pic .g").at(-1) as HTMLElement;

    const colorOn = async (media: string) => {
      await cdp().send("Emulation.setEmulatedMedia", { media });

      return getComputedStyle(last).color;
    };

    expect(last.closest(".in")).toBeNull();
    const waiting = await colorOn("screen");
    const onPaper = await colorOn("print");

    await colorOn("");
    // The green of the stylesheet for paper, and not the gray of a figure that waits.
    expect(onPaper).toBe("rgb(0, 125, 72)");
    expect(waiting).not.toBe(onPaper);
  });
});

describe("the contents of an article", () => {
  /** A smooth scroll through the whole article takes about a second. */
  const SCROLL = { timeout: 4000 };
  const names = text.contents.map(({ name }) => name);

  /** What is marked as read, and where the reader is. */
  const marked = (nav: string) => ({
    past: $$(`${nav} .past`).map(({ textContent }) => textContent),
    now: $$(`${nav} [aria-current]`).map(({ textContent }) => textContent),
  });

  const read = () => Number($(".graph").style.getPropertyValue("--read"));

  it("scroll along with the reader where they don't fit, and fade out where there is more", async () => {
    const list = $(".graph");
    const edges = () => ["::before", "::after"].map((edge) => getComputedStyle(list, edge).opacity);

    // All of them fit on a laptop.
    expect(list.scrollHeight).toBe(list.clientHeight);
    expect(edges()).toEqual(["0", "0"]);
    await page.viewport(1280, 380);
    await expect.poll(edges).toEqual(["0", "1"]);

    $$(".text h2, .text h3")
      .find(({ id }) => id === text.contents.at(-1)?.id)
      ?.scrollIntoView({ behavior: "instant" });

    await expect.poll(() => list.scrollTop).toBeGreaterThan(0);
    await expect.poll(edges).toEqual(["1", "0"]);
    const [now, box] = [$(".graph [aria-current]"), list].map((part) => part.getBoundingClientRect());

    expect(now.top).toBeGreaterThan(box.top + 48);
    expect(now.bottom).toBeLessThanOrEqual(box.bottom);
  });

  it("follow the reader on a large screen", async () => {
    expect(marked(".graph")).toEqual({ past: [], now: [] });
    expect(read()).toBe(0);

    for (const at of [0, 4, names.length - 1]) {
      $$(".graph a")[at].click();
      // Where `scroll-padding-top` puts it. A click before that gets lost here, though not on the website.
      await expect.poll(() => Math.round($(`#${text.contents[at].id}`).getBoundingClientRect().top), SCROLL).toBe(112);
      await expect.poll(() => marked(".graph")).toEqual({ past: names.slice(0, at), now: [names[at]] });
      expect(read()).toBeGreaterThan(at / names.length);
    }

    scrollTo(0, document.documentElement.scrollHeight);
    await expect.poll(read, SCROLL).toBe(1);
  });

  it("scroll smoothly only after a click, so that Safari can bring the reader back after a reload", () => {
    const html = document.documentElement;

    html.classList.remove("smooth");
    expect(getComputedStyle(html).scrollBehavior).toBe("auto");
    expect(history.scrollRestoration).toBe("auto");
    $(".graph a").click();
    expect(getComputedStyle(html).scrollBehavior).toBe("smooth");
  });

  it("all fit next to the text on a low screen", async () => {
    await page.viewport(1280, 560);
    $(`#${text.contents[4].id}`).scrollIntoView({ behavior: "instant" });
    expect($$(".graph a").at(-1)?.getBoundingClientRect().bottom).toBeLessThan(560);
  });

  it("are a bar that says where the reader is on a phone", async () => {
    await page.viewport(390, 800);
    const button = $(".where button");

    expect(button.textContent).toBe("In this article: In this article");

    for (const at of [1, 3, names.length - 1]) {
      await userEvent.click(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      await userEvent.click($$(".where a")[at]);
      await expect.poll(() => $(".where .now").textContent, SCROLL).toBe(names[at]);
      expect(marked(".where")).toEqual({ past: names.slice(0, at), now: [names[at]] });
      expect(button.getAttribute("aria-expanded")).toBe("false");
      // The heading is right below the bar, not under it.
      const gap = $(`#${text.contents[at].id}`).getBoundingClientRect().top - button.getBoundingClientRect().bottom;

      expect(gap).toBeGreaterThan(0);
    }
  });

  it("open below the menu on a phone, with every part in reach", async () => {
    await page.viewport(390, 700);
    const [bar, list] = [$(".where"), $(".where .list")];
    const links = $$(".where a");

    const isInView = (link: HTMLElement) => {
      const [a, b] = [link, list].map((part) => part.getBoundingClientRect());

      return a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
    };

    expect(bar.getBoundingClientRect().top).toBeGreaterThan(300);
    await userEvent.click($(".where button"));
    await expect.poll(() => bar.getBoundingClientRect().top, SCROLL).toBeCloseTo($(".top").offsetHeight, 0);
    expect(list.getBoundingClientRect().bottom).toBeLessThan(innerHeight);
    expect(isInView(links[0])).toBe(true);
    // The last one is there after a scroll down, and not off the side.
    expect(isInView(links.at(-1) as HTMLElement)).toBe(false);
    list.scrollTop = list.scrollHeight;
    expect(isInView(links.at(-1) as HTMLElement)).toBe(true);
    // A tap next to the list closes it, and does nothing to what is behind it.
    const behind = document.elementFromPoint(20, innerHeight - 4);

    expect(behind).toBe($(".with-side"));
    behind?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await expect.poll(() => list.hidden).toBe(true);
    // Next time it opens at the part the reader is in.
    location.hash = text.contents[names.length - 2].id;
    await expect.poll(() => $(".where .now").textContent, SCROLL).toBe(names.at(-2));
    await userEvent.click($(".where button"));
    expect(isInView(links.at(-2) as HTMLElement)).toBe(true);
    location.hash = "";
  });

  // Otherwise Safari on an iPhone stops showing the page behind its own bar, also after the list closes.
  it("keep what sticks off the bottom of the screen", async () => {
    await page.viewport(390, 700);
    const [bar, list] = [$(".where"), $(".where .list")];
    const position = () => getComputedStyle(bar).position;

    // The bar itself, halfway over the bottom edge.
    scrollBy({ top: bar.getBoundingClientRect().top - innerHeight + 20, behavior: "instant" });
    await expect.poll(position).toBe("relative");
    scrollTo({ top: 0, behavior: "instant" });
    // While the bar moves up, the list has only the room below it.
    const seen: number[] = [];
    const look = () => seen.push(list.getBoundingClientRect().bottom);

    addEventListener("scroll", look);
    await userEvent.click($(".where button"));
    look();
    await expect.poll(() => bar.getBoundingClientRect().top, SCROLL).toBeCloseTo($(".top").offsetHeight, 0);
    removeEventListener("scroll", look);
    expect(position()).toBe("sticky");
    expect(Math.max(...seen)).toBeLessThan(innerHeight);
    expect(list.clientHeight).toBeGreaterThan(400);
    // The layer over the page does reach the bottom, and is not in the bar.
    expect(getComputedStyle(bar, "::before").content).toBe("none");
    expect(document.elementFromPoint(20, innerHeight - 4)).toBe($(".with-side"));
    // A tablet that is turned has the contents next to the text, so there is no open list any more.
    await page.viewport(1194, 834);
    expect(getComputedStyle($(".with-side"), "::before").content).toBe("none");
  });

  it("close with Escape and with a tap on something else", async () => {
    await page.viewport(390, 800);
    const button = $(".where button");
    const isOpen = () => button.getAttribute("aria-expanded") === "true";

    await userEvent.click(button);
    $$(".where a")[2].focus();
    await userEvent.keyboard("{Shift}");
    expect(isOpen()).toBe(true);
    await userEvent.keyboard("{Escape}");
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(button);
    await userEvent.click(button);
    await userEvent.click($(".top"), { position: { x: 4, y: 4 } });
    expect(isOpen()).toBe(false);
  });
});

describe("the picture of an article", () => {
  const cover: Article["cover"] = {
    things: [
      ["file", 0.1, 0.12, "w", 1],
      ["database", 0.86, 0.88, "g", 2],
    ],
    lines: [[0, 1, "g"]],
  };

  it("is on its card and at the top of its page", async () => {
    const [first, ...others] = made(2);
    const articles = [{ ...first, cover }, ...others];

    await show(<ArticlePage article={articles[0]} text={text} articles={articles} />);
    expect($$(".with-cover .cover")).toHaveLength(1);
    expect($$(".with-cover canvas")).toHaveLength(0);
    await show(<BlogPage articles={articles} />);
    expect($$(".a-card").map((card) => card.querySelectorAll(".panel .cover").length)).toEqual([1, 0]);
  });

  it("leaves no empty place when there is none", async () => {
    const articles = made(2);

    await show(<ArticlePage article={articles[0]} text={text} articles={articles} />);
    expect($$(".with-cover, .cover, .panel")).toHaveLength(0);
    await show(<BlogPage articles={articles} />);
    expect($$(".cover, .panel")).toHaveLength(0);
  });
});

describe("the green squares", () => {
  const motion = (value: "reduce" | "no-preference") =>
    cdp().send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });

  /** How much of a part of the canvas is green, from 0 to 1. Without a part: all of it. */
  const drawn = (canvas: HTMLCanvasElement, box: DOMRect = canvas.getBoundingClientRect()) => {
    const at = canvas.getBoundingClientRect();
    const [left, top] = [Math.max(box.left, at.left), Math.max(box.top, at.top)];
    const [width, height] = [Math.min(box.right, at.right) - left, Math.min(box.bottom, at.bottom) - top];

    if (width < 1 || height < 1) {
      return 0;
    }

    const context = canvas.getContext("2d") as CanvasRenderingContext2D;
    const { data } = context.getImageData(left - at.left, top - at.top, width, height);

    return data.filter((value, i) => i % 4 === 3 && value > 0).length / (data.length / 4);
  };

  const canvases = () => $$(".a-card canvas") as HTMLCanvasElement[];

  /** At least this much of the canvas is green, and none of it is behind a text or a button of the same place. */
  async function expectClear(canvas: HTMLCanvasElement, least = 0.01) {
    await expect.poll(() => drawn(canvas)).toBeGreaterThan(least);
    const range = document.createRange();

    for (const part of $$(":is(h1, h2, h3, p, .btn)", canvas.parentElement as HTMLElement)) {
      range.selectNodeContents(part);

      for (const box of part.matches(".btn") ? [part.getBoundingClientRect()] : range.getClientRects()) {
        expect(drawn(canvas, box as DOMRect)).toBe(0);
      }
    }
  }

  afterEach(() => motion("no-preference"));

  it.each([320, 390, 700, 1280])("are never behind the text or the button of a card on a screen of %d pixels", async (width) => {
    await motion("reduce");
    await page.viewport(width, 800);

    for (const articles of [undefined, made(7)]) {
      await show(<BlogPage articles={articles} />);
      await document.fonts.ready;
      expect(canvases()).toHaveLength(titles().length);

      for (const canvas of canvases()) {
        await expectClear(canvas);
      }
    }
  });

  it.each([320, 390, 700, 1000, 1280])("are never behind the text of a card on the homepage on a screen of %d pixels", async (width) => {
    await motion("reduce");
    await page.viewport(width, 800);
    const long = made(3).map((article, i) => ({ ...article, title: "A long title about databases ".repeat(i + 1) }));

    for (const articles of [undefined, made(1), long]) {
      await show(null);
      await show(<FromBlog articles={articles} />);
      await document.fonts.ready;
      const cards = $$(".from-blog li a");

      expect(cards.length).toBeGreaterThan(0);

      for (const card of cards) {
        // The subject with the date, and the title: what expectClear looks at.
        expect($$(":is(p, h3)", card)).toHaveLength(2);
        await expectClear($("canvas", card) as HTMLCanvasElement);
      }
    }
  });

  it("stay clear of the title on the homepage when the screen gets narrower", async () => {
    await motion("reduce");
    await page.viewport(1440, 800);
    await show(null);
    // Two cards: with three, the canvas gets narrower along with them.
    await show(<FromBlog articles={ALL.slice(0, 2)} />);
    await document.fonts.ready;
    const canvas = $(".from-blog canvas") as HTMLCanvasElement;

    await expectClear(canvas);
    const before = [canvas.toDataURL(), canvas.width];

    await page.viewport(1200, 800);
    await expect.poll(() => canvas.toDataURL()).not.toBe(before[0]);
    // The canvas itself is as large as it was.
    expect(canvas.width).toBe(before[1]);
    // The screen can get there in more than one step.
    await vi.waitFor(() => expectClear(canvas), { timeout: 4000 });
  });

  it.each([320, 390, 700, 820, 1280])("are never behind the text at the top of an article on a screen of %d pixels", async (width) => {
    await motion("reduce");
    await page.viewport(width, 800);

    const long = {
      ...ARTICLES.worktrees,
      slug: "long",
      title: "A long title about databases ".repeat(5),
      description: "More about it. ".repeat(20),
    };

    for (const article of [...Object.values(ARTICLES), long]) {
      await show(<ArticlePage article={article} text={text} />);
      await document.fonts.ready;
      await expectClear($(".a-head canvas") as HTMLCanvasElement);
    }
  });

  it.each([320, 390, 641, 820, 1280])("come off the photo of the author on a screen of %d pixels", async (width) => {
    await motion("reduce");
    await page.viewport(width, 800);
    await show(<AuthorPage />);
    await document.fonts.ready;
    const canvas = $(".about canvas") as HTMLCanvasElement;

    await expectClear(canvas, 0.004);
    // The photo is round, so there can be a square in a corner of the box around it.
    const { x, y, width: size } = $(".about .author").getBoundingClientRect();

    expect(drawn(canvas, new DOMRect(x + size * 0.15, y + size * 0.15, size * 0.7, size * 0.7))).toBe(0);
    // They are close to it and end before the edge of the screen.
    expect(drawn(canvas, new DOMRect(x + size, y, size, size))).toBeGreaterThan(0.05);
    const { right, top } = $(".person").getBoundingClientRect();

    expect(drawn(canvas, new DOMRect(right - 9, 0, 9, innerHeight))).toBe(0);
    // Next to the photo they hide the line, and at the end they are only on the line.
    expect(drawn(canvas, new DOMRect(x + size, top, 100, 1))).toBe(1);
    expect(drawn(canvas, new DOMRect(0, top, x, 1))).toBe(0);
    const row = Array.from({ length: Math.floor(right - x - size) }, (_, i) => x + size + i);
    const last = row.findLast((at) => drawn(canvas, new DOMRect(at, top - 1, 1, 1)) > 0) as number;

    expect(last).toBeGreaterThan(x + size + 100);
    expect(drawn(canvas, new DOMRect(last - 30, 0, 40, top - 4))).toBe(0);
    expect(drawn(canvas, new DOMRect(last - 30, top + 5, 40, 80))).toBe(0);
  });

  it.each([320, 390, 1280])("curve around the photo of the author on a screen of %d pixels", async (width) => {
    await motion("reduce");
    await page.viewport(width, 800);
    await show(<AuthorPage />);
    const canvas = $(".about canvas") as HTMLCanvasElement;

    await expect.poll(() => drawn(canvas)).toBeGreaterThan(0);
    const { x, top, bottom, width: size } = $(".about .author").getBoundingClientRect();

    // There are squares right above and below the right half of the photo.
    expect(drawn(canvas, new DOMRect(x + size / 2, top - 30, size / 2, 30))).toBeGreaterThan(0);
    expect(drawn(canvas, new DOMRect(x + size / 2, bottom, size / 2, 30))).toBeGreaterThan(0);
  });

  it("stay the same around the photo when the screen gets wider", async () => {
    await motion("reduce");

    const around = async (width: number) => {
      await page.viewport(width, 800);
      await show(null);
      await show(<AuthorPage />);
      const canvas = $(".about canvas") as HTMLCanvasElement;

      await expect.poll(() => drawn(canvas)).toBeGreaterThan(0);

      return [...(canvas.getContext("2d") as CanvasRenderingContext2D).getImageData(0, 0, 600, 320).data].join("");
    };

    expect(await around(1440)).toBe(await around(1280));
  });

  it("are different for every article, and the same every time", async () => {
    await motion("reduce");

    const pictures = async () => {
      await show(<BlogPage articles={made(4)} />);
      await expect.poll(() => canvases().every((canvas) => drawn(canvas) > 0)).toBe(true);

      return canvases().map((canvas) => canvas.toDataURL());
    };

    const first = await pictures();

    expect(new Set(first).size).toBe(4);
    await show(null);
    expect(await pictures()).toEqual(first);
  });

  it("come in once the card is in view", async () => {
    const open = async () => {
      await show(null);
      await show(<ArticlePage article={ARTICLES.worktrees} text={text} />);

      return canvases()[0];
    };

    await motion("reduce");
    const still = await open();

    await expect.poll(() => drawn(still)).toBeGreaterThan(0);
    const finished = drawn(still);

    await motion("no-preference");
    const canvas = await open();

    await expect.poll(() => canvas.width).toBe(still.width);
    expect(drawn(canvas)).toBe(0);
    canvas.scrollIntoView({ behavior: "instant" });
    await expect.poll(() => drawn(canvas)).toBeGreaterThan(0);
    expect(drawn(canvas)).toBeLessThan(finished);

    // After about a second nothing moves any more, and it is the same picture as without motion.
    const isStill = async () => {
      const before = canvas.toDataURL();

      await new Promise((resolve) => setTimeout(resolve, 250));

      return canvas.toDataURL() === before;
    };

    await expect.poll(isStill, { timeout: 4000 }).toBe(true);
    expect(drawn(canvas)).toBeCloseTo(finished, 2);
  });

  it("are left out when the browser doesn't let the page draw", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    await show(<BlogPage articles={made(2)} />);
    expect(titles()).toEqual(["Article 1", "Article 2"]);
  });
});

describe("below an article", () => {
  it("is nothing to read next while there is no other one", async () => {
    await show(<ArticlePage article={ARTICLES.worktrees} text={text} articles={[ARTICLES.worktrees]} />);
    expect($$(".next-head")).toEqual([]);
  });

  it("are at most three others, first the ones about the same subject", async () => {
    const [article, ...others] = made(6);

    await show(<ArticlePage article={article} text={text} articles={[article, ...others]} />);
    expect(titles()).toEqual(["Article 3", "Article 5", "Article 2"]);
    expect($$(".three .a-card")).toHaveLength(3);
    // The only date on the page is that of the article itself.
    expect($$("time")).toHaveLength(1);
    await show(<ArticlePage article={article} text={text} articles={[article, others[0]]} />);
    expect($$(".two .a-card")).toHaveLength(1);
  });

  it("are not articles of this page: only its own text is one", async () => {
    await show(<ArticlePage article={ARTICLES.worktrees} text={text} articles={[ARTICLES.worktrees, ...made(3)]} />);
    expect($$("article")).toHaveLength(1);
    expect($$("article .a-card")).toEqual([]);
  });

  it("says when the article was updated, only if that was on a later day", async () => {
    const published = "2027-01-12T00:30:00+01:00";

    await show(<ArticlePage article={{ ...ARTICLES.worktrees, published, updated: "2027-01-12T23:30:00+01:00" }} text={text} />);
    expect($(".strip .meta p:last-child").textContent).toBe("Creator of Branchkit · Published on 12 January 2027 ");
    await show(<ArticlePage article={{ ...ARTICLES.worktrees, published, updated: "2027-05-20T23:30:00-05:00" }} text={text} />);
    expect($(".strip .meta p:last-child").textContent).toBe("Creator of Branchkit · Published on 12 January 2027 · Updated on 20 May 2027");
  });
});

it("has the author's profiles at the end of an article, not at the top", async () => {
  await show(<ArticlePage article={ARTICLES.worktrees} text={text} />);
  expect($$(".strip .by a").map((link) => link.getAttribute("href"))).toEqual([AUTHOR_PATH]);
  expect($$(".written-by .profiles a").map((link) => link.getAttribute("href"))).toEqual([AUTHOR.url, AUTHOR.linkedin]);
});

describe("the page of the author", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("lists all %i articles, newest first, without a gap in the last row", async (count) => {
    await show(<AuthorPage articles={made(count)} />);
    expect(titles()).toEqual(made(count).map(({ title }) => title));
    const last = $$(".a-card").at(-1) as HTMLElement;

    expect(Math.abs($(".grid").getBoundingClientRect().right - last.getBoundingClientRect().right)).toBeLessThan(2);
  });
});

it.each([
  ["overview", BlogPage],
  ["page of the author", AuthorPage],
])("has every card on the %s as an article in a list", async (_, Page) => {
  await show(<Page articles={made(5)} />);
  expect($$(".grid > li > article > .a-card")).toHaveLength(5);
  expect($$("article")).toHaveLength(5);
});

describe("the overview", () => {
  it.each([3, 5, 6, 7])("has no gap in its last row with %i articles", async (count) => {
    await show(<BlogPage articles={made(count)} />);

    for (const grid of $$(".grid")) {
      const last = $$(".a-card", grid).at(-1) as HTMLElement;

      expect(Math.abs(grid.getBoundingClientRect().right - last.getBoundingClientRect().right)).toBeLessThan(2);
    }
  });

  it("has one large card, without a filter, while there is one article", async () => {
    await show(<BlogPage articles={[ARTICLES.worktrees]} />);
    expect(titles(".big")).toEqual([ARTICLES.worktrees.title]);
    expect($$(".filter")).toEqual([]);
  });

  it("has the article to begin with on top", async () => {
    await show(<BlogPage articles={made(5)} />);
    expect(titles()).toEqual(["Article 3", "Article 1", "Article 2", "Article 4", "Article 5"]);
    expect(titles(".big")).toEqual(["Article 3"]);
    expect($$(".a-card .btn").map(({ textContent }) => textContent)).toEqual(Array.from({ length: 5 }, () => "Read the article"));
    expect($$(".filter")).toEqual([]);
  });

  it("shows the articles about one subject", async () => {
    await show(<BlogPage articles={made(7)} />);
    const [all, branches, data, ...rest] = $$(".filter button");

    expect(rest).toEqual([]);
    expect($(".filter .sr").textContent).toBe("All 7 articles");
    await userEvent.click(data);
    expect(titles()).toEqual(["Article 2", "Article 4", "Article 6"]);
    expect($(".filter .sr").textContent).toBe("3 articles about data");
    expect([all, branches, data].map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    await userEvent.click(all);
    expect(titles()).toHaveLength(7);
    await show(<BlogPage articles={made(7).map((article, i) => ({ ...article, subject: i ? "Branches" : "Migrations" }))} />);
    await userEvent.click($$(".filter button")[2]);
    expect($(".filter .sr").textContent).toBe("1 article about migrations");
  });
});
