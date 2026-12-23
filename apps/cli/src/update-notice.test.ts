import { expect, it, vi } from "vitest";

import { runCli } from "./program";
import { updateNotice } from "./update";

vi.mock("./update", () => ({ updateNotice: vi.fn(() => "a newer version") }));

/** What the CLI printed on stderr, and its exit code. */
async function cli(interactive: boolean, ...argv: string[]): Promise<{ code: number; err: string }> {
  const err: string[] = [];
  const io = {
    color: false,
    confirm: () => Promise.resolve(false),
    err: (line: string) => err.push(line),
    interactive,
    out: () => undefined,
  };
  return { code: await runCli(argv, io), err: err.join("\n") };
}

it("ends a command on a terminal with the update line, and no other", async () => {
  expect(await cli(true, "skill")).toEqual({ code: 0, err: "\na newer version" });
  expect(await cli(false, "skill")).toEqual({ code: 0, err: "" });
  expect(await cli(true, "--json", "skill")).toEqual({ code: 0, err: "" });
  expect(await cli(true, "skill", "--json")).toEqual({ code: 0, err: "" });
});

it("asks for no update after `feedback`, which sends nothing", async () => {
  vi.mocked(updateNotice).mockClear();
  expect(await cli(true, "--worktree", "/nowhere", "feedback", "x")).toEqual({ code: 0, err: "aborted" });
  expect(updateNotice).not.toHaveBeenCalled();
});

it("never fails a command that succeeded", async () => {
  vi.mocked(updateNotice).mockImplementationOnce(() => {
    throw new Error("spawn failed");
  });
  expect(await cli(true, "skill")).toEqual({ code: 0, err: "" });
});
