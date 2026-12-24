/** A guide in a real Chrome, used as a visitor does. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { INSTALL, PROMPT } from "../home/commands";
import { $, $$ } from "../home/stage";
import { WorktreeCover } from "./cover";
import { GUIDES } from "./guides";
import { GuidePage } from "./page";
import * as text from "./postgres-database-per-git-worktree.mdx";

import "../styles/app.css";
import "../home/home.css";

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

beforeEach(async () => {
  counted = [];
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
  await act(() => root.render(<GuidePage guide={GUIDES.worktrees} cover={<WorktreeCover />} text={text} />));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await act(() => root.unmount());
  document.body.replaceChildren();
});

it("copies a block of commands as it is written, and says so for two seconds", async () => {
  const commands = block("git worktree add");
  const button = $(".copy", commands);
  await userEvent.click(button);
  await expect.poll(() => button.classList.contains("copied")).toBe(true);
  expect(await navigator.clipboard.readText()).toBe("git worktree add -b add-sale ../shop_add_sale\ncp .env ../shop_add_sale/.env");
  await expect.poll(() => $("#live").textContent).toBe("Copied.");
  await expect.poll(() => button.classList.contains("copied"), { timeout: 3000 }).toBe(false);
  // Only the buttons for the install command and the prompt are counted.
  expect(counted).toEqual([]);
});

it("copies the install command without the place where its address may break", async () => {
  const commands = block("curl");
  expect($$("wbr", commands)).toHaveLength(1);
  await userEvent.click($(".copy", commands));
  await expect.poll(() => navigator.clipboard.readText()).toBe(INSTALL);
});

it("says so when copying does not work", async () => {
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("blocked", "NotAllowedError"));
  vi.spyOn(document, "execCommand").mockReturnValue(false);
  const button = $(".copy", block("branchkit init"));
  await userEvent.click(button);
  await expect.poll(() => $("#live").textContent).toBe("Copying did not work. Select the text and copy it.");
  expect(button.classList.contains("copied")).toBe(false);
});

it("has nothing to copy on what a terminal prints", () => {
  expect($$(".code.out").length).toBeGreaterThan(0);
  expect($$(".code.out .copy")).toEqual([]);
});

it.each([
  ["prompt", PROMPT],
  ["install", INSTALL],
])("copies the %s with the big button, and counts it for the guides", async (kind, copied) => {
  await userEvent.click($(`[data-copy=${kind}]`));
  await expect.poll(() => navigator.clipboard.readText()).toBe(copied);
  expect(counted).toEqual([`/c/${kind}-guides`]);
});

it("names the column of every cell in the table, for phones", () => {
  const [, ...columns] = $$("thead th").map(({ textContent }) => textContent);
  for (const row of $$("tbody tr")) {
    expect($$("td", row).map(({ dataset }) => dataset.name)).toEqual(columns);
  }
});

it("keeps a name in the text on one line, and lets a command go on at the next word", () => {
  const code = (words: string): Element | undefined => $$(".prose p code, .prose li code").find(({ textContent }) => textContent === words);
  expect(code("add-sale")?.className).toBe("whole");
  expect(code("branchkit merge --undo")?.className).toBe("");
});
