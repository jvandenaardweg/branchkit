/** Every screen of the app in a real Chrome, with a main process that is made up. A screen that is added to the project screen or settings is in here by itself. */
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";

import { closeScreen, openScreen, SCREENS } from "./testing/screens";

import "./styles/globals.css";

afterEach(closeScreen);

describe.each([...SCREENS, "/gallery"])("%s", (screen) => {
  it("has no mistakes that axe knows of, and fits in the window", async () => {
    await openScreen(screen);
    const { violations } = await axe.run({ runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] });

    expect(violations.map(({ id, nodes }) => [id, ...nodes.map(({ html }) => html.slice(0, 200))])).toEqual([]);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
  });
});
