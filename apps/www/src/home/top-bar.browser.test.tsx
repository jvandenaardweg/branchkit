/** The bar on top of every page in a real Chrome, used as a visitor does. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

// Before the pages, one of which brings blog.css: on the website that comes last too.
import "../styles/app.css";
import "./home.css";

import * as merge from "../../../../docs/merge.md";
import * as start from "../../../../docs/README.md";
import { AboutPage } from "../about/page";
import { ARTICLES } from "../blog/articles";
import { ArticlePage, BlogPage } from "../blog/page";
import * as text from "../blog/postgres-database-per-git-worktree.mdx";
import { DocsPage } from "../docs/page";
import { PAGES } from "../docs/pages";
import { INSTALL, PROMPT, REPO } from "./commands";
import { HomePage } from "./page";
import { $, $$ } from "./stage";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;
/** The addresses that were asked for to count a click. */
let counted: string[];

async function open(what: ReactNode, screen = { width: 1280, height: 800 }): Promise<void> {
  await page.viewport(screen.width, screen.height);
  await act(() => root.render(what));
}

const PHONE = { width: 390, height: 800 };

const word = (name: string): HTMLElement => $(`.top [aria-controls=menu-${name}]`);
const toggle = (): HTMLElement => $(".toggle");

/** The words that go to a page, and where they go: one of this site in the same tab, GitHub in a new one. */
const LINKS = [
  ["Docs", "/docs"],
  ["Blog", "/blog"],
  ["GitHub", `${REPO} _blank`],
];

const links = () => $$(".top li > a") as HTMLAnchorElement[];

/** Clicks on every one of them, and gives where that goes without going there. */
async function follow(before: () => Promise<void>): Promise<string[][]> {
  const went: string[][] = [];

  for (const link of links()) {
    await before();
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });

    link.addEventListener("click", () => went.push([link.textContent, `${link.getAttribute("href")} ${link.target}`.trim()]), {
      once: true,
    });

    await userEvent.click(link);
  }

  return went;
}

/** The dark layer over the page. */
const layer = (): boolean => Boolean(document.querySelector(".shade")?.checkVisibility());

/** The words whose menu is open, which is also what the visitor sees. */
const opened = (): string[] => {
  const names = $$(".top [aria-controls^=menu-][aria-expanded=true]").map(({ textContent }) => textContent);
  const seen = $$(".top .drop").filter((menu) => menu.checkVisibility() && !menu.hidden);

  expect(seen.map(({ id }) => id)).toEqual(names.map((name) => `menu-${name}`));

  return names;
};

const isSeen = (query: string): boolean => $(query).checkVisibility({ visibilityProperty: true });
const scrollDown = (): void => $("#agents").scrollIntoView({ behavior: "instant" });
const rest = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

beforeEach(() => {
  counted = [];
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
});

afterEach(async () => {
  vi.restoreAllMocks();
  // Not on the bar, where the next test would start with an open menu.
  await userEvent.unhover(document.body);
  await act(() => root.unmount());
  document.body.replaceChildren();
  document.documentElement.classList.remove("plays");
  history.replaceState(null, "", location.pathname);
  await page.viewport(1280, 800);
});

