/** The bar on top of every page in a real Chrome, used as a visitor does. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

// Before the pages, one of which brings blog.css: on the website that comes last too.
import "../styles/app.css";
import "./home.css";

import { ALL, ARTICLES, articlePath } from "../blog/articles";
import { ArticlePage, BlogPage } from "../blog/page";
import * as text from "../blog/postgres-database-per-git-worktree.mdx";
import { INSTALL, PROMPT } from "./commands";
import { HomePage } from "./page";
import { DOCS } from "./parts";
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
/** Opens the menu of any word. Docs and Blog are links, which open theirs for a mouse that hovers and with the arrow down. */
async function openMenu(name: string): Promise<void> {
  if (word(name).matches("a")) {
    word(name).focus();
    await userEvent.keyboard("{ArrowDown}");
  } else {
    await userEvent.click(word(name));
  }
}
/** Where the links go, without going there. */
function watchLinks(): string[] {
  const went: string[] = [];
  for (const link of $$(".top a") as HTMLAnchorElement[]) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      went.push(`${link.getAttribute("href")} ${link.target}`.trim());
    });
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
    for (const name of ["Product", "Docs", "Blog", "Install"]) {
      await openMenu(name);
      expect(opened()).toEqual([name]);
    }
    await userEvent.click(word("Install"));
    expect(opened()).toEqual([]);
  });

  it.each([
    ["Docs", `${DOCS} _blank`],
    ["Blog", "/blog"],
  ])("is not what a click on %s opens: that goes to its page, also when the menu is there already", async (name, address) => {
    await open(<HomePage />);
    const went = watchLinks();
    await userEvent.click(word(name));
    // The mouse still rests on it, and that doesn't open the menu over the page that is loading.
    await rest(300);
    expect([went, opened()]).toEqual([[address], []]);
    await userEvent.hover($(".lede"));
    await userEvent.hover(word(name));
    await expect.poll(opened).toEqual([name]);
    await userEvent.click(word(name));
    expect([went, opened()]).toEqual([[address, address], []]);
    // A finger doesn't hover, so it only has the link.
    word(name).dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }));
    await rest(300);
    expect(opened()).toEqual([]);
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
    word("Docs").dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    word("Docs").dispatchEvent(
      new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: $(".top li:last-child a") })
    );
    await rest(300);
    expect(opened()).toEqual([]);
    // Nor for a finger, which has its tap for that.
    word("Docs").dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }));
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
    word("Docs").focus();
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
    expect(document.activeElement).toBe(word("Docs"));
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
      await userEvent.click(word("Product"));
      expect(opened()).toEqual(["Product"]);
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
    await openMenu("Docs");
    expect(motion("Docs")).toBe(1);
    await openMenu("Blog");
    expect(motion("Blog")).toBe(0);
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
    const here = () => $$(".top [aria-current]").map((link) => `${link.getAttribute("href")} ${link.getAttribute("aria-current")}`);
    await open(<HomePage />);
    expect(here()).toEqual([]);
    await open(<BlogPage />);
    expect(here()).toEqual(["/blog page", "/blog page"]);
    await open(<ArticlePage article={ARTICLES.worktrees} text={text} />);
    expect(here()).toEqual(["/blog true", `${articlePath(ARTICLES.worktrees.slug)} page`]);
  });

  it("has the two newest articles, with a date only while the menu is open", async () => {
    await open(<BlogPage articles={[]} />);
    expect(hrefs("Blog")).toEqual([...ALL.slice(0, 2).map(({ slug }) => articlePath(slug)), "/blog"]);
    expect($$("time")).toEqual([]);
    await openMenu("Blog");
    expect($$("#menu-Blog time").map(({ textContent }) => textContent)).toEqual(["27 Dec 2026", "26 Dec 2026"]);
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
      for (const name of ["Product", ...(width > 760 ? ["Docs", "Blog"] : []), "Install"]) {
        await openMenu(name);
        expect(opened()).toEqual([name]);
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
    await userEvent.hover(word("Blog"));
    await rest(300);
    await openMenu("Blog");
    expect([opened(), isOpen()]).toEqual([[], true]);
    // The next time everything is closed again.
    await userEvent.click(word("Product"));
    await userEvent.click(toggle());
    await userEvent.click(toggle());
    expect(opened()).toEqual([]);
  });

  it.each([
    ["Docs", `${DOCS} _blank`],
    ["Blog", "/blog"],
  ])("goes to the page of %s with one tap, and closes", async (name, address) => {
    await open(<HomePage />, PHONE);
    const went = watchLinks();
    await userEvent.click(toggle());
    await userEvent.click(word(name));
    expect([went, isOpen(), opened()]).toEqual([[address], false, []]);
  });

  it("has one sign at the end of every line: a chevron for a menu or a page of this site, an arrow for another one", async () => {
    /** What is drawn at the end of the lines that are in sight. */
    const signs = (query: string) =>
      $$(query).map((line) => {
        const [sign, ...others] = $$("svg", line).filter((icon) => icon.checkVisibility());
        expect(others).toEqual([]);
        return {
          drawing: $("path", sign).getAttribute("d"),
          right: sign.getBoundingClientRect().right,
          width: sign.getBoundingClientRect().width,
        };
      });
    await open(<HomePage />, PHONE);
    await userEvent.click(toggle());
    await userEvent.click(word("Product"));
    const [product, docs, blog, github] = signs(".top li > :is(a, button)");
    const parts = signs("#menu-Product a");
    expect(docs.drawing).toBe(github.drawing);
    expect(new Set(parts.map(({ drawing }) => drawing))).toEqual(new Set([blog.drawing]));
    expect(new Set([product, docs, blog].map(({ drawing }) => drawing)).size).toBe(3);
    expect(new Set([product, docs, blog, github, ...parts].map(({ right, width }) => `${right} ${width}`))).toEqual(
      new Set([`${PHONE.width - 16} 26`])
    );
    // On a large screen the ones with a menu have the same chevron, when something can hover.
    await userEvent.click(toggle());
    await page.viewport(1280, 800);
    const large = signs(".top li > :is(a, button)").map(({ drawing }) => drawing);
    expect(large).toEqual([product.drawing, product.drawing, product.drawing, github.drawing]);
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
