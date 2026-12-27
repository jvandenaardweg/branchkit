/** The homepage in a real Chrome, used as a visitor does. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

import { ARTICLES } from "../blog/articles";
import { INSTALL, PROMPT } from "./commands";
import { FromBlog } from "./from-blog";
import { HomePage } from "./page";
import { $, $$ } from "./stage";

import "../styles/app.css";
import "./home.css";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;
/** The addresses that were asked for to count a click. */
let counted: string[];

async function open({ reduced = false } = {}): Promise<void> {
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }],
  });
  const place = document.createElement("div");
  document.body.append(place);
  root = createRoot(place);
  await act(() => root.render(<HomePage />));
}

const button = (place: string): HTMLElement => $(`[data-place=${place}]`);
const panel = (): HTMLElement | null => document.querySelector(".said:not(.leaving)");
const scrollTo = (query: string): void => $(query).scrollIntoView({ behavior: "instant", block: "center" });

/** Copies with the button in `place`, and gives the panel that shows what was copied. */
async function copy(place = "hero"): Promise<HTMLElement> {
  await userEvent.click(button(place));
  await expect.poll(panel).not.toBeNull();
  return $(".said:not(.leaving)");
}

/** A press of the mouse at one place of the page, and letting go at another. */
async function drag(from: { x: number; y: number }, to = from): Promise<void> {
  const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
  for (const [type, { x, y }] of [
    ["mousePressed", from],
    ["mouseReleased", to],
  ] as const) {
    await cdp().send("Input.dispatchMouseEvent", { button: "left", clickCount: 1, type, x: x + frame.left, y: y + frame.top });
  }
}

beforeEach(() => {
  counted = [];
  const real = window.fetch.bind(window);
  vi.spyOn(window, "fetch").mockImplementation((address, options) => {
    if (!String(address).startsWith("/c/")) {
      return real(address, options);
    }
    counted.push(`${address} ${options?.cache}`);
    return Promise.reject(new TypeError("Failed to fetch"));
  });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await act(() => root.unmount());
  document.body.replaceChildren();
  document.documentElement.classList.remove("plays");
});

