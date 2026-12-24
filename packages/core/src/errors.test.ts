import { describe, expect, it } from "vitest";

import { isRefusalError, messageOf, RefusalError } from "./errors";

it("tells a refusal by its marker, so also one of another copy of this module", () => {
  expect(isRefusalError(new RefusalError("no"))).toBe(true);
  expect(isRefusalError(Object.assign(new Error("no"), { isRefusal: true }))).toBe(true);
  expect(isRefusalError(Object.assign(new Error("no"), { isRefusal: "yes" }))).toBe(false);
  expect(isRefusalError(new Error("RefusalError: no"))).toBe(false);
  expect(isRefusalError({ isRefusal: true, message: "no" })).toBe(false);
  expect(isRefusalError(null)).toBe(false);
});

/** As Node makes them: without a message of its own. */
const several = (...errors: Error[]): Error => Object.assign(new AggregateError(errors, "unused"), { message: "" });

describe("messageOf", () => {
  it("is what the error says, or the thing itself when it is no error", () => {
    expect(messageOf(new RefusalError("pinned"))).toBe("pinned");
    expect(messageOf("boom")).toBe("boom");
    expect(messageOf(undefined)).toBe("undefined");
    expect(messageOf(new AggregateError([new Error("one")], "all of them failed"))).toBe("all of them failed");
  });

  it("is what the errors say, each once, for one that stands for several and says nothing itself", () => {
    const [v6, v4] = ["connect EPERM ::1:5432", "connect EPERM 127.0.0.1:5432"].map((text) => new Error(text));
    expect(messageOf(several(v6, v4))).toBe("connect EPERM ::1:5432; connect EPERM 127.0.0.1:5432");
    expect(messageOf(several(v4, new Error(v4.message)))).toBe("connect EPERM 127.0.0.1:5432");
  });
});
