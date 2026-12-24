/** install.sh, as people run it from a release: in a home folder of its own, with a stand-in for the CLI. */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { programsIn } from "./testing/on-path";

const CLI = `#!/usr/bin/env node
console.log("branchkit " + process.argv.slice(2).join(" "));`;
const PROGRAM = `#!/bin/sh
echo "branchkit program $*"
`;
const SCRIPT = readFileSync(join(import.meta.dirname, "..", "install.sh"), "utf8");
/** What `uname` says on a Mac, whatever this machine is: the installer looks for more on Linux. */
const ON_MAC = 'case "$1" in -s) echo Darwin ;; *) echo arm64 ;; esac';

let root: string;
let home: string;
let releases: string;
/** The checksum of each published file. */
let sums: Map<string, string>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "branchkit-install-"));
  [home, releases] = [join(root, "home"), join(root, "releases")];
  mkdirSync(home);
  sums = new Map();
  publish(CLI);
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

/** Where a release has its file `name`. */
const released = (name: string): string => join(releases, "download", "v1.2.3", name);
const addSum = (name: string): unknown =>
  sums.set(
    name,
    createHash("sha256")
      .update(readFileSync(released(name)))
      .digest("hex")
  );

/** The file for Node. */
function publish(body: string): void {
  mkdirSync(dirname(released("branchkit.cjs")), { recursive: true });
  writeFileSync(released("branchkit.cjs"), body);
  addSum("branchkit.cjs");
}

/** The program for `system`. */
function publishProgram(system: string, body = PROGRAM): void {
  const dir = mkdtempSync(join(root, "program-"));
  writeFileSync(join(dir, "branchkit"), body, { mode: 0o755 });
  writeFileSync(join(dir, "LICENSES.txt"), "of what is in it");
  const name = `branchkit-${system}.tar.gz`;
  execFileSync("tar", ["-czf", released(name), "-C", dir, "branchkit", "LICENSES.txt"]);
  addSum(name);
}

interface Given {
  args?: string[];
  env?: Record<string, string>;
  /** Shell scripts by name, which come before the real programs. */
  programs?: Record<string, string>;
  script?: string;
}