describe("the copy buttons", () => {
  it.each([
    ["header", PROMPT, "Prompt copied, ready to paste into your coding agent."],
    ["hero", PROMPT, "Prompt copied, ready to paste into your coding agent."],
    ["skill", PROMPT, "Prompt copied, ready to paste into your coding agent."],
    ["end", INSTALL, "Command copied, ready to run in your terminal."],
  ])("copies the text of the one in the %s, shows it, and says so", async (place, text, said) => {
    await open();
    if (place === "header") {
      scrollTo("#cli");
    }
    await userEvent.click(button(place));
    await expect.poll(panel).not.toBeNull();
    expect(await navigator.clipboard.readText()).toBe(text);
    // What it shows is what was copied, whatever is in between to break the lines.
    expect($(".said-text").textContent).toBe(text);
    expect(button(place).textContent).toBe("Copied");
    await expect.poll(() => $("#live").textContent).toBe(said);
    expect(counted).toEqual([`/c/${place === "end" ? "install" : "prompt"}-${place} no-store`]);
  });

  it("has a place on the page for the panel of every button", async () => {
    await open({ reduced: true });
    expect($$("[data-copy]")).toHaveLength(5);
    for (const one of $$("[data-copy]")) {
      one.click();
      await expect.poll(() => panel()?.parentElement?.contains(one)).toBe(true);
    }
    expect(counted).toHaveLength(5);
    expect($$(".said")).toHaveLength(1);
  });

  it("gets its own text back after two seconds, also when it was used twice", async () => {
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const width = button("hero").offsetWidth;
    await copy();
    vi.advanceTimersByTime(1500);
    button("hero").click();
    await vi.waitFor(() => expect(counted).toHaveLength(2));
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await navigator.clipboard.readText();
    vi.advanceTimersByTime(1500);
    // Its place keeps its size, so nothing next to it moves.
    expect([button("hero").textContent, button("hero").offsetWidth]).toEqual(["Copied", width]);
    vi.advanceTimersByTime(500);
    expect([button("hero").textContent, button("hero").style.minWidth]).toEqual(["Copy install prompt", ""]);
  });

  it("copies the old way where the clipboard is blocked, as in a frame", async () => {
    await open();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": "of before" })]);
    await copy();
    expect(await navigator.clipboard.readText()).toBe(PROMPT);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it.each([
    ["does nothing", () => false],
    [
      "fails",
      () => {
        throw new Error("not supported");
      },
    ],
  ])("selects the text to copy by hand when that %s", async (_, way) => {
    await open();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
    vi.spyOn(document, "execCommand").mockImplementation(way);
    const said = await copy();
    expect(said.classList).toContain("failed");
    expect(button("hero").textContent).toBe("Copy failed");
    expect(getSelection()?.toString()).toBe(PROMPT);
    await expect.poll(() => $("#live").textContent).toBe("Copying failed, so copy this text yourself.");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it.each(["hero", "header", "skill", "end"])("draws the outline from the button in the %s, and leaves only the panel", async (place) => {
    await open();
    if (place === "header") {
      scrollTo("#cli");
    }
    const said = await copy(place);
    const [stub, ...sides] = said.querySelectorAll<SVGPathElement>(".trace path");
    const { x } = stub.getPointAtLength(0);
    const { left, width, height } = said.getBoundingClientRect();
    const from = button(place).getBoundingClientRect();
    expect(left + x).toBeCloseTo(from.left + from.width / 2, 0);
    // Both sides start there, and meet again at the bottom.
    expect(sides).toHaveLength(2);
    for (const side of sides) {
      const [start, end] = [side.getPointAtLength(0), side.getPointAtLength(side.getTotalLength())];
      expect([start.x, start.y, end.x, end.y].map(Math.round)).toEqual([x, 0.5, x, height - 0.5].map(Math.round));
      expect(side.getBBox().width).toBeLessThan(width);
    }
    await expect.poll(() => said.querySelector(".trace"), { timeout: 4000 }).toBeNull();
    expect(getComputedStyle(said).borderColor).toBe("rgb(58, 58, 55)");
  });

  it("shows the panel at once to who asked for less motion", async () => {
    await open({ reduced: true });
    const said = await copy();
    expect(said.querySelector(".trace")).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => said.isConnected).toBe(false);
  });

  it("forgets what it was doing when the page goes away", async () => {
    await open();
    let write = (): void => undefined;
    vi.spyOn(navigator.clipboard, "writeText").mockReturnValue(
      new Promise((done) => {
        write = done;
      })
    );
    const one = button("hero");
    await userEvent.click(one);
    await act(() => root.unmount());
    write();
    await Promise.resolve();
    expect([panel(), one.textContent]).toEqual([null, "Copy install prompt"]);
    // And takes an open panel along.
    await open();
    vi.restoreAllMocks();
    const said = await copy();
    await act(() => root.unmount());
    expect(said.isConnected).toBe(false);
  });
});

describe("the panel with what was copied", () => {
  it.each([280, 320, 360, 375, 390, 430, 768, 1280])("has its sentence on one line on a screen of %i px", async (width) => {
    await page.viewport(width, 800);
    await open({ reduced: true });
    for (const one of $$("[data-copy]")) {
      $("#live").textContent = "";
      one.click();
      // Whatever is left out there, screen readers get the whole sentence.
      await expect.poll(() => $("#live").textContent).toMatch(/^(Prompt|Command) copied, ready to .* your .*\.$/);
      const sentence = $(".said-head b");
      expect(sentence.offsetHeight).toBeLessThan(30);
      expect(sentence.getBoundingClientRect().right).toBeLessThan($(".said-x svg").getBoundingClientRect().left);
    }
    await page.viewport(1280, 800);
  });

  it("closes with escape, and gives the focus back to its button when that was in it", async () => {
    await open();
    const said = await copy();
    // Past the other button of the pair.
    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement).toBe($(".said-x", said));
    await userEvent.keyboard("{Escape}");
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button("hero"));
    await expect.poll(() => said.isConnected).toBe(false);
    // Nothing is open now.
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("x");
  });

  it("closes with its own button", async () => {
    await open();
    const said = await copy();
    await userEvent.click($(".said-x", said));
    await expect.poll(panel).toBeNull();
    expect(document.activeElement).toBe(button("hero"));
  });

  it("closes with a click next to it, not with one in it or with text that is selected across its edge", async () => {
    await open();
    const said = await copy();
    const { left, top } = said.getBoundingClientRect();
    const [inside, outside] = [
      { x: left + 60, y: top + 80 },
      { x: left - 60, y: top + 80 },
    ];
    await drag(inside);
    await drag(inside, outside);
    await drag(outside, inside);
    expect(panel()).toBe(said);
    await drag(outside);
    await expect.poll(panel).toBeNull();
    // Without a panel a click does nothing.
    await drag(outside);
  });

  it("closes when the mouse is let go outside of the window", async () => {
    await open();
    await copy();
    const at = { bubbles: true, clientX: 5, clientY: 5 };
    $(".hero").dispatchEvent(new PointerEvent("pointerdown", at));
    document.dispatchEvent(new PointerEvent("pointerup", at));
    expect(panel()).toBeNull();
  });

  it("makes place for the one of another button", async () => {
    await open();
    const said = await copy();
    await userEvent.click($("[data-place=hero][data-copy=install]"));
    await expect.poll(() => $(".said-text").textContent).toBe(INSTALL);
    expect(said.isConnected).toBe(false);
    expect($$(".said")).toHaveLength(1);
  });

  it("goes away after twelve seconds, but not while somebody is reading", async () => {
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const last = await copy();

    await userEvent.hover($(".said-text", last));
    vi.advanceTimersByTime(12_000);
    expect(panel()).toBe(last);

    await userEvent.unhover($(".said-text", last));
    $(".said-x", last).focus();
    vi.advanceTimersByTime(12_000);
    expect(panel()).toBe(last);

    button("hero").focus();
    getSelection()?.selectAllChildren($(".said-text", last));
    vi.advanceTimersByTime(12_000);
    expect(panel()).toBe(last);

    getSelection()?.selectAllChildren($("h1"));
    vi.advanceTimersByTime(11_000);
    expect(panel()).toBe(last);
    vi.advanceTimersByTime(1000);
    expect(panel()).toBeNull();
  });
});

describe("the top bar", () => {
  it("offers the prompt once the buttons under the title are gone", async () => {
    await open();
    const isVisible = (): boolean => getComputedStyle(button("header")).visibility === "visible";
    await expect.poll(() => $(".top").classList.contains("ready")).toBe(true);
    expect(isVisible()).toBe(false);
    scrollTo("#cli");
    await expect.poll(isVisible).toBe(true);
    scrollTo("h1");
    await expect.poll(isVisible).toBe(false);
  });

  it("has a link to the blog at every width, next to the button too", async () => {
    await open();
    const blog = $('.top [href="/blog"]');
    for (const width of [1280, 600, 375, 320]) {
      await page.viewport(width, 700);
      for (const place of ["h1", "#cli"]) {
        scrollTo(place);
        await expect.poll(() => $(".top").classList.contains("at-top")).toBe(place === "h1");
        const { left, right } = blog.getBoundingClientRect();
        expect(blog.checkVisibility({ visibilityProperty: true })).toBe(true);
        expect([left >= $(".brand").getBoundingClientRect().right, right <= innerWidth]).toEqual([true, true]);
        if (place === "#cli" && width > 350) {
          await expect.poll(() => blog.getBoundingClientRect().right <= button("header").getBoundingClientRect().left).toBe(true);
        }
      }
    }
    await page.viewport(1280, 800);
  });

  it("keeps the place of its button free, whatever its size", async () => {
    await open();
    const away = (): string => $(".top").style.getPropertyValue("--away");
    expect(away()).toBe(`${button("header").offsetWidth + 8}px`);
    // The narrowest screens have no button there.
    await page.viewport(320, 700);
    await expect.poll(away).toBe("0px");
    await page.viewport(1280, 800);
    await expect.poll(away).toBe(`${button("header").offsetWidth + 8}px`);
  });
});

describe("the pictures", () => {
  const playing = (): number => $$(".pic.in, .term.in").length;

  it("end a line at the edge of a database, not in it", async () => {
    await open();
    const [, shared, own] = $$("#problem .pic");
    for (const picture of [shared, own]) {
      const paths = [...picture.querySelectorAll<SVGPathElement>("path")];
      const databases = paths.filter((path) => path.getAttribute("d")?.includes("A21 "));
      const lines = paths.filter((path) => path.matches(".d"));
      expect(databases.length).toBeGreaterThan(0);
      expect(lines.length).toBeGreaterThan(2);
      for (const line of lines) {
        const ends = [line.getPointAtLength(0), line.getPointAtLength(line.getTotalLength())];
        const { x, y } = ends[0].y > ends[1].y ? ends[0] : ends[1];
        expect(databases.some((database) => database.isPointInFill(new DOMPoint(x, y - 0.5)))).toBe(false);
        expect(databases.some((database) => database.isPointInFill(new DOMPoint(x, y + 0.5)))).toBe(true);
      }
    }
  });

  it("take the dashed lines to the edges of the panel, on every screen", async () => {
    await open();
    for (const width of [320, 390, 600, 734, 760, 761, 1280, 1920]) {
      await page.viewport(width, 800);
      const picture = $$(".panel .pic").find((one) => one.getClientRects().length > 0) as HTMLElement;
      const edge = $(".panel").getBoundingClientRect();
      const [seen, lines] = [picture, $(":scope > .dash", picture)].map((one) => one.getBoundingClientRect());
      // The panel has a border of one pixel. What is outside of the picture doesn't show.
      expect(Math.max(seen.left, lines.left) - edge.left).toBeLessThan(2);
      expect(edge.right - Math.min(seen.right, lines.right)).toBeLessThan(2);
      expect(Math.max(seen.top, lines.top) - edge.top).toBeLessThan(2);
    }
    await page.viewport(1280, 800);
  });

  it("play once each, when they come into view", async () => {
    await open();
    expect(document.documentElement.classList).toContain("plays");
    const picture = $("#problem .pic");
    expect(picture.classList).not.toContain("in");
    scrollTo("#problem .pic");
    await expect.poll(() => picture.classList.contains("in")).toBe(true);
    expect($("#skill .pic").classList).not.toContain("in");
    scrollTo("h1");
    await new Promise((done) => setTimeout(done, 100));
    expect(picture.classList).toContain("in");
  });

  it("play again for another answer to the question of the agent", async () => {
    await open();
    scrollTo("#agents .pic");
    await expect.poll(() => $$("#agents .pic.in").length).toBe(3);
    const others = playing() - 3;
    await userEvent.click($("#agents [value=shared]"));
    expect($("#agents").classList).toContain("answered");
    await expect.poll(() => $$("#agents .pic.in").length).toBe(3);
    expect(playing() - 3).toBe(others);
    const shown = (query: string): string[] => $$(query).map((el) => getComputedStyle(el).visibility);
    expect(new Set(shown("#agents .either .if-shared"))).toEqual(new Set(["visible"]));
    expect(new Set(shown("#agents .either .if-own"))).toEqual(new Set(["hidden"]));
  });

  it("keep an answer from before the script started", async () => {
    await open();
    // Without an event, like a browser that brings back the answer after a reload.
    ($("#agents [value=shared]") as HTMLInputElement).checked = true;
    scrollTo("#agents .pic");
    await expect.poll(() => $$("#agents .pic.in").length).toBe(3);
    expect(
      $(".pick")
        .getAnimations()
        .filter((animation) => animation instanceof CSSAnimation)
    ).toEqual([]);
    await expect.poll(() => getComputedStyle($(".pick span")).color).toBe(getComputedStyle($("#h-agents")).color);
  });

  it("play again for the same answer, and for a tap on the question", async () => {
    await open();
    scrollTo("#agents .pic");
    const played = (): number => $$("#agents .pic.in").length;
    await expect.poll(played).toBe(3);
    for (const part of ["[value=own]", "legend"]) {
      $(`#agents ${part}`).click();
      expect(played()).toBe(0);
      // The question stays as it is, with its answer.
      expect($("#agents").classList).toContain("answered");
      expect($("#agents :checked").getAttribute("value")).toBe("own");
      await expect.poll(played).toBe(3);
    }
  });

  it("play again after a tap, a whole row at once when they are next to each other", async () => {
    await open();
    const row = $$("#keep .pic");
    const isIn = (): boolean[] => row.map((picture) => picture.classList.contains("in"));
    const finish = (): void => {
      for (const motion of $("#keep").getAnimations({ subtree: true })) {
        motion.finish();
      }
    };
    scrollTo("#keep .pic");
    await expect.poll(isIn).toEqual([true, true, true]);
    const others = playing() - 3;
    finish();
    const line = $("#keep .pic .g");
    const { color } = getComputedStyle(line);
    row[1].dispatchEvent(new MouseEvent("click"));
    expect(isIn()).toEqual([false, false, false]);
    // It fades from the color it had.
    expect(getComputedStyle(line).color).toBe(color);
    // On its way to gray, a second tap changes nothing.
    row[1].dispatchEvent(new MouseEvent("click"));
    finish();
    expect(getComputedStyle(line).color).not.toBe(color);
    await expect.poll(isIn).toEqual([true, true, true]);
    expect(playing() - 3).toBe(others);
    expect(row[2].getAnimations({ subtree: true }).some(({ playState }) => playState === "running")).toBe(true);
  });

  it("darken the inside of a database square when it lights up, and lighten it again before a replay", async () => {
    await open();
    const picture = $("#start .card:nth-child(2) .pic");
    const square = $(".deep", picture);
    const inside = (): string => getComputedStyle(square).fill;
    const finish = (): void => {
      for (const motion of picture.getAnimations({ subtree: true })) {
        motion.finish();
      }
    };
    const light = getComputedStyle($(".dot", picture)).fill;
    expect(inside()).toBe(light);
    scrollTo("#start .pic");
    await expect.poll(() => picture.classList.contains("in")).toBe(true);
    finish();
    const dark = inside();
    expect(dark).not.toBe(light);
    picture.dispatchEvent(new MouseEvent("click"));
    // It fades from the color it had.
    expect(inside()).toBe(dark);
    finish();
    expect(inside()).toBe(light);
    // The database that stays gray doesn't get it.
    expect($$(".deep.q")).toHaveLength(0);
  });

  it("play again one by one when they are below each other", async () => {
    await page.viewport(390, 800);
    await open();
    const [first, second] = $$("#keep .pic");
    for (const picture of [first, second]) {
      picture.scrollIntoView({ behavior: "instant", block: "center" });
      await expect.poll(() => picture.classList.contains("in")).toBe(true);
    }
    second.dispatchEvent(new MouseEvent("click"));
    expect([first, second].map((picture) => picture.classList.contains("in"))).toEqual([true, false]);
    await expect.poll(() => second.classList.contains("in")).toBe(true);
    await page.viewport(1280, 800);
  });

  it("don't play again for somebody who selects text", async () => {
    await open();
    scrollTo(".term");
    const term = $(".term");
    await expect.poll(() => term.classList.contains("in")).toBe(true);
    getSelection()?.selectAllChildren($("p", term));
    term.dispatchEvent(new MouseEvent("click"));
    expect(term.classList).toContain("in");
    getSelection()?.removeAllRanges();
    term.dispatchEvent(new MouseEvent("click"));
    expect(term.classList).not.toContain("in");
  });

  it("are finished at once for who asked for less motion", async () => {
    await open({ reduced: true });
    const before = playing();
    scrollTo("#agents .pic");
    await new Promise((done) => setTimeout(done, 100));
    expect(playing()).toBe(before);
    expect(document.documentElement.classList).not.toContain("plays");
    expect($("#agents .pic").getAnimations({ subtree: true })).toEqual([]);
  });

  it("take nothing else down with them when one fails", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    const Real = window.IntersectionObserver;
    let made = 0;
    vi.spyOn(window, "IntersectionObserver").mockImplementation(function observe(...args) {
      made++;
      if (made === 1) {
        throw new Error("no such thing here");
      }
      return new Real(...args);
    });
    await open();
    expect(console.warn).toHaveBeenCalledWith("Branchkit page: pictures skipped.", new Error("no such thing here"));
    await copy();
    expect(await navigator.clipboard.readText()).toBe(PROMPT);
  });

  it("tell what is missing when the page has something no longer", () => {
    expect(() => $("#gone")).toThrow("#gone is missing");
  });
});

