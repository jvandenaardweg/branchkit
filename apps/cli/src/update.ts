/**
 * Releases: which one is the newest, and replacing what install.sh put down with it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { cpus, homedir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { CodedError, RefusalError } from "@branchkit/core/errors";

import { skillInstalled, skillPath } from "./skill";
import { VERSION } from "./version";

// Injected by scripts/bundle.mjs and scripts/one-file.mjs in what is shipped.
declare const __BRANCHKIT_RELEASES_URL__: string | undefined;
/** The system that a program is for, as in `darwin-arm64`. Only scripts/one-file.mjs says it. */
declare const __BRANCHKIT_TARGET__: string | undefined;

export interface Release {
  /** The whole changelog, as Markdown: this version can be several behind. */
  changelog: string;
  /** The checksum of each system's program, as in `darwin-arm64`. */
  programs: Record<string, string>;
  /** Of the file for Node. */
  sha256: string;
  version: string;
}

const CHECK_TIMEOUT_MS = 5000;
/** A program is 34 to 46 MB. */
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const SHA256 = /^[0-9a-f]{64}$/;

/** Where releases are served; null for a build from source, which has nothing to update to. */
function releasesUrl(): string | null {
  const url = process.env.BRANCHKIT_INSTALL_URL || (typeof __BRANCHKIT_RELEASES_URL__ === "string" ? __BRANCHKIT_RELEASES_URL__ : "");

  return /^https?:\/\//.test(url) ? url : null;
}

/** Whether this process may look for updates without being asked to. */
export function mayCheck(): boolean {
  return releasesUrl() !== null && !process.env.BRANCHKIT_NO_UPDATE_CHECK && !process.env.CI;
}

export function isNewer(candidate: string, current: string): boolean {
  const [a, b] = [candidate, current].map((version) => version.split(".").map(Number));
  const at = a.findIndex((part, index) => part !== b[index]);

  return at !== -1 && a[at] > b[at];
}

/** latest.json, refused unless it is exactly what a release writes: its version becomes part of a URL and of terminal output. */
export function parseRelease(json: string): Release {
  let value: unknown;

  try {
    value = JSON.parse(json);
  } catch {
    // Not JSON at all, such as the sign-in page of a public Wi-Fi: refused below.
  }

  const { changelog, programs, sha256, version } = (value ?? {}) as Partial<Record<keyof Release, unknown>>;

  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || typeof sha256 !== "string" || !SHA256.test(sha256)) {
    throw new CodedError("the release file is not one Branchkit can read", { code: "UPDATE_FAILED" });
  }

  // Whole escape sequences first, then any control character left: a split one could join up once Markdown is taken out.
  const text = typeof changelog === "string" ? stripVTControlCharacters(changelog).replace(/(?!\n)\p{Cc}/gu, "") : "";

  return {
    changelog: text,
    // None in 0.2.0 and older.
    programs: Object.fromEntries(Object.entries(programs ?? {}).filter(([, sum]) => typeof sum === "string" && SHA256.test(sum))),
    sha256,
    version,
  };
}

async function download(url: string, timeoutMs: number): Promise<Buffer> {
  let response: Response | undefined;

  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });

    if (response.ok) {
      return Buffer.from(await response.arrayBuffer());
    }
  } catch (error) {
    const problem = response ? "lost the connection to" : "could not reach";

    throw new CodedError(`${problem} ${new URL(url).host} — nothing was changed`, { cause: error, code: "UPDATE_FAILED" });
  }

  throw new CodedError(`${url} answered ${response.status} — nothing was changed`, { code: "UPDATE_FAILED" });
}

/** The current release, asked for now. */
export async function fetchLatest(): Promise<Release> {
  const url = releasesUrl();

  if (url === null) {
    throw new RefusalError("this branchkit was built from source, so there is no release to update it to", { code: "CANT_UPDATE" });
  }

  return parseRelease((await download(`${url}/latest/download/latest.json`, CHECK_TIMEOUT_MS)).toString("utf8"));
}

/** The files install.sh installs: the program, or the one for Node where there is no program for the system. */
const installedFile = (name: string): string => join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "branchkit", name);

/** Whether this is the program that scripts/one-file.mjs makes, and not the file that runs on the user's Node. */
const isProgram = (): boolean => typeof __BRANCHKIT_TARGET__ === "string";

/** What install.sh put down for this kind of build. */
export const managedFile = (): string => installedFile(isProgram() ? "branchkit" : "branchkit.cjs");

export const runningFile = (): string => (isProgram() ? process.execPath : process.argv[1]);

