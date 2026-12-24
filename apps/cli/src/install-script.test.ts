/** install.sh, as people run it from a release: in a home folder of its own, with a stand-in for the CLI. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { programsIn } from "./testing/on-path";

const CLI = `#!/usr/bin/env node
console.log("branchkit " + process.argv.slice(2).join(" "));`;
const SCRIPT = readFileSync(join(import.meta.dirname, "..", "install.sh"), "utf8");

let root: string;
let home: string;
let releases: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "branchkit-install-"));
  [home, releases] = [join(root, "home"), join(root, "releases")];
  mkdirSync(home);
  publish(CLI);
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

function publish(body: string): void {
  const file = join(releases, "download", "v1.2.3", "branchkit.cjs");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}

interface Given {
  args?: string[];
  env?: Record<string, string>;
  /** Shell scripts by name, which come before the real programs. */
  programs?: Record<string, string>;
  script?: string;
}

/** Run the installer of version 1.2.3, whose checksum is that of {@link CLI}. */
function install({ args = [], env = {}, programs = {}, script = SCRIPT }: Given = {}): { code: number | null; err: string; out: string } {
  const file = join(root, "install.sh");
  const sha256 = createHash("sha256").update(CLI).digest("hex");
  writeFileSync(file, script.replace("__VERSION__", "1.2.3").replace("__SHA256__", sha256));
  const path = [programsIn(join(root, "programs"), programs), dirname(process.execPath), "/usr/bin", "/bin"].join(":");
  const { status, stderr, stdout } = spawnSync("/bin/sh", [file, ...args], {
    encoding: "utf8",
    env: { BRANCHKIT_INSTALL_URL: `file://${releases}`, HOME: home, PATH: path, SHELL: "/bin/zsh", ...env },
  });
  return { code: status, err: stderr, out: stdout };
}

/** Every file and folder in the home folder. */
const inHome = (): string[] => (readdirSync(home, { recursive: true }) as string[]).toSorted();
const COMMAND = ".local/bin/branchkit";
const FILE = ".local/share/branchkit/branchkit.cjs";
const read = (file: string): string => readFileSync(join(home, file), "utf8");