describe("the terminal", () => {
  const steps = (): HTMLElement[] => $$("#demo .moment");
  /** The step that is picked and the one that the terminal shows, which should be the same. */
  const current = (): number[] => [
    steps().findIndex((step) => step.getAttribute("aria-pressed") === "true"),
    $$("#demo .shot").findIndex((shot) => shot.classList.contains("on")),
  ];
  const clock = (): CSSAnimation | undefined =>
    document
      .getAnimations()
      .filter((one) => one instanceof CSSAnimation)
      .find(({ animationName }) => animationName === "edge");
  const starts = async (): Promise<void> => {
    scrollTo("#demo");
    await expect.poll(clock).toBeDefined();
  };

  it("goes through all steps by itself, once", async () => {
    await open();
    expect($("#demo").classList).not.toContain("auto");
    await starts();
    const last = steps().length - 1;
    for (const [i] of steps().entries()) {
      expect(current()).toEqual([i, i]);
      // Other animations end too, and are no clock.
      $("#demo .typed").dispatchEvent(new AnimationEvent("animationend", { animationName: "type", bubbles: true }));
      clock()?.finish();
      await expect.poll(current).toEqual([Math.min(i + 1, last), Math.min(i + 1, last)]);
    }
    await expect.poll(() => $("#demo").classList.contains("auto")).toBe(false);
    expect(getComputedStyle($("#demo .hold")).visibility).toBe("hidden");
  });

  it("starts over after a tap, but not while it plays", async () => {
    await open();
    await starts();
    await userEvent.click(steps()[3]);
    await userEvent.click($("#demo .window"));
    expect(current()).toEqual([0, 0]);
    expect(clock()?.playState).toBe("running");
    clock()?.finish();
    await expect.poll(current).toEqual([1, 1]);
    await userEvent.click($("#demo .window"));
    expect(current()).toEqual([1, 1]);
  });

  it("pauses and goes on", async () => {
    await open();
    await starts();
    const hold = $("#demo .hold");
    await userEvent.click(hold);
    expect([clock()?.playState, hold.ariaLabel]).toEqual(["paused", "Play"]);
    await userEvent.click(hold);
    expect([clock()?.playState, hold.ariaLabel]).toEqual(["running", "Pause"]);
  });

  it("gives the keyboard another place when the button to pause goes away", async () => {
    await open();
    await starts();
    $("#demo .hold").focus();
    for (const [i] of steps().slice(1).entries()) {
      clock()?.finish();
      await expect.poll(current).toEqual([i + 1, i + 1]);
    }
    clock()?.finish();
    await expect.poll(() => document.activeElement).toBe(steps().at(-1));
  });

  it("shows the step that somebody picks, and stays there", async () => {
    await open();
    await starts();
    await userEvent.click(steps()[3]);
    expect(current()).toEqual([3, 3]);
    expect(clock()).toBeUndefined();
    // The same one again plays it again.
    const typed = (): CSSAnimation | undefined =>
      $$("#demo .shot.on .typed")[0]
        .getAnimations()
        .find((one) => one instanceof CSSAnimation && one.animationName === "type") as CSSAnimation;
    typed()?.finish();
    await userEvent.click(steps()[3]);
    expect(typed()?.playState).toBe("running");
  });

  it("starts, and the header follows, when the browser tells two changes at once", async () => {
    const told = new Map<Element, (entries: IntersectionObserverEntry[]) => void>();
    const Real = window.IntersectionObserver;
    vi.spyOn(window, "IntersectionObserver").mockImplementation(function observe(tell, options) {
      const observer = new Real(() => undefined, options);
      vi.spyOn(observer, "observe").mockImplementation((what) => told.set(what, (entries) => tell(entries, observer)));
      return observer;
    });
    await open();
    const [away, inView] = [0, 1].map((intersectionRatio) => ({ intersectionRatio }) as IntersectionObserverEntry);
    told.get($("#demo"))?.([away, inView]);
    expect($("#demo").classList).toContain("auto");
    const isAtTop = (...entries: IntersectionObserverEntry[]): boolean => {
      told.get($(".duo"))?.(entries);
      return $(".top").classList.contains("at-top");
    };
    expect([isAtTop(away, inView), isAtTop(inView, away)]).toEqual([true, false]);
  });

  it("does not start by itself after somebody picked a step first", async () => {
    await open();
    steps()[1].click();
    scrollTo("#demo");
    await new Promise((done) => setTimeout(done, 200));
    expect(current()).toEqual([1, 1]);
    expect($("#demo").classList).not.toContain("auto");
  });

  it("only shows what is picked to who asked for less motion", async () => {
    await open({ reduced: true });
    scrollTo("#demo");
    await new Promise((done) => setTimeout(done, 100));
    expect($("#demo").classList).not.toContain("auto");
    await userEvent.click(steps()[2]);
    expect(current()).toEqual([2, 2]);
  });
});

