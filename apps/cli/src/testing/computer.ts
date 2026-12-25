/**
 * A computer with `branchkit` on it, as somebody uses that: every command is a line in a shell, with a home folder of its own and
 * nothing of the environment that the tests run in. `branchkit` is this source, or the program of BRANCHKIT_BIN.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { buildSync } from "esbuild";
import { expect, vi } from "vitest";

import { programsIn } from "./on-path";
import { PROGRAM, ended } from "./one-file";
import type { Ran } from "./project";

export interface Computer {
  git(cwd: string, ...args: string[]): string;
  /** Have `branchkit` be `command`, a line in a shell, until what this returns is called. */
  install(command: string): () => void;
  /** Run `branchkit <line> --json` in `cwd`, which has to succeed, and return what it printed. */
  json(cwd: string, line: string): Promise<Record<string, unknown>>;
  /** Run `line` in `cwd`, which has to succeed, and return what it printed. */
  ok(cwd: string, line: string): Promise<string>;
  run(cwd: string, line: string): Promise<Ran>;
  /** Sit down at a terminal of `size` (`80x24`) and type `line`. */
  sit(cwd: string, line: string, size: string): Seat;
  /** Start `line` in `cwd`. With `terminal`, in one of that size (`80x24`), where stdin is what is typed. */
  start(cwd: string, line: string, options?: { terminal?: string }): ChildProcess;
}

/** Somebody at a terminal where a command runs. */
export interface Seat {
  /** Everything it showed, with what steers the terminal. */
  ended: Promise<Ran>;
  /** Wait until the screen, as drawn since the last key, has `text`: returns its lines. */
  sees(text: string): Promise<string[]>;
  type(keys: string): void;
}

export const quote = (text: string): string => `'${text.replaceAll("'", String.raw`'\''`)}'`;

/** Make one file of this source in `dir`, which starts several times faster: a test starts it hundreds of times. */
function bundleIn(dir: string): string {
  const outfile = join(dir, "branchkit.cjs");
  const src = join(import.meta.dirname, "..");
  buildSync({
    bundle: true,
    define: { "import.meta.dirname": JSON.stringify(src) },
    entryPoints: [join(src, "index.ts")],
    external: ["pg-native"],
    format: "cjs",
    outfile,
    platform: "node",
  });
  return outfile;
}

/** The computer, with its home and its programs in `dir`. */
export function computerIn(dir: string): Computer {
  const home = join(dir, "home");
  mkdirSync(home, { recursive: true });
  const bin = join(dir, "bin");
  const install: Computer["install"] = (command) => {
    programsIn(bin, { branchkit: `${command} "$@"` });
    return () => void install(own);
  };
  const own = `exec ${(PROGRAM === null ? [process.execPath, bundleIn(dir)] : [PROGRAM]).map(quote).join(" ")}`;
  install(own);
  const env = {
    BRANCHKIT_NO_UPDATE_CHECK: "1",
    // Prisma asks its makers for a newer version, and tells them that it was used.
    CHECKPOINT_DISABLE: "1",
    DO_NOT_TRACK: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    HOME: home,
    LANG: "en_US.UTF-8",
    NO_UPDATE_NOTIFIER: "1",
    PATH: `${bin}:${process.env.PATH}`,
    TERM: "xterm-256color",
    TMPDIR: dir,
  };
  const start: Computer["start"] = (cwd, line, { terminal } = {}) => {
    const shell = ["sh", "-c", line];
    const [command, ...args] =
      terminal === undefined ? shell : ["python3", "-I", join(import.meta.dirname, "terminal.py"), terminal, ...shell];
    return spawn(command, args, { cwd, env, stdio: [terminal === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  };
  const run: Computer["run"] = (cwd, line) => ended(start(cwd, line));
  const ok: Computer["ok"] = async (cwd, line) => {
    const { code, err, out } = await run(cwd, line);
    expect(code, `${line}\n${out}\n${err}`).toBe(0);
    return out;
  };
  return {
    git: (cwd, ...args) =>
      execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    install,
    json: async (cwd, line) => JSON.parse(await ok(cwd, `branchkit ${line} --json`)) as Record<string, unknown>,
    ok,
    run,
    sit(cwd, line, size) {
      const child = start(cwd, line, { terminal: size });
      let drawn = "";
      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (drawn += chunk));
      // The view starts every frame in the top left corner.
      const screen = (): string => stripVTControlCharacters(drawn.split("\u001B[H").at(-1) ?? "").replaceAll("\r", "");
      return {
        ended: ended(child),
        async sees(text) {
          await vi
            .waitUntil(() => screen().includes(text), { interval: 20, timeout: 20_000 })
            .catch(() => {
              throw new Error(`no ${JSON.stringify(text)} on the screen:\n${screen()}`);
            });
          return screen().split("\n");
        },
        type(keys) {
          drawn = "";
          child.stdin?.write(keys);
        },
      };
    },
    start,
  };
}
