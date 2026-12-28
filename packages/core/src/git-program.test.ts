import { existsSync, readlinkSync } from "node:fs";

import { beforeEach, expect, it, vi } from "vitest";

import { gitProgram } from "./git-program";

vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()), existsSync: vi.fn(), readlinkSync: vi.fn() }));

const XCODE = "/Applications/Xcode.app/Contents/Developer";
const TOOLS = "/Library/Developer/CommandLineTools";

/** A Mac with a git in these places, and with these developer tools picked. */
function mac({ gits, tools }: { gits: string[]; tools?: string }): void {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  vi.mocked(existsSync).mockImplementation((path) => gits.includes(String(path)));

  vi.mocked(readlinkSync).mockImplementation((path) => {
    if (tools === undefined || path !== "/var/db/xcode_select_link") {
      throw new Error("ENOENT");
    }

    return tools;
  });
}

beforeEach(() => vi.restoreAllMocks());

it("is the git that Apple's would start, of Xcode or of the Command Line Tools", () => {
  const gits = ["/usr/bin/git", `${XCODE}/usr/bin/git`, `${TOOLS}/usr/bin/git`];
  const env = { PATH: "/usr/local/bin:./node_modules/.bin::/usr/bin:/bin" };

  mac({ gits, tools: XCODE });
  expect(gitProgram(env)).toBe(`${XCODE}/usr/bin/git`);
  mac({ gits, tools: TOOLS });
  expect(gitProgram(env)).toBe(`${TOOLS}/usr/bin/git`);
});

it.each(["/opt/homebrew/bin", "/Users/me/my-git", "./node_modules/.bin"])("leaves the choice for the git in %s alone", (folder) => {
  mac({ gits: ["/usr/bin/git", `${XCODE}/usr/bin/git`, `${folder.replace("./", "")}/git`], tools: XCODE });
  expect(gitProgram({ PATH: `${folder}:/usr/bin:/bin` })).toBe("git");
  expect(gitProgram({ PATH: `/usr/bin:${folder}` })).toBe(`${XCODE}/usr/bin/git`);
});

it("finds the tools again after they moved, also in a program that stays open", () => {
  const env = { PATH: "/usr/bin:/bin" };
  const moved = "/Applications/Xcode-27.app/Contents/Developer";

  mac({ gits: ["/usr/bin/git", `${XCODE}/usr/bin/git`], tools: XCODE });
  expect(gitProgram(env)).toBe(`${XCODE}/usr/bin/git`);
  // Moved, and `xcode-select` does not know it yet.
  mac({ gits: ["/usr/bin/git", `${moved}/usr/bin/git`], tools: XCODE });
  expect(gitProgram(env)).toBe("git");
  mac({ gits: ["/usr/bin/git", `${moved}/usr/bin/git`], tools: moved });
  expect(gitProgram(env)).toBe(`${moved}/usr/bin/git`);
});

it("leaves it to Apple's git when only that one knows which tools it takes", () => {
  const gits = ["/usr/bin/git", `${XCODE}/usr/bin/git`];

  mac({ gits });
  expect(gitProgram({ PATH: "/usr/bin" })).toBe("git");
  mac({ gits, tools: XCODE });
  expect(gitProgram({ DEVELOPER_DIR: TOOLS, PATH: "/usr/bin" })).toBe("git");
  expect(gitProgram({})).toBe("git");
});

it("is the git on the PATH everywhere else", () => {
  mac({ gits: ["/usr/bin/git", `${XCODE}/usr/bin/git`], tools: XCODE });
  vi.stubEnv("PATH", "/usr/bin:/bin");
  vi.stubEnv("DEVELOPER_DIR", undefined);
  expect(gitProgram()).toBe(`${XCODE}/usr/bin/git`);
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  expect(gitProgram()).toBe("git");
  vi.unstubAllEnvs();
});