/** Whether the running file is the one install.sh put down: any other belongs to a package manager or a person. */
export const isManaged = (): boolean => existsSync(managedFile()) && realpathSync(runningFile()) === realpathSync(managedFile());

export function assertManaged(): void {
  if (!isManaged()) {
    throw new RefusalError(
      `this branchkit (${runningFile()}) was not installed by install.sh — update it the way you installed it, e.g. \`brew upgrade branchkit\``,
      { code: "CANT_UPDATE" }
    );
  }
}

/** What a release calls this system. */
export function systemName(): string {
  // A Node for Intel runs on an ARM Mac too, in Rosetta. The program doesn't have to.
  const inRosetta = process.platform === "darwin" && cpus()[0]?.model.includes("Apple");

  return `${process.platform}-${inRosetta ? "arm64" : process.arch}`;
}

/** The program for this system in `release`; null without one. install.sh finds out in its own way. */
function programIn({ programs }: Release): { file: string; sha256: string } | null {
  const target = typeof __BRANCHKIT_TARGET__ === "string" ? __BRANCHKIT_TARGET__ : systemName();
  // Those for Linux need glibc, which Alpine Linux does not have. This is where they look for it.
  const loader = process.arch === "x64" ? "/lib64/ld-linux-x86-64.so.2" : "/lib/ld-linux-aarch64.so.1";
  const canStart = isProgram() || process.platform !== "linux" || existsSync(loader);

  return canStart && Object.hasOwn(programs, target) ? { file: `branchkit-${target}.tar.gz`, sha256: programs[target] } : null;
}

/** Has the version of the last program that did not start here: it would not the next time either. */
const failedFile = (): string => installedFile("program-failed");

/** Whether `release` is this version as a program, for `branchkit update` to put in the place of the file for Node. */
export function canBecomeProgram(release: Release): boolean {
  if (release.version !== VERSION || isProgram() || !isManaged() || programIn(release) === null) {
    return false;
  }

  return !(existsSync(failedFile()) && readFileSync(failedFile(), "utf8") === VERSION);
}

async function downloadChecked(release: Release, file: string, sha256: string): Promise<Buffer> {
  const bytes = await download(`${releasesUrl()}/download/v${release.version}/${file}`, DOWNLOAD_TIMEOUT_MS);

  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new CodedError(`branchkit ${release.version} did not match its checksum — nothing was changed`, { code: "UPDATE_FAILED" });
  }

  return bytes;
}

/** Run a downloaded Branchkit. What a new version says about updates would be lost here, so it says nothing. */
function start(file: string, ...args: string[]) {
  const [command, ...rest] = file.endsWith(".cjs") ? [process.execPath, file, ...args] : [file, ...args];

  return spawnSync(command, rest, { encoding: "utf8", env: { ...process.env, BRANCHKIT_NO_UPDATE_CHECK: "1" }, timeout: 20_000 });
}

/** Why a downloaded Branchkit does not start as `version`; null when it does. */
function problemWith(file: string, version: string): string | null {
  const { error, stderr, stdout } = start(file, "--version");

  return stdout?.trim() === version ? null : error?.message || stderr?.trim().split("\n").at(-1) || "it does not say its version";
}

type Installed = "branchkit" | "branchkit.cjs";
const previousName = (name: Installed): string => name.replace("branchkit", "branchkit.previous");

/** Copy what is installed to `staging`, before anything takes long: another update can replace it in the meantime. */
function keepInstalled(staging: string): void {
  for (const name of ["branchkit", "branchkit.cjs"] as const) {
    // A link leads to the program.
    if (lstatSync(installedFile(name), { throwIfNoEntry: false })?.isFile()) {
      copyFileSync(installedFile(name), join(staging, previousName(name)));
    }
  }
}

/** Put `name` from `staging` in its place in one step, and the old one beside it as `branchkit.previous` (.cjs for Node). */
function swap(staging: string, name: Installed): void {
  const previous = join(staging, previousName(name));

  if (existsSync(previous)) {
    renameSync(previous, installedFile(previousName(name)));
  }

  renameSync(join(staging, name), installedFile(name));
}

/** Download the program, and put it in place where it starts. Otherwise nothing is changed, and it returns the reason. */
async function installProgram(
  release: Release,
  { file, sha256 }: { file: string; sha256: string },
  staging: string
): Promise<string | null> {
  writeFileSync(join(staging, file), await downloadChecked(release, file, sha256));
  // -o: for root, tar would keep the owner that the files had where they were made.
  execFileSync("tar", ["-xzof", join(staging, file), "-C", staging], { stdio: "pipe", timeout: 120_000 });
  const problem = problemWith(join(staging, "branchkit"), release.version);

  if (problem === null) {
    renameSync(join(staging, "LICENSES.txt"), installedFile("LICENSES.txt"));
    swap(staging, "branchkit");
  }

  return problem;
}

