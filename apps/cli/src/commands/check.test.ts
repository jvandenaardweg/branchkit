import { describe, expect, it } from "vitest";

import type { Verdict } from "../connections";
import { waitForApp } from "./check";

describe("waitForApp", () => {
  const soon = (): number => Date.now() + 5000;

  /** What it ends on when it sees these, one after the other, and how many of them it looked at. */
  async function after(states: Verdict["state"][], deadline = soon()): Promise<[Verdict["state"], number]> {
    let looks = 0;
    const look = (): Promise<Verdict> => Promise.resolve({ clients: [], state: states[looks++], wrong: [] });
    const { state } = await waitForApp(look, deadline);

    return [state, looks];
  }

  it("waits until an app has connected, and no longer than it is told to", async () => {
    expect(await after(["ok"])).toEqual(["ok", 1]);
    expect(await after(["none", "none", "ok"])).toEqual(["ok", 3]);
    expect(await after(["none", "ok"], Date.now())).toEqual(["none", 1]);
  });

  it("looks again when an app was only just connecting: the server did not say yet to what", async () => {
    // With another branch's app as the only one that it knows, that one's database looks like this one's.
    expect(await after(["none", "wrong", "ok"])).toEqual(["ok", 3]);
    expect(await after(["none", "unknown", "ok"])).toEqual(["ok", 3]);
  });

  it("takes the same answer twice for the answer", async () => {
    expect(await after(["wrong", "wrong", "ok"])).toEqual(["wrong", 2]);
    expect(await after(["unknown", "unknown", "ok"], Date.now())).toEqual(["unknown", 2]);
  });
});
