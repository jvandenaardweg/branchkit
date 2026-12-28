import { RefusalError } from "@branchkit/core/errors";
import { describe, expect, it } from "vitest";

import { orUseBase } from "./target";

describe("orUseBase", () => {
  it("names the base as a way on where a worktree is refused a database, and changes no other error", async () => {
    const refusal = new RefusalError("refusing to use it — rename this branch", { code: "NAME_TAKEN" });

    await expect(orUseBase(Promise.reject(refusal), false)).rejects.toThrow(
      new RefusalError("refusing to use it — rename this branch, or work on the base with `branchkit use-base`", { code: "NAME_TAKEN" })
    );

    await expect(orUseBase(Promise.reject(refusal), false, { named: "add-sale" })).rejects.toThrow(
      "or work on the base with `branchkit use-base --worktree add-sale`"
    );

    // The primary checkout has no such choice.
    await expect(orUseBase(Promise.reject(refusal), true)).rejects.toBe(refusal);
    const lost = new Error("the server is gone");

    await expect(orUseBase(Promise.reject(lost), false)).rejects.toBe(lost);
  });
});