describe("a menu", () => {
  it("opens and closes with a click on its word, one at a time", async () => {
    await open(<HomePage />);
    expect(opened()).toEqual([]);

    for (const name of ["Product", "Install"]) {
      await userEvent.click(word(name));
      expect(opened()).toEqual([name]);
    }

    await userEvent.click(word("Install"));
    expect(opened()).toEqual([]);
  });

  it("isn’t what a click on a link opens: that goes to its page", async () => {
    await open(<HomePage />);
    expect(await follow(() => userEvent.hover($(".lede")))).toEqual(LINKS);
    // The mouse still rests on the last one.
    await rest(200);
    expect(opened()).toEqual([]);
  });

  it("is there for Docs too, but only for a mouse that rests on it and with the arrow down", async () => {
    await open(<HomePage />);
    const docs = word("Docs");

    // A click before it opens and one after that both go to the page, and leave no menu over it.
    for (const waits of [false, true]) {
      await userEvent.hover($(".lede"));

      if (waits) {
        await userEvent.hover(docs);
        await expect.poll(opened).toEqual(["Docs"]);
      }

      docs.addEventListener("click", (event) => event.preventDefault(), { once: true });
      await userEvent.click(docs);
      await rest(200);
      expect(opened()).toEqual([]);
    }

    docs.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }));
    await rest(200);
    expect(opened()).toEqual([]);
    expect(docs.hasAttribute("aria-expanded")).toBe(false);
    docs.focus();
    await userEvent.keyboard("{ArrowUp}");
    expect(opened()).toEqual([]);
    await userEvent.keyboard("{ArrowDown}");
    expect(opened()).toEqual(["Docs"]);

    for (const link of $$("#menu-Docs a")) {
      await userEvent.tab();
      expect(document.activeElement).toBe(link);
    }

    await userEvent.keyboard("{Escape}");
    expect(opened()).toEqual([]);
    expect(document.activeElement).toBe(docs);
  });

  it("opens for a mouse that rests on its word, and closes when that leaves", async () => {
    await open(<HomePage />);
    await userEvent.hover(word("Product"));
    expect(opened()).toEqual([]);
    await expect.poll(opened).toEqual(["Product"]);
    // On to the next word, and from there into its menu.
    await userEvent.hover(word("Docs"));
    await expect.poll(opened).toEqual(["Docs"]);
    await userEvent.hover($("#menu-Docs a:last-child"));
    await rest(400);
    expect(opened()).toEqual(["Docs"]);
    await userEvent.hover($(".install"));
    await expect.poll(opened).toEqual([]);
  });

  it("doesn't open for a mouse that only passes by", async () => {
    await open(<HomePage />);
    // Not with Playwright, which can take longer for this than a menu takes to open.
    const passBy = { bubbles: true, pointerType: "mouse" };

    word("Product").dispatchEvent(new PointerEvent("pointerover", passBy));
    word("Product").dispatchEvent(new PointerEvent("pointerout", { ...passBy, relatedTarget: links()[2] }));
    await rest(300);
    expect(opened()).toEqual([]);
    // Nor for a finger, which has its tap for that.
    word("Product").dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }));
    $(".top").dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "touch" }));
    await rest(300);
    expect(opened()).toEqual([]);
  });

  it("stays when the mouse leaves after a click, also on a menu that was open already", async () => {
    await open(<HomePage />);
    await userEvent.hover(word("Install"));
    await expect.poll(opened).toEqual(["Install"]);
    await userEvent.click(word("Install"));
    await userEvent.hover($("#h-close"));
    await rest(400);
    expect(opened()).toEqual(["Install"]);
  });

  it("works with the keyboard: what is in it comes right after its word, and Escape goes back there", async () => {
    await open(<HomePage />);
    word("Product").focus();
    await userEvent.keyboard("{Enter}");
    expect(opened()).toEqual(["Product"]);

    for (const link of $$("#menu-Product a")) {
      await userEvent.tab();
      expect(document.activeElement).toBe(link);
    }

    await userEvent.keyboard("{Escape}");
    expect(opened()).toEqual([]);
    expect(document.activeElement).toBe(word("Product"));
    // It closes by itself when the focus goes on to the page.
    word("Install").focus();
    await userEvent.keyboard("{Enter}");

    for (let i = 0; i < 3; i++) {
      expect(opened()).toEqual(["Install"]);
      await userEvent.tab();
    }

    expect(document.activeElement?.closest(".top")).toBeNull();
    await expect.poll(opened).toEqual([]);
  });

  it("closes with a click on the page, on the empty part of the bar and on a link", async () => {
    await open(<HomePage />);
    const elsewhere = [() => userEvent.click($(".top"), { position: { x: 4, y: 4 } }), () => userEvent.click($(".lede"), { force: true })];

    for (const click of elsewhere) {
      await userEvent.click(word("Install"));
      expect(opened()).toEqual(["Install"]);
      await click();
      expect(opened()).toEqual([]);
    }

    await userEvent.click(word("Product"));
    await userEvent.click($("#menu-Product a:nth-child(2)"));
    expect(opened()).toEqual([]);
    await expect.poll(() => Math.round($("#agents").getBoundingClientRect().top), { timeout: 4000 }).toBe(112);
  });

  it("comes down once, and not again when the mouse goes on to the next word", async () => {
    await open(<HomePage />);
    const motion = (name: string) => $(`#menu-${name}`).getAnimations().length;

    await userEvent.click(word("Install"));
    expect(motion("Install")).toBe(1);
    await userEvent.click(word("Product"));
    expect(motion("Product")).toBe(0);
  });

  it("has pictures that don’t move, which are only there while it is open", async () => {
    await open(<HomePage />);
    const pictures = () => $$(".top .pic");

    expect(pictures()).toEqual([]);
    await userEvent.click(word("Product"));
    expect(pictures()).toHaveLength(3);

    for (const picture of pictures()) {
      expect(picture.checkVisibility()).toBe(true);
      expect(picture.getAnimations({ subtree: true }).filter((motion) => motion instanceof CSSAnimation)).toEqual([]);
      expect(getComputedStyle($(".g", picture)).color).toBe("rgb(47, 191, 125)");
    }

    await userEvent.click(word("Product"));
    expect(pictures()).toEqual([]);
  });
});

