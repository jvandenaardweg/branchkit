/** The page for an address without one, in a real Chrome. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

import { REPO } from "./commands";
import { NotFoundPage } from "./not-found";
import { $, $$ } from "./stage";

import "../styles/app.css";
import "./home.css";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;

async function open({ reduced = false, width = 1280 } = {}): Promise<void> {
  await cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: reduced ? "reduce" : "no-preference" }],
  });

  await page.viewport(width, 800);
  const place = document.createElement("div");

  document.body.append(place);
  root = createRoot(place);
  await act(() => root.render(<NotFoundPage />));
}

const parts = (): HTMLElement[] => $$("main .pic");

const seen = (query: string): SVGPathElement[] => $$(query).filter((one) => one.getClientRects().length > 0) as unknown as SVGPathElement[];

/** When something is drawn, in seconds after the start. */
function moment(part: Element): { from: number; to: number } {
  const { delay = 0, endTime } = part.getAnimations()[0].effect?.getComputedTiming() ?? {};

  return { from: delay / 1000, to: Number(endTime) / 1000 };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await act(() => root.unmount());
  document.body.replaceChildren();
  document.documentElement.classList.remove("plays");
  await page.viewport(1280, 800);
});

it("leads on to three pages, and only the docs open in a new tab", async () => {
  await open();
  expect($("h1").textContent).toBe("This page doesn’t exist.");

  expect($$("main a").map((link) => `${$("b", link).textContent} ${link.getAttribute("href")} ${link.getAttribute("target")}`)).toEqual([
    "Homepage / null",
    `Docs ${REPO}/blob/main/apps/cli/README.md _blank`,
    "Blog /blog null",
  ]);
});

it("is no page of the blog in the bar at the top, nor when a copy is counted", async () => {
  const counted: string[] = [];

  vi.spyOn(window, "fetch").mockImplementation((address) => {
    counted.push(String(address));

    return Promise.resolve(new Response());
  });

  await open();
  expect($$(".top [aria-current]")).toEqual([]);
  await userEvent.click($(".top [aria-controls=menu-Install]"));
  await userEvent.click($(".top [data-copy=install]"));
  expect(counted).toEqual(["/c/install-lost-header"]);
});

it("stays as long as it is when a menu opens", async () => {
  await open();
  const height = document.documentElement.scrollHeight;

  await userEvent.click($(".top [aria-controls=menu-Install]"));
  expect($(".shade").checkVisibility()).toBe(true);
  expect(document.documentElement.scrollHeight).toBe(height);
});

describe("the line", () => {
  it.each([
    ["desktop", 1280],
    ["phone", 390],
  ])("goes on from the number to the last link on a %s, without a gap or a wait", async (_, width) => {
    await open({ width });
    const rails = seen(".rail .d");
    const endOf = (path: SVGPathElement) => path.getPointAtLength(1e6).matrixTransform(path.getScreenCTM() as DOMMatrix);
    // The part that ends the lowest is the one that leaves the number.
    const [down] = seen(".panel path.d").toSorted((a, b) => endOf(b).y - endOf(a).y);

    expect(rails).toHaveLength(4);
    let end = endOf(down);
    let { to } = moment(down);

    for (const rail of rails) {
      const box = rail.getBoundingClientRect();
      const { from, to: next } = moment(rail);

      expect(Math.abs(box.left - end.x)).toBeLessThan(1);
      expect(Math.abs(box.top - end.y)).toBeLessThan(2);
      expect(Math.abs(from - to)).toBeLessThan(0.02);
      end = new DOMPoint(box.left, box.bottom);
      to = next;
    }

    const last = seen(".rail .dot").at(-1)?.getBoundingClientRect() as DOMRect;

    expect(Math.abs(last.top + last.height / 2 - end.y)).toBeLessThan(1);
    // Long enough to follow, and short enough to wait for.
    expect(to).toBeGreaterThan(2);
    expect(to).toBeLessThan(3);
  });

  it("starts when the page is ready, and all of it again after a tap on the number", async () => {
    await open();
    expect(parts()).toHaveLength(6);
    expect(parts().some((part) => part.classList.contains("waits"))).toBe(false);
    await userEvent.click($(".panel .wide"));
    expect(parts().some((part) => part.classList.contains("in"))).toBe(false);
    await expect.poll(() => parts().every((part) => part.classList.contains("in"))).toBe(true);
  });

  it("does not start over for someone who selects text", async () => {
    await open();
    getSelection()?.selectAllChildren($("h1"));
    $(".panel .wide").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(parts().every((part) => part.classList.contains("in"))).toBe(true);
  });

  it("is there at once for who asked for less motion", async () => {
    await open({ reduced: true });
    await userEvent.click($(".panel .wide"));
    expect(document.documentElement.classList.contains("plays")).toBe(false);
    expect(document.getAnimations()).toEqual([]);
    expect(seen(".rail .d").every((rail) => getComputedStyle(rail).opacity === "1")).toBe(true);
  });
});
