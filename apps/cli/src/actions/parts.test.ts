import { expect, it } from "vitest";

import { removeParts, wholePart } from "./parts";

it("keeps what is needed to try again when another part can't be removed", async () => {
  const setup = { ...wholePart("the setup", "the setup", () => null), needsRest: true as const };
  const broken = wholePart("the notes", "the notes", () => Promise.reject(new Error("no connection")));

  expect(await removeParts([broken, wholePart("the hook", "the hook", () => null), setup])).toEqual({
    failed: [{ code: "FAILED", error: "no connection", name: "the notes" }],
    kept: ["the setup: it is needed to try again"],
    removed: ["the hook"],
  });

  expect((await removeParts([setup])).removed).toEqual(["the setup"]);
});