describe("the menu to install", () => {
  it.each([
    ["prompt", PROMPT],
    ["install", INSTALL],
  ])("copies the %s, which is what it shows", async (kind, copied) => {
    await open(<HomePage />);
    await userEvent.click(word("Install"));
    const button = $(`#menu-Install [data-copy=${kind}]`);

    await userEvent.click(button);
    await expect.poll(() => button.textContent).toBe("Copied");
    expect(await navigator.clipboard.readText()).toBe(copied);
    expect($("code", button.parentElement as HTMLElement).textContent).toBe(copied);
    expect(counted).toEqual([`/c/${kind}-header`]);
    // The text is right there, so there is no panel that says it again.
    expect($$(".said")).toEqual([]);
    expect(opened()).toEqual(["Install"]);
  });

  it("stays open where the clipboard is blocked, and selects the text when nothing works", async () => {
    await open(<BlogPage />);
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
    await userEvent.click(word("Install"));
    const button = $("#menu-Install [data-copy=install]");

    await userEvent.click(button);
    await expect.poll(() => button.textContent).toBe("Copied");
    expect(opened()).toEqual(["Install"]);
    expect(counted).toEqual(["/c/install-blog-header"]);
    vi.spyOn(document, "execCommand").mockReturnValue(false);
    await userEvent.click(button);
    await expect.poll(() => button.textContent).toBe("Copy failed");
    expect(String(getSelection())).toBe(INSTALL);
    expect(opened()).toEqual(["Install"]);
  });

  it("stays open when its text is selected and the mouse lets go in the bar", async () => {
    await open(<BlogPage />);
    await userEvent.click(word("Install"));
    await userEvent.dragAndDrop($("#menu-Install code"), $(".brand"));
    expect(opened()).toEqual(["Install"]);
  });
});

describe("the bar", () => {
  const hrefs = (name: string) => $$(`#menu-${name} a`).map((link) => link.getAttribute("href"));

  it("goes to parts of the homepage that exist, from every page", async () => {
    await open(<HomePage />);
    const parts = hrefs("Product");

    expect(parts).toHaveLength(3);

    for (const part of parts) {
      expect($(part as string).matches("section")).toBe(true);
    }

    await open(<BlogPage />);
    expect(hrefs("Product")).toEqual(parts.map((part) => `/${part}`));
    expect($(".brand").getAttribute("href")).toBe("/");
  });

  it("says which page this is", async () => {
    const here = () => $$(".top li > [aria-current]").map((link) => `${link.getAttribute("href")} ${link.getAttribute("aria-current")}`);

    await open(<HomePage />);
    expect(here()).toEqual([]);
    await open(<BlogPage />);
    expect(here()).toEqual(["/blog page"]);
    await open(<ArticlePage article={ARTICLES.worktrees} text={text} />);
    expect(here()).toEqual(["/blog true"]);
    await open(<DocsPage page={PAGES.start} text={start} />);
    expect(here()).toEqual(["/docs page"]);
    await open(<DocsPage page={PAGES.merge} text={merge} />);
    expect(here()).toEqual(["/docs true"]);
    // The page about Branchkit is not in the bar.
    await open(<AboutPage />);
    expect(here()).toEqual([]);
  });

  it("has a quiet button next to the large ones of the homepage, and shows where it ends after a scroll", async () => {
    await open(<HomePage />);

    const look = () => [
      getComputedStyle(word("Install")).backgroundColor !== "rgba(0, 0, 0, 0)",
      getComputedStyle($(".top"), "::before").opacity === "1",
    ];

    await expect.poll(look).toEqual([false, false]);
    scrollTo({ top: 40, behavior: "instant" });
    await expect.poll(look).toEqual([false, true]);
    scrollDown();
    await expect.poll(look).toEqual([true, true]);
    scrollTo({ top: 0, behavior: "instant" });
    await expect.poll(look).toEqual([false, false]);
    // On a low screen the large ones are further down.
    await page.viewport(1280, 300);
    await expect.poll(look).toEqual([true, false]);
    await page.viewport(1280, 800);
    await open(<BlogPage />);
    await expect.poll(look).toEqual([true, false]);
  });

  it.each([1920, 1280, 1000, 999, 761, 760, 430, 360, 345, 344, 320, 311, 310, 280])(
    "fits on a screen of %i px, with every menu open",
    async (width) => {
      await open(<BlogPage />, { width, height: 700 });

      const overlaps = (): number => {
        const parts = $$(".brand, .toggle, .top li > :is(a, button), .get > .btn")
          .filter((part) => part.checkVisibility({ visibilityProperty: true }))
          .map((part) => part.getBoundingClientRect());

        const [last] = parts.toSorted((a, b) => b.right - a.right);

        expect(last.right).toBeLessThanOrEqual(innerWidth);

        return parts.filter((a, i) =>
          parts.some((b, j) => j > i && a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1)
        ).length;
      };

      expect(overlaps()).toBe(0);

      if (width <= 760) {
        await userEvent.click(toggle());
      }

      for (const name of ["Product", ...(width > 760 ? ["Docs"] : []), "Install"]) {
        await (name === "Docs" ? userEvent.hover(word(name)) : userEvent.click(word(name)));
        await expect.poll(opened).toEqual([name]);
        expect(overlaps()).toBe(0);
        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);

        for (const part of $$(`#menu-${name} > div > *`)) {
          expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth + 1);
        }
      }
    }
  );

  it.each([
    [852, 340],
    [320, 454],
  ])("keeps a menu that is higher than a screen of %i by %i in reach", async (width, height) => {
    await open(<BlogPage />, { width, height });
    await userEvent.click(word("Install"));
    const menu = $("#menu-Install");

    expect(menu.getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight + 1);
    expect(menu.scrollHeight).toBeGreaterThan(menu.clientHeight);
  });
});

