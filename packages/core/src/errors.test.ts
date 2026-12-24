import { expect, it } from "vitest";

import { isRefusalError, messageOf, RefusalError } from "./errors";

it("tells a refusal by its marker, so also one of another copy of this module", () => {
  expect(isRefusalError(new RefusalError("no"))).toBe(true);
  expect(isRefusalError(Object.assign(new Error("no"), { isRefusal: true }))).toBe(true);
  expect(isRefusalError(Object.assign(new Error("no"), { isRefusal: "yes" }))).toBe(false);
  expect(isRefusalError(new Error("RefusalError: no"))).toBe(false);
  expect(isRefusalError({ isRefusal: true, message: "no" })).toBe(false);
  expect(isRefusalError(null)).toBe(false);
});

it("reads the message of whatever was thrown", () => {
  expect(messageOf(new RefusalError("pinned"))).toBe("pinned");
  expect(messageOf("just text")).toBe("just text");
  expect(messageOf(undefined)).toBe("undefined");
});