/** Run the installer of version 1.2.3. */
function install({ args = [], env = {}, programs = {}, script = SCRIPT }: Given = {}): { code: number | null; err: string; out: string } {
  const file = join(root, "install.sh");
  const checksums = [...sums].map(([name, sum]) => `${sum}  ${name}`).join("\n");
  writeFileSync(file, script.replace("__VERSION__", "1.2.3").replace("__CHECKSUMS__", `\n${checksums}\n`));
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
const FOLDER = ".local/share/branchkit";
const FILE = `${FOLDER}/branchkit.cjs`;
const read = (file: string): string => readFileSync(join(home, file), "utf8");

describe("install.sh, with a program for the system", () => {
  const onMac = { programs: { uname: ON_MAC } };
  const FILES = [".local", ".local/bin", COMMAND, ".local/share", FOLDER, `${FOLDER}/LICENSES.txt`, `${FOLDER}/branchkit`, ".zshrc"];

  it("installs it, and needs no Node", () => {
    publishProgram("darwin-arm64");
    const result = install({ programs: { node: "exit 127", uname: ON_MAC } });
    expect(result).toEqual({
      code: 0,
      err: "",
      out: `Downloading file://${releases}/download/v1.2.3/branchkit-darwin-arm64.tar.gz
Installed branchkit 1.2.3 at ${home}/${COMMAND}
branchkit program skill install
${home}/.local/bin is added to PATH in ${home}/.zshrc. Open a new terminal to use it.

Get started, in your project:
  branchkit init                set it up, once per project
  git checkout -b add-sale      start a branch, or a worktree
  branchkit new                 give it its own database
`,
    });
    expect(inHome()).toEqual(FILES);
    expect(readlinkSync(join(home, COMMAND))).toBe(join(home, FOLDER, "branchkit"));
    expect(read(`${FOLDER}/LICENSES.txt`)).toBe("of what is in it");
    expect(spawnSync(join(home, COMMAND), ["new"], { encoding: "utf8" }).stdout).toBe("branchkit program new\n");

    expect(install(onMac)).toEqual(result);
    expect(inHome()).toEqual(FILES);
  });

  it("takes the place of the file for Node, and leads there from what led to that file", () => {
    install();
    expect(readlinkSync(join(home, COMMAND))).toBe(join(home, FILE));
    publishProgram("darwin-arm64");
    expect(install(onMac).code).toBe(0);
    expect(readlinkSync(join(home, COMMAND))).toBe(join(home, FOLDER, "branchkit"));
    expect(read(FILE)).toBe(PROGRAM);
  });

  it("installs the file for Node where the program does not start", () => {
    publishProgram("darwin-arm64", "#!/bin/sh\nexit 1\n");
    const { code, out } = install(onMac);
    expect(code).toBe(0);
    expect(out).toContain("branchkit-darwin-arm64.tar.gz\n");
    expect(out).toContain("branchkit.cjs\n");
    expect(read(COMMAND)).toBe(CLI);
    expect(readdirSync(join(home, FOLDER))).toEqual(["branchkit.cjs"]);

    rmSync(join(home, ".local"), { recursive: true });
    const { err } = install({ programs: { node: "exit 127", uname: ON_MAC } });
    expect(err).toContain("branchkit install: the program for this system does not start here. Branchkit can run on Node.js 22");
  });

  it("keeps the installed one when the download is not the file it should be", () => {
    publishProgram("darwin-arm64");
    install(onMac);
    const sum = sums.get("branchkit-darwin-arm64.tar.gz") as string;
    publishProgram("darwin-arm64", "#!/bin/sh\necho something else\n");
    sums.set("branchkit-darwin-arm64.tar.gz", sum);
    expect(install(onMac)).toMatchObject({
      code: 1,
      err: "branchkit install: the download does not match its checksum, so nothing was changed.\n",
    });
    expect(read(COMMAND)).toBe(PROGRAM);
    expect(inHome()).toEqual(FILES);
  });

  // The two loaders are where a Linux with glibc has them, so on a Mac every Linux looks like one without.
  const glibc = (file: string): boolean => process.platform === "linux" && existsSync(file);
  it.each([
    ["Darwin", "arm64", 0, "darwin-arm64"],
    ["Darwin", "x86_64", 0, "darwin-x64"],
    ["Darwin", "x86_64", 1, "darwin-arm64"],
    ["Linux", "x86_64", 0, glibc("/lib64/ld-linux-x86-64.so.2") ? "linux-x64" : null],
    ["Linux", "aarch64", 0, glibc("/lib/ld-linux-aarch64.so.1") ? "linux-arm64" : null],
    ["Linux", "arm64", 0, glibc("/lib/ld-linux-aarch64.so.1") ? "linux-arm64" : null],
    ["Linux", "riscv64", 0, null],
    ["FreeBSD", "amd64", 0, null],
  ])("takes the one for %s %s (in Rosetta: %i): %s", (system, machine, translated, expected) => {
    const systems = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"];
    for (const name of systems) {
      publishProgram(name, `#!/bin/sh\necho ${name}\n`);
    }
    const uname = `case "$1" in -s) echo ${system} ;; *) echo ${machine} ;; esac`;
    const { code } = install({ programs: { sysctl: `echo ${translated}`, uname } });
    expect(code).toBe(0);
    expect(spawnSync(join(home, COMMAND), { encoding: "utf8" }).stdout.trim()).toBe(expected ?? "branchkit");
  });
});

describe("install.sh, without a program for the system", () => {
  it("installs the command, the agent skill and the folder on PATH, and can be run again", () => {
    const first = install({ programs: { pg_dump: "" } });
    expect(first).toEqual({
      code: 0,
      err: "",
      out: `Downloading file://${releases}/download/v1.2.3/branchkit.cjs
Installed branchkit 1.2.3 at ${home}/${COMMAND}
branchkit skill install
${home}/.local/bin is added to PATH in ${home}/.zshrc. Open a new terminal to use it.

Get started, in your project:
  branchkit init                set it up, once per project
  git checkout -b add-sale      start a branch, or a worktree
  branchkit new                 give it its own database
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

  it("goes on when the agent skill can't be added, and says how to try again", () => {
    publish(`#!/usr/bin/env node
if (process.argv[2] === "skill") { console.error("error: no room"); process.exit(1); }`);
    const { code, err, out } = install();
    expect({ code, err }).toEqual({
      code: 0,
      err: "error: no room\nAdding the skill for your AI agents failed. To try again, run `branchkit skill install`.\n",
    });
    expect(out).toContain("is added to PATH");
    expect(out).toContain("Get started");
    expect(read(".zshrc")).toContain(".local/bin");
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
      "there is no program for this system. Branchkit can run on Node.js 22 or newer here (https://nodejs.org), found: v20.1.0",
    ],
    [
      "no Node",
      { programs: { node: "exit 127" } },
      "there is no program for this system. Branchkit can run on Node.js 22 or newer here (https://nodejs.org), found: none",
    ],
    ["a download that fails", { script: SCRIPT.replace("download/v", "nowhere/v") }, "the download failed, so nothing was changed."],
  ])("installs nothing with %s", (_case, given: Given, message) => {
    const { code, err } = install(given);
    expect(code).toBe(1);
    expect(err).toContain(`branchkit install: ${message}\n`);
    expect(inHome().filter((name) => !lstatSync(join(home, name)).isDirectory())).toEqual([]);
  });

  it("removes what a killed install or update left, once it is over a day old, and nothing else", () => {
    install();
    const leave = (name: string, inside: string[], days: number): void => {
      const folder = join(home, FOLDER, name);
      mkdirSync(folder);
      for (const file of inside) {
        writeFileSync(join(folder, file), "");
      }
      const then = new Date(Date.now() - days * 24 * 60 * 60_000);
      utimesSync(folder, then, then);
    };
    leave("new-aB3dE6", ["branchkit-darwin-arm64.tar.gz", "branchkit", "LICENSES.txt"], 3);
    leave("new.aB3dE6", [], 3);
    leave("new.bUsy00", ["branchkit"], 0.5);
    leave("new-design", ["branchkit", "mine.txt"], 3);
    leave("new-ideas-of-mine", [], 3);
    writeFileSync(join(home, FOLDER, "new-a_file"), "");
    utimesSync(join(home, FOLDER, "new-a_file"), 0, 0);

    expect(install()).toMatchObject({ code: 0, err: "" });
    expect(readdirSync(join(home, FOLDER)).toSorted()).toEqual([
      "branchkit.cjs",
      "new-a_file",
      "new-design",
      "new-ideas-of-mine",
      "new.bUsy00",
    ]);
  });

  it("keeps the installed one when a download is not the file it should be", () => {
    install();
    const before = inHome();
    writeFileSync(released("branchkit.cjs"), `${CLI}\n// and something else`);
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

  // Root can write anywhere.
  it.skipIf(process.getuid?.() === 0)("downloads nothing when the command's folder can't be written", () => {
    const bin = join(home, "bin");
    mkdirSync(bin, { mode: 0o555 });
    expect(install({ env: { BRANCHKIT_BIN_DIR: bin } })).toEqual({
      code: 1,
      err: `branchkit install: ${bin} can't be written, so nothing was changed. To use another folder, set BRANCHKIT_BIN_DIR.\n`,
      out: "",
    });
  });

  it("runs nothing of a script that was cut off", () => {
    const { code, out } = install({ script: SCRIPT.slice(0, SCRIPT.lastIndexOf("main ")) });
    expect({ code, home: inHome(), out }).toEqual({ code: 0, home: [], out: "" });
  });

  it("finds the Node there is, also with colors forced", () => {
    expect(install({ env: { FORCE_COLOR: "1" } })).toMatchObject({ code: 0, err: "" });
  });

  it("says that Postgres' tools are missing", () => {
    const needs = "On this system Branchkit also needs pg_dump and pg_restore";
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
      "sed",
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

  it("is .bash_login on a Mac that has that one, as bash then reads no .profile either", () => {
    writeFileSync(join(home, ".bash_login"), "");
    writeFileSync(join(home, ".profile"), "");
    install({ env: { SHELL: "/bin/bash" }, programs: { uname: "echo Darwin" } });
    expect(read(".bash_login")).toContain(line());
    expect(read(".profile")).toBe("");
  });

  it("is fish's own file, in fish's own words", () => {
    install({ env: { SHELL: "/usr/bin/fish" } });
    expect(read(".config/fish/config.fish")).toBe(`\n# branchkit\nfish_add_path "${home}/.local/bin"\n`);
    install({ env: { SHELL: "/usr/bin/fish", XDG_CONFIG_HOME: join(home, "config") } });
    expect(existsSync(join(home, "config/fish/config.fish"))).toBe(true);
  });

  it.each([
    ["it can't be written", ".zshrc", {}],
    ["its folder can't be made", "taken", { ZDOTDIR: "taken/zsh" }],
  ])("is left to the user when %s", (_case, inTheWay, env: Record<string, string>) => {
    if (inTheWay === ".zshrc") {
      mkdirSync(join(home, inTheWay));
    } else {
      writeFileSync(join(home, inTheWay), "");
    }
    const folder = env.ZDOTDIR ? join(home, env.ZDOTDIR) : home;
    const { code, err, out } = install({ env: { ZDOTDIR: folder } });
    expect({ code, err }).toEqual({
      code: 0,
      err: `${folder}/.zshrc can't be changed, so ${home}/.local/bin is not on your PATH yet. Add this line to your shell's startup file:\n  ${line()}\n`,
    });
    expect(out).not.toContain("is added to PATH");
    expect(out).toContain("Get started");
  });

  it("is where $ZDOTDIR says for zsh", () => {
    install({ env: { ZDOTDIR: join(home, "zsh") } });
    expect(read("zsh/.zshrc")).toContain(line());
  });

  it("gets the line when it only has it as a comment", () => {
    writeFileSync(join(home, ".zshrc"), `# ${line()}\n`);
    install();
    expect(read(".zshrc")).toBe(`# ${line()}\n\n# branchkit\n${line()}\n`);
  });

  it("is left alone when the folder is on PATH", () => {
    const bin = join(home, ".local", "bin");
    const { out } = install({ env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` } });
    expect(out).not.toContain("PATH");
    expect(inHome().filter((name) => !name.startsWith(".local"))).toEqual([]);
  });
});