async function installForNode(release: Release, staging: string): Promise<void> {
  const file = join(staging, "branchkit.cjs");

  writeFileSync(file, await downloadChecked(release, "branchkit.cjs", release.sha256), { mode: 0o755 });
  const problem = problemWith(file, release.version);

  if (problem !== null) {
    throw new CodedError(`branchkit ${release.version} does not start with Node ${process.version} (${problem}) — nothing was changed`, {
      code: "UPDATE_FAILED",
    });
  }

  swap(staging, "branchkit.cjs");
}

/** Install `release` with `staging` as the folder to work in. The file for Node makes place for the program where that starts. */
async function replaceWith(release: Release, staging: string): Promise<{ notes: string[]; updated: boolean }> {
  keepInstalled(staging);
  const program = programIn(release);

  if (program === null) {
    if (isProgram()) {
      throw new CodedError(`branchkit ${release.version} has no version for this system — nothing was changed`, { code: "UPDATE_FAILED" });
    }

    await installForNode(release, staging);

    return { notes: [], updated: true };
  }

  const problem = await installProgram(release, program, staging);

  if (isProgram()) {
    if (problem !== null) {
      throw new CodedError(`branchkit ${release.version} does not start (${problem}) — nothing was changed`, { code: "UPDATE_FAILED" });
    }

    return { notes: [], updated: true };
  }

  if (problem === null) {
    // Whatever leads to the old file, such as the command itself, then finds the program.
    symlinkSync("branchkit", join(staging, "branchkit.cjs"));
    swap(staging, "branchkit.cjs");

    return {
      notes: ["Branchkit needs no Node any more, and has pg_dump and pg_restore in it"],
      updated: true,
    };
  }

  writeFileSync(failedFile(), release.version);
  const updated = release.version !== VERSION;

  if (updated) {
    await installForNode(release, staging);
  }

  return { notes: [`the version that needs no Node does not start here (${problem}), so this is still the version for Node`], updated };
}

/** What installs and updates put in the folder of {@link managedFile}. */
export const INSTALLED_FILES = /^(?:branchkit(?:\.previous)?(?:\.cjs)?|LICENSES\.txt|program-failed|new[-.]\w{6})$/;

/** Remove the folders of installs and updates that were killed: over a day old, and with nothing in them but what those put there. */
function removeLeftovers(): void {
  const folder = dirname(managedFile());

  for (const name of readdirSync(folder).filter((entry) => /^new[-.]\w{6}$/.test(entry))) {
    const left = join(folder, name);

    try {
      const found = lstatSync(left);
      const old = found.isDirectory() && found.mtimeMs < Date.now() - DAY_MS;

      if (old && readdirSync(left).every((file) => /^(?:branchkit.*|LICENSES\.txt)$/.test(file))) {
        rmSync(left, { force: true, recursive: true });
      }
    } catch {
      // Someone else's, or gone by now: no reason not to update.
    }
  }
}

/**
 * Replace the installed CLI with `release`. The new file is checked and started once before it takes over in a single rename;
 * the old one stays beside it. Returns what else there is to say, and whether anything was replaced.
 */
export async function installRelease(release: Release): Promise<{ notes: string[]; updated: boolean }> {
  assertManaged();
  // Asked before the swap: afterwards the installed skill is an older version's either way.
  const refreshSkill = skillInstalled();

  removeLeftovers();
  const staging = mkdtempSync(installedFile("new-"));
  const clean = (): void => rmSync(staging, { force: true, recursive: true });
  const stop = (): never => process.exit(130);

  process.once("exit", clean).once("SIGINT", stop).once("SIGTERM", stop).once("SIGHUP", stop);

  const { notes, updated } = await replaceWith(release, staging).finally(() => {
    process.off("exit", clean).off("SIGINT", stop).off("SIGTERM", stop).off("SIGHUP", stop);
    clean();
  });

  if (updated && refreshSkill) {
    // The real file: the one for Node can be a link to the program by now.
    const { status } = start(realpathSync(managedFile()), "skill", "install");

    notes.push(status === 0 ? "updated the agent skill too" : "the agent skill could not be updated — run `branchkit skill install`");
  } else if (updated && existsSync(skillPath(homedir()))) {
    notes.push("the agent skill differs from the one Branchkit installed, so it was left alone — `branchkit skill install` replaces it");
  }

  return { notes, updated };
}
