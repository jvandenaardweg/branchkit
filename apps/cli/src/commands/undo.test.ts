import { expect, it, vi } from "vitest";

import type { Globals, Io } from "../io";
import { runUndo } from "./undo";

vi.mock("../actions/promote", () => ({ planPromoteUndo: () => Promise.reject(new Error("the server went away")) }));
vi.mock("../actions/undo", () => ({ findKept: () => Promise.resolve([]) }));

vi.mock("./target", () => ({
  withTarget: (_globals: unknown, _io: unknown, fn: (context: unknown) => unknown) => fn({ naming: { baseDbName: "shop" } }),
}));

const io = { color: false, err: () => {}, out: () => {} } as unknown as Io;

it("doesn't take a failure for a promote that can't be undone", async () => {
  await expect(runUndo({} as Globals, io, undefined, { list: true })).rejects.toThrow("the server went away");
});