describe("on a phone", () => {
  const isOpen = (): boolean => {
    const shows = isSeen(".top nav");

    expect(toggle().getAttribute("aria-expanded")).toBe(String(shows));

    return shows;
  };

  it("has everything in one menu, which fills the screen and holds the page still", async () => {
    await open(<HomePage />, PHONE);
    scrollDown();
    const place = scrollY;

    expect(isOpen()).toBe(false);
    // Not with Playwright, which scrolls the page itself before it clicks.
    await act(() => toggle().click());
    expect(isOpen()).toBe(true);
    const { top, bottom, width } = $(".top nav").getBoundingClientRect();

    expect([top, bottom, width]).toEqual([64, innerHeight, innerWidth]);
    expect(getComputedStyle(document.documentElement).overflowY).toBe("hidden");
    expect(scrollY).toBe(place);

    expect(
      $$(".top li > *")
        .filter((part) => part.checkVisibility())
        .map(({ textContent }) => textContent)
    ).toEqual(["Product", "Docs", "Blog", "GitHub"]);

    await userEvent.click(toggle());
    expect(isOpen()).toBe(false);
    expect(getComputedStyle(document.documentElement).overflowY).not.toBe("hidden");
  });

  it("opens Product in there, without pictures", async () => {
    await open(<HomePage />, PHONE);
    await userEvent.click(toggle());
    await userEvent.click(word("Product"));
    expect(opened()).toEqual(["Product"]);
    expect($$(".top .pic").filter((picture) => picture.checkVisibility())).toEqual([]);
    await userEvent.click(word("Product"));
    expect(opened()).toEqual([]);
    // A mouse on a narrow window changes nothing by itself, and neither does the arrow down.
    await userEvent.hover(word("Docs"));
    await rest(300);
    word("Docs").focus();
    await userEvent.keyboard("{ArrowDown}");
    expect([opened(), isOpen()]).toEqual([[], true]);
    // The next time everything is closed again.
    await userEvent.click(word("Product"));
    await userEvent.click(toggle());
    await userEvent.click(toggle());
    expect(opened()).toEqual([]);
  });

  it("goes to the page of a word with one tap, and closes", async () => {
    await open(<HomePage />, PHONE);

    const went = await follow(() => {
      expect(isOpen()).toBe(false);

      return userEvent.click(toggle());
    });

    expect([went, isOpen()]).toEqual([LINKS, false]);
  });

  it("has one sign at the end of every line: a chevron for a menu or a page of this site, an arrow for GitHub", async () => {
    /** What is drawn at the end of the lines that are in sight. */
    const signs = (query: string) =>
      $$(query).map((line) => {
        const [sign, ...others] = $$("svg", line).filter((icon) => icon.checkVisibility());

        expect(others).toEqual([]);
        const { right, width } = sign.getBoundingClientRect();

        return { drawing: $("path", sign).getAttribute("d"), place: `${right} ${width}` };
      });

    await open(<HomePage />, PHONE);
    await userEvent.click(toggle());
    await userEvent.click(word("Product"));
    // The chevron of Product turns first.
    await expect.poll(() => $("svg", word("Product")).getAnimations()).toEqual([]);
    const [product, docs, blog, github] = signs(".top li > :is(a, button)");
    const parts = signs("#menu-Product a");

    expect(docs.drawing).toBe(blog.drawing);
    expect(new Set(parts.map(({ drawing }) => drawing))).toEqual(new Set([blog.drawing]));
    expect(new Set([product, blog, github].map(({ drawing }) => drawing)).size).toBe(3);
    expect(new Set([product, blog, docs, github, ...parts].map(({ place }) => place))).toEqual(new Set([`${PHONE.width - 16} 26`]));
    // On a large screen Docs has the chevron of a menu, when something can hover, and a mouse shows what is a link.
    await userEvent.click(toggle());
    await page.viewport(1280, 800);
    expect($$(".top .sign").filter((sign) => sign.checkVisibility())).toEqual([]);
    const large = $$(".top li > :is(a, button):has(svg)").filter((line) => line !== links()[1]);

    expect(
      large.map((line) => $$("svg", line).filter((icon) => icon.checkVisibility())).map(([icon]) => $("path", icon).getAttribute("d"))
    ).toEqual([product.drawing, product.drawing, github.drawing]);
  });

  it("leaves no dark layer over the page when the phone is turned", async () => {
    await open(<HomePage />, PHONE);
    await userEvent.click(toggle());
    await page.viewport(PHONE.height, PHONE.width);
    expect([opened(), layer()]).toEqual([[], false]);
    await userEvent.click(word("Product"));
    expect(opened()).toEqual(["Product"]);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(word("Product"));
    expect([opened(), layer()]).toEqual([["Product"], true]);
    await page.viewport(PHONE.width, PHONE.height);
    expect(layer()).toBe(false);
  });

  it("closes with Escape and with a link", async () => {
    await open(<HomePage />, PHONE);
    await userEvent.click(toggle());
    await userEvent.click(word("Product"));
    await userEvent.keyboard("{Escape}");
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(toggle());
    await userEvent.click(toggle());
    await userEvent.click(word("Product"));
    await userEvent.click($("#menu-Product a:nth-child(3)"));
    expect(isOpen()).toBe(false);
    await expect.poll(() => Math.round($("#keep").getBoundingClientRect().top), { timeout: 4000 }).toBe(112);
  });

  it("has the same button to install in the bar, and goes from its menu to the other one and back", async () => {
    await open(<HomePage />, PHONE);
    await userEvent.click(word("Install"));
    expect([opened(), isOpen(), layer()]).toEqual([["Install"], false, true]);
    const button = $("#menu-Install [data-copy=install]");

    await userEvent.click(button);
    await expect.poll(() => button.textContent).toBe("Copied");
    expect(await navigator.clipboard.readText()).toBe(INSTALL);
    expect(counted).toEqual(["/c/install-header"]);
    expect([opened(), $$(".said")]).toEqual([["Install"], []]);
    await userEvent.click(toggle());
    expect([opened(), isOpen(), layer()]).toEqual([[], true, false]);
    await userEvent.click(word("Install"));
    expect([opened(), isOpen()]).toEqual([["Install"], false]);
    await userEvent.keyboard("{Escape}");
    expect(opened()).toEqual([]);
    expect(document.activeElement).toBe(word("Install"));
  });

  it("stays open until the click of a tap on the dark layer, so that isn’t also one on what is under it", async () => {
    await open(<BlogPage />, PHONE);
    await userEvent.click(word("Install"));
    $(".shade").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    await rest(50);
    expect(opened()).toEqual(["Install"]);
    await act(() => $(".shade").click());
    expect(opened()).toEqual([]);
  });

  it.each([
    [390, 800],
    [320, 454],
    [852, 340],
  ])("has nothing in the bar that reaches the bottom of a screen of %i by %i, where Safari has its own bar", async (width, height) => {
    await open(<BlogPage />, { width, height });
    await userEvent.click(word("Install"));
    const { top, bottom, width: wide } = $(".shade").getBoundingClientRect();

    // The layer goes on below the screen with the page.
    expect([top, wide]).toEqual([0, innerWidth]);
    expect(bottom).toBeGreaterThan(innerHeight);
    expect($(".shade").closest(".top")).toBeNull();
    expect($("#menu-Install").getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight - 12);
  });

  it("moves nothing for who asked for less motion", async () => {
    await cdp().send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await open(<HomePage />, PHONE);
    await userEvent.click(toggle());
    await userEvent.click(word("Product"));
    expect($(".top").getAnimations({ subtree: true })).toEqual([]);
    await cdp().send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  });
});