describe("the articles above the footer", () => {
  /** How many there are next to each other, and what the link to the blog says. */
  async function show(count: number): Promise<[inFirstRow: number, link: string]> {
    const articles = Array.from({ length: count }, (_, i) => ({ ...ARTICLES.worktrees, slug: `article-${i}` }));
    await act(() => root.render(<FromBlog articles={articles} />));
    const tops = $$(".from-blog li").map((card) => card.getBoundingClientRect().top);
    return [tops.filter((top) => top === tops[0]).length, $(".from-blog div a").textContent];
  }

  it("are at most three, and fill the row", async () => {
    await open();
    expect(await show(1)).toEqual([1, "Go to the blog"]);
    expect(await show(2)).toEqual([2, "Go to the blog"]);
    expect(await show(3)).toEqual([3, "Go to the blog"]);
    expect(await show(4)).toEqual([3, "See all 4 articles"]);
    expect($$(".from-blog li")).toHaveLength(3);
    const [last, frame] = [$(".from-blog li:last-child"), $(".from-blog")].map((box) => box.getBoundingClientRect().right);
    expect(last).toBeCloseTo(frame, 0);
  });

  it("are below each other on a phone", async () => {
    await page.viewport(390, 844);
    await open();
    expect(await show(2)).toEqual([1, "Go to the blog"]);
    await page.viewport(1280, 800);
  });
});
