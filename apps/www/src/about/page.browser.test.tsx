/** The page about Branchkit in a real Chrome, used as a visitor does. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

// Before ./page, which brings its own styles: on the website those come last too.
import "../styles/app.css";
import "../home/home.css";

import { INSTALL, PROMPT } from "../home/commands";
import { $, $$ } from "../home/stage";
import { AboutPage } from "./page";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;
/** The addresses that were asked for to count a click. */
let counted: string[];

const GREEN = "rgb(47, 191, 125)";

const motion = (value: "reduce" | "no-preference") =>
  cdp().send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });

async function open(width = 1280, height = 800): Promise<void> {
  await page.viewport(width, height);
  await act(() => root.render(<AboutPage />));
  await document.fonts.ready;
}

/** The drawing for this screen. There is always one. */
function drawing(): HTMLElement {
  const [seen, ...others] = $$(".floor .pic").filter((picture) => picture.checkVisibility());

  expect(others).toEqual([]);

  return seen;
}

const colorsOf = (query: string): string[] => [...new Set($$(query, drawing()).map((part) => getComputedStyle(part).color))];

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
  await act(() => root.unmount());
  document.body.replaceChildren();
  document.documentElement.classList.remove("plays");
  await motion("no-preference");
  await page.viewport(1280, 800);
});

describe("the drawing", () => {
  it("waits in gray, and gets its colors from your dev database outwards once it is in view", async () => {
    await open();
    const picture = drawing();

    expect(picture.classList).toContain("waits");
    const copies = () => $$("g.lit", picture).map((copy) => [$("text", copy).textContent, getComputedStyle(copy).color]);
    const gray = getComputedStyle($("g.w", picture)).color;

    expect(gray).not.toBe(getComputedStyle($("h1")).color);
    expect(colorsOf(".square, g.lit")).toEqual([gray]);
    picture.scrollIntoView({ block: "center", behavior: "instant" });
    await expect.poll(() => picture.classList.contains("waits")).toBe(false);
    const moving = picture.getAnimations({ subtree: true });

    const stopAt = (time: number) => {
      for (const animation of moving) {
        animation.pause();
        animation.currentTime = time;
      }
    };

    // Here the color has reached the closest two, and not yet the two at the back.
    stopAt(1000);
    const [back, alsoBack, front, alsoFront] = copies();

    expect([back, alsoBack]).toEqual([
      ["new-cart", gray],
      ["add-login", gray],
    ]);

    expect([front[0], alsoFront[0]]).toEqual(["add-sale", "fix-tax"]);
    expect([front[1], alsoFront[1]]).not.toContain(gray);
    expect(colorsOf(".square")).toContain(gray);
    stopAt(3000);
    expect(copies().map(([, color]) => color)).toEqual([GREEN, GREEN, GREEN, GREEN]);
    expect(colorsOf(".square")).not.toContain(gray);
    expect(colorsOf("text")).toEqual([getComputedStyle($("h1")).color]);
  });

  it("plays again after a tap", async () => {
    await open();
    const picture = drawing();

    picture.scrollIntoView({ block: "center", behavior: "instant" });
    await expect.poll(() => picture.classList.contains("waits")).toBe(false);
    await userEvent.click(picture);
    await expect.poll(() => picture.classList.contains("in")).toBe(false);
    await expect.poll(() => picture.classList.contains("in")).toBe(true);
    await expect.poll(() => colorsOf("g.lit"), { timeout: 4000 }).toEqual([GREEN]);
  });

  it("is finished right away for who asked for less motion", async () => {
    await motion("reduce");
    await open();
    expect(drawing().getAnimations({ subtree: true })).toEqual([]);
    expect(colorsOf("g.lit")).toEqual([GREEN]);
    expect(colorsOf(".square")).toHaveLength(5);
  });

  it.each([
    [390, "narrow", ["fix-tax", "new-cart", "add-sale", "main"]],
    [760, "narrow", ["fix-tax", "new-cart", "add-sale", "main"]],
    [761, "wide", ["new-cart", "add-login", "add-sale", "fix-tax", "main"]],
  ])("has names you can read on a screen of %i px", async (width, size, names) => {
    await motion("reduce");
    await open(width);
    const picture = drawing();

    expect(picture.classList).toContain(size);
    const texts = $$("text", picture);

    expect(texts.map(({ textContent }) => textContent)).toEqual(names);
    const edge = picture.getBoundingClientRect();
    const boxes = texts.map((text) => text.getBoundingClientRect());

    for (const box of boxes) {
      expect(box.height).toBeGreaterThan(13);
      expect(box.left).toBeGreaterThan(edge.left);
      expect(box.right).toBeLessThan(edge.right);
      expect(box.top).toBeGreaterThan(edge.top);
      expect(box.bottom).toBeLessThan(edge.bottom);

      const over = boxes.filter(
        (other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top
      );

      expect(over).toEqual([box]);
    }
  });
});

it.each([1920, 1280, 1100, 1099, 961, 960, 761, 760, 641, 640, 480, 390, 320, 280])(
  "fits on a screen of %i px, with everything on the same line",
  async (width) => {
    await motion("reduce");
    await open(width);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
    const leftOf = (query: string) => $(query).getBoundingClientRect().left;
    const left = leftOf("h1");

    for (const query of [".sub", ".maker", ".facts dt", ".story > p", ".rest"]) {
      expect(Math.abs(leftOf(query) - left)).toBeLessThanOrEqual(1);
    }

    for (const part of $$(".a-head > *, .maker > *, .facts .cell > *, .story > p, .rest > p")) {
      expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth + 1);
    }
  }
);

it("copies the install command and the prompt, and counts where", async () => {
  await open();
  await userEvent.click($("#install [data-copy=install]"));
  await expect.poll(() => $("#live").textContent).toBe("Command copied, ready to run in your terminal.");
  expect(await navigator.clipboard.readText()).toBe(INSTALL);
  expect(counted).toEqual(["/c/install-about"]);
  await page.viewport(390, 800);
  await userEvent.click($(".top [aria-controls=menu-Install]"));
  await userEvent.click($("#menu-Install [data-copy=prompt]"));
  await expect.poll(() => counted).toEqual(["/c/install-about", "/c/prompt-about-header"]);
  expect(await navigator.clipboard.readText()).toBe(PROMPT);
});

it("has one title, and a heading for the story that only screen readers have", async () => {
  await open();

  expect($$("h1, h2").map(({ tagName, textContent }) => [tagName, textContent])).toEqual([
    ["H1", "One dev database wasn’t enough."],
    ["H2", "Why I built Branchkit"],
    ["H2", "Try it on your next branch."],
  ]);

  expect($(".story h2").getBoundingClientRect().width).toBeLessThanOrEqual(1);
});
