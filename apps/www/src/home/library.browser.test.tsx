/** The pictures to build the website with, in a real Chrome. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";

import { StackBlock } from "./blocks";
import { Database, Line } from "./drawing";
import { LibraryPage } from "./library";
import { $, $$ } from "./stage";

import "../styles/app.css";
import "./home.css";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;

async function show(what: ReactNode): Promise<void> {
  // The tests of the homepage can leave it at less motion.
  await cdp().send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  const place = document.createElement("div");

  document.body.append(place);
  root = createRoot(place);
  await act(() => root.render(what));
}

afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
});

it("shows every block, and plays them again when asked", async () => {
  await show(<LibraryPage />);
  expect($$(".card h2").map(({ textContent }) => textContent)).toContain("Twin");
  const first = $(".card .pic");

  await expect.poll(() => first.classList.contains("in")).toBe(true);
  await userEvent.click($(".btn"));
  expect(first.isConnected).toBe(false);
  await expect.poll(() => $(".card .pic").classList.contains("in")).toBe(true);
});

it("draws what is missing in red, with a dashed line", async () => {
  await show(
    <>
      <StackBlock missing />
      <svg>
        <Database x={50} y={50} width={40} ink="r" dashed />
        <Line d="M0 0H9" ink="r" />
      </svg>
    </>
  );

  expect($$("path.r.dash").map((path) => getComputedStyle(path).strokeDasharray !== "none")).toEqual([true, true]);
  // A line without a moment of its own starts right away.
  expect($$("path.r.d")).toHaveLength(1);
});
