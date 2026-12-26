import { readFileSync } from "node:fs";

import { afterEach, expect, it, vi } from "vitest";

import { runCli } from "./program";
import { withSystem } from "./version";

vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()), readFileSync: vi.fn() }));

afterEach(() => {
  vi.resetAllMocks();
});

it("names macOS by its own version, not by that of Darwin", () => {
  vi.mocked(readFileSync).mockReturnValue(
    "<dict>\n\t<key>ProductName</key>\n\t<string>macOS</string>\n\t<key>ProductVersion</key>\n\t<string>26.1</string>\n</dict>"
  );
  expect(withSystem("0.6.0", "Darwin", "25.1.0")).toBe(`0.6.0 (macOS 26.1, ${process.arch})`);
});

it("names Linux by the first two numbers of its kernel", () => {
  expect(withSystem("0.6.0", "Linux", "6.8.0-45-generic")).toBe(`0.6.0 (Linux 6.8, ${process.arch})`);
});

it.each(["-v", "--version"])("%s says the system on a terminal, and only the number elsewhere", async (flag) => {
  vi.mocked(readFileSync).mockReturnValue("<key>ProductVersion</key><string>26.1</string>");
  const printed = async (columns?: number): Promise<string[]> => {
    const out: string[] = [];
    const io = {
      color: false,
      columns,
      confirm: () => Promise.resolve(false),
      err: () => undefined,
      out: (line: string) => out.push(line),
    };
    expect(await runCli([flag], io)).toBe(0);
    return out;
  };
  expect(await printed(80)).toEqual([expect.stringMatching(/^dev \((macOS|Linux) \d+\.\d+, \w+\)$/)]);
  expect(await printed()).toEqual(["dev"]);
});
