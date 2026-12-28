import { describe, expect, it } from "vitest";

import { CodedError, codeOf, ERROR_CODES, isRefusalError, messageOf, RefusalError } from "./errors";

it("writes every code the same way", () => {
  expect(ERROR_CODES.filter((code) => !/^[A-Z][A-Z\d]*(?:_[A-Z\d]+)*$/.test(code))).toEqual([]);
});

it("tells a refusal by its marker, so also one of another copy of this module", () => {
  expect(isRefusalError(new RefusalError("no", { code: "USAGE" }))).toBe(true);
  expect(isRefusalError(Object.assign(new Error("no"), { isRefusal: true }))).toBe(true);
  expect(isRefusalError(Object.assign(new Error("no"), { isRefusal: "yes" }))).toBe(false);
  expect(isRefusalError(new Error("RefusalError: no"))).toBe(false);
  expect(isRefusalError({ isRefusal: true, message: "no" })).toBe(false);
  expect(isRefusalError(null)).toBe(false);
});

it("keeps the cause of an error with a code", () => {
  const cause = new Error("below");

  expect(new CodedError("above", { cause, code: "COPY_FAILED" })).toMatchObject({ cause, code: "COPY_FAILED", message: "above" });
  expect(isRefusalError(new CodedError("above", { code: "COPY_FAILED" }))).toBe(false);
});

it.each([
  ["what we gave it", new RefusalError("no", { code: "PROTECTED" }), "PROTECTED"],
  ["what another copy of this module gave it", Object.assign(new Error("no"), { code: "USAGE" }), "USAGE"],
  ["Postgres", Object.assign(new Error("denied"), { code: "42501", severity: "ERROR" }), "POSTGRES_ERROR"],
  ["Node", Object.assign(new Error("gone"), { code: "ENOENT" }), "FAILED"],
  ["nobody", new Error("boom"), "FAILED"],
  ["nobody, and is no error", null, "FAILED"],
])("goes by the code of %s", (_who, error, code) => {
  expect(codeOf(error)).toBe(code);
});

/** As Node makes them: without a message of its own. */
const several = (...errors: Error[]): Error => Object.assign(new AggregateError(errors, "unused"), { message: "" });

describe("messageOf", () => {
  it("is what the error says, or the thing itself when it is no error", () => {
    expect(messageOf(new RefusalError("pinned", { code: "PROTECTED" }))).toBe("pinned");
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
