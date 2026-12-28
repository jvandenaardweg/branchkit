import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";

import { expect, it, vi } from "vitest";

import { killProcessGroup } from "./process-tree";

it("kills a process with what it started, and is fine with one that is gone or never came", async () => {
  const child = spawn("sh", ["-c", "sleep 30 & wait"], { detached: true, stdio: "ignore" });

  await once(child, "spawn");
  killProcessGroup(child);
  expect(await once(child, "exit")).toEqual([null, "SIGKILL"]);
  expect(() => killProcessGroup(child)).not.toThrow();

  // `-undefined` is NaN, which Node refuses, and -0 would be our own group.
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);

  killProcessGroup({ pid: undefined } as ChildProcess);
  expect(kill).not.toHaveBeenCalled();
  kill.mockRestore();
});