describe("install.sh", () => {
  it("installs the command, the agent skill and the folder on PATH, and can be run again", () => {
    const first = install({ programs: { pg_dump: "" } });
    expect(first).toEqual({
      code: 0,
      err: "",
      out: `Downloading file://${releases}/download/v1.2.3/branchkit.cjs
Installed branchkit 1.2.3 at ${home}/${COMMAND}
branchkit skill install
${home}/.local/bin is added to PATH in ${home}/.zshrc. Open a new terminal to use it.
Next, in your project: branchkit init
`,
    });
    expect(spawnSync(join(home, COMMAND), ["new"], { encoding: "utf8" }).stdout).toBe("branchkit new\n");
    expect(read(FILE)).toBe(CLI);
    const files = inHome();
    expect(files).toEqual([".local", ".local/bin", COMMAND, ".local/share", ".local/share/branchkit", FILE, ".zshrc"]);

    expect(install({ programs: { pg_dump: "" } })).toEqual(first);
    expect(inHome()).toEqual(files);
    expect(read(".zshrc")).toBe(`\n# branchkit\nexport PATH="${home}/.local/bin:$PATH"\n`);
  });

  it("only installs the command with --cli-only, and says what is left to do", () => {
    const { code, out } = install({ args: ["--cli-only"] });
    expect(code).toBe(0);
    expect(out).toContain(`Left for you: add ${home}/.local/bin to your PATH, and run \`branchkit skill install\``);
    expect(out).not.toMatch(/^branchkit skill install$/m);
    expect(inHome()).not.toContain(".zshrc");
    expect(read(COMMAND)).toBe(CLI);
  });

  it("goes by the folders that the environment names", () => {
    const [bin, data] = [join(root, "my bin"), join(root, "data")];
    const { code, out } = install({ env: { BRANCHKIT_BIN_DIR: bin, XDG_DATA_HOME: data } });
    expect({ code, home: inHome() }).toEqual({ code: 0, home: [".zshrc"] });
    expect(out).toContain(`Installed branchkit 1.2.3 at ${bin}/branchkit`);
    expect(readFileSync(join(data, "branchkit", "branchkit.cjs"), "utf8")).toBe(CLI);
    expect(readdirSync(bin)).toEqual(["branchkit"]);
  });

  it.each([
    ["an unknown option", { args: ["--force"] }, "unknown option: --force (the only option is --cli-only)"],
    [
      "an old Node",
      { programs: { node: 'case "$1" in -p) echo 20 ;; *) echo v20.1.0 ;; esac' } },
      "Node.js 22 or newer is required (https://nodejs.org), found: v20.1.0",
    ],
    ["no Node", { programs: { node: "exit 127" } }, "Node.js 22 or newer is required (https://nodejs.org), found: none"],
    ["a download that fails", { script: SCRIPT.replace("download/v", "nowhere/v") }, "the download failed, so nothing was changed."],
  ])("changes nothing with %s", (_case, given: Given, message) => {
    const { code, err } = install(given);
    expect(code).toBe(1);
    expect(err).toContain(`branchkit install: ${message}\n`);
    expect(inHome()).toEqual([]);
  });

  it("keeps the installed one when a download is not the file it should be", () => {
    install();
    const before = inHome();
    publish(`${CLI}\n// and something else`);
    const { code, err } = install();
    expect({ code, err }).toEqual({
      code: 1,
      err: "branchkit install: the download does not match its checksum, so nothing was changed.\n",
    });
    expect(inHome()).toEqual(before);
    expect(read(FILE)).toBe(CLI);
  });

  it.each(["file", "link", "broken link"])("leaves a `branchkit` alone that it did not put there: a %s", (kind) => {
    const command = join(home, COMMAND);
    mkdirSync(dirname(command), { recursive: true });
    if (kind === "file") {
      writeFileSync(command, "mine");
    } else {
      symlinkSync(kind === "link" ? process.execPath : "/nowhere", command);
    }
    const before = inHome();
    const { code, err } = install();
    expect(code).toBe(1);
    expect(err).toContain(`${command} already exists and is not from this script, so nothing was changed.`);
    expect(inHome()).toEqual(before);
    expect(lstatSync(command).isSymbolicLink()).toBe(kind !== "file");
    expect(existsSync(join(home, FILE))).toBe(false);
  });

  it("runs nothing of a script that was cut off", () => {
    const { code, out } = install({ script: SCRIPT.slice(0, SCRIPT.lastIndexOf("main ")) });
    expect({ code, home: inHome(), out }).toEqual({ code: 0, home: [], out: "" });
  });

  it("says that Postgres' tools are missing", () => {
    const needs = "Branchkit also needs pg_dump and pg_restore";
    // Not what this machine has: only what the script needs.
    const only = join(root, "only");
    mkdirSync(only);
    for (const name of [
      "cat",
      "chmod",
      "curl",
      "cut",
      "dirname",
      "env",
      "grep",
      "ln",
      "mkdir",
      "mktemp",
      "mv",
      "readlink",
      "rm",
      "sha256sum",
      "shasum",
      "uname",
    ]) {
      const found = ["/usr/bin", "/bin"].map((dir) => join(dir, name)).find((file) => existsSync(file));
      if (found) {
        symlinkSync(found, join(only, name));
      }
    }
    symlinkSync(process.execPath, join(only, "node"));
    expect(install({ env: { PATH: only } }).out).toContain(needs);
    expect(install({ programs: { pg_dump: "" } }).out).not.toContain(needs);
  });
});

describe("the startup file that install.sh adds its folder to", () => {
  const line = (): string => `export PATH="${home}/.local/bin:$PATH"`;

  it.each([
    ["zsh", "Linux", ".zshrc"],
    ["bash", "Linux", ".bashrc"],
    ["bash", "Darwin", ".profile"],
    ["dash", "Linux", ".profile"],
  ])("%s on %s: %s", (shell, system, file) => {
    const { code } = install({ env: { SHELL: `/bin/${shell}` }, programs: { uname: `echo ${system}` } });
    expect({ code, files: inHome().filter((name) => !name.startsWith(".local")) }).toEqual({ code: 0, files: [file] });
    expect(read(file)).toBe(`\n# branchkit\n${line()}\n`);
  });

  it("is .bash_profile on a Mac that has one, as bash then reads no .profile", () => {
    writeFileSync(join(home, ".bash_profile"), "alias a=b");
    install({ env: { SHELL: "/bin/bash" }, programs: { uname: "echo Darwin" } });
    expect(read(".bash_profile")).toBe(`alias a=b\n# branchkit\n${line()}\n`);
    expect(existsSync(join(home, ".profile"))).toBe(false);
  });

  it("is fish's own file, in fish's own words", () => {
    install({ env: { SHELL: "/usr/bin/fish" } });
    expect(read(".config/fish/config.fish")).toBe(`\n# branchkit\nfish_add_path "${home}/.local/bin"\n`);
    install({ env: { SHELL: "/usr/bin/fish", XDG_CONFIG_HOME: join(home, "config") } });
    expect(existsSync(join(home, "config/fish/config.fish"))).toBe(true);
  });

  it("is where $ZDOTDIR says for zsh", () => {
    install({ env: { ZDOTDIR: join(home, "zsh") } });
    expect(read("zsh/.zshrc")).toContain(line());
  });

  it("is left alone when the folder is on PATH", () => {
    const bin = join(home, ".local", "bin");
    const { out } = install({ env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` } });
    expect(out).not.toContain("PATH");
    expect(inHome().filter((name) => !name.startsWith(".local"))).toEqual([]);
  });
});
