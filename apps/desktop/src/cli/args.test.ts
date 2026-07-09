import { describe, expect, it } from "vitest";

import { parseCliArgs } from "./args";

describe("parseCliArgs", () => {
  it("parses command, flags, and positional", () => {
    expect(parseCliArgs(["ensure", "--worktree", "/wt", "--url", "postgres://u@h/db", "--json"])).toEqual({
      command: "ensure",
      worktree: "/wt",
      url: "postgres://u@h/db",
      json: true,
    });
    expect(parseCliArgs(["hook", "claude"])).toEqual({ command: "hook", positional: "claude", json: false });
    expect(parseCliArgs(["removed", "--worktree", "/wt", "--repo", "/repo"])).toEqual({
      command: "removed",
      worktree: "/wt",
      repo: "/repo",
      json: false,
    });
  });

  it("returns a null command for an empty argv", () => {
    expect(parseCliArgs([])).toEqual({ command: null, json: false });
  });

  it("rejects flags without values, unknown flags, and extra positionals", () => {
    expect(() => parseCliArgs(["ensure", "--worktree"])).toThrow(/--worktree requires a value/);
    expect(() => parseCliArgs(["ensure", "--worktree", "--json"])).toThrow(/--worktree requires a value/);
    expect(() => parseCliArgs(["ensure", "--frobnicate"])).toThrow(/unknown flag/);
    expect(() => parseCliArgs(["hook", "claude", "extra"])).toThrow(/unexpected argument/);
  });
});
