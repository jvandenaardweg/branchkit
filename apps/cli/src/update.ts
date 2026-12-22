/**
 * Updates: a look at latest.json at most once a day, the line that says a newer version
 * exists, and `branchkit update`, which replaces the one file install.sh put down.
 * The request carries nothing about the user or the project.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { RefusalError } from "@branchkit/core/errors";

import { skillInstalled, skillPath } from "./skill";
import { VERSION } from "./version";

// Injected by scripts/bundle.mjs in the shipped bundle.
declare const __BRANCHKIT_RELEASES_URL__: string | undefined;

type Env = Record<string, string | undefined>;

export interface Release {
  /** What changed, as Markdown. */
  notes: string;
  sha256: string;
  version: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 5000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** The hidden verb {@link checkInBackground} starts. */
export const CHECK_VERB = "check-for-update";

/** Where releases are served; null for a build from source, which has nothing to update to. */
export function releasesUrl(env: Env = process.env): string | null {
  const url = env.BRANCHKIT_INSTALL_URL || (typeof __BRANCHKIT_RELEASES_URL__ === "string" ? __BRANCHKIT_RELEASES_URL__ : "");
  return /^https?:\/\//.test(url) ? url : null;
}

/** Whether this process may look for updates without being asked to. */
export function mayCheck(env: Env = process.env): boolean {
  return releasesUrl(env) !== null && !env.BRANCHKIT_NO_UPDATE_CHECK && !env.CI;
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
  const { notes, sha256, version } = (value ?? {}) as Partial<Record<keyof Release, unknown>>;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("the release file is not one Branchkit can read");
  }
  // Whole escape sequences first, then any control character left: a split one could join up once Markdown is taken out.
  const text = typeof notes === "string" ? stripVTControlCharacters(notes).replace(/(?!\n)\p{Cc}/gu, "") : "";
  return { notes: text, sha256, version };
}

async function download(url: string, timeoutMs: number): Promise<Buffer> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new Error(`could not reach ${new URL(url).host} — nothing was changed`, { cause: error });
  }
  if (!response.ok) {
    throw new Error(`${url} answered ${response.status} — nothing was changed`);
  }
  return Buffer.from(await response.arrayBuffer());
}

/** The current release, asked for now. */
export async function fetchLatest(env: Env = process.env): Promise<Release> {
  const url = releasesUrl(env);
  if (url === null) {
    throw new RefusalError("this branchkit was built from source, so there is no release to update it to");
  }
  return parseRelease((await download(`${url}/latest/download/latest.json`, CHECK_TIMEOUT_MS)).toString("utf8"));
}

const cacheFile = (env: Env, home: string): string => join(env.XDG_CACHE_HOME || join(home, ".cache"), "branchkit", "update.json");

interface Seen {
  checkedAt: number;
  release: Release | null;
}

function readSeen(env: Env, home: string): Seen {
  try {
    const { checkedAt, release } = JSON.parse(readFileSync(cacheFile(env, home), "utf8")) as Seen;
    return { checkedAt: Number(checkedAt) || 0, release: release ? parseRelease(JSON.stringify(release)) : null };
  } catch {
    return { checkedAt: 0, release: null };
  }
}

/** Look for a new release and remember the answer. Never fails: without a connection, tomorrow is soon enough. */
export async function check(env: Env = process.env, home: string = homedir(), now: number = Date.now()): Promise<void> {
  const release = await fetchLatest(env).catch(() => readSeen(env, home).release);
  try {
    mkdirSync(dirname(cacheFile(env, home)), { recursive: true });
    writeFileSync(cacheFile(env, home), JSON.stringify({ checkedAt: now, release } satisfies Seen));
  } catch {
    // An unwritable cache directory: nothing is remembered, and nothing depends on it.
  }
}

const isDue = ({ checkedAt }: Seen, now: number): boolean => Math.abs(now - checkedAt) > DAY_MS;

function newerSeen(env: Env, home: string, current: string): Release | null {
  const { release } = readSeen(env, home);
  return release && isNewer(release.version, current) ? release : null;
}

/** The release to offer in the interactive view, which stays open long enough to wait for a due check. */
export async function availableUpdate(
  env: Env = process.env,
  home: string = homedir(),
  current: string = VERSION
): Promise<Release | null> {
  if (!mayCheck(env)) {
    return null;
  }
  if (isDue(readSeen(env, home), Date.now())) {
    await check(env, home);
  }
  return newerSeen(env, home, current);
}

/** A due check in a process of its own, so the command that starts it ends as soon as it is done. */
function checkInBackground(): void {
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1], CHECK_VERB], { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}

/** The line a finished command ends with, from what an earlier check found; null when there is nothing newer. */
export function updateNotice(
  env: Env = process.env,
  home: string = homedir(),
  current: string = VERSION,
  startCheck: () => void = checkInBackground
): string | null {
  if (!mayCheck(env)) {
    return null;
  }
  if (isDue(readSeen(env, home), Date.now())) {
    startCheck();
  }
  const release = newerSeen(env, home, current);
  return release && `Branchkit ${release.version} is available (you have ${current}). Run \`branchkit update\`.`;
}

/** Release notes as plain lines: release-please's Markdown without its title, links and commit hashes. */
export function plainNotes(notes: string): string[] {
  return notes
    .replace(/^#{1,2} .*$/gm, "")
    .replace(/ ?\(\[[^\]]*\]\([^)]*\)\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/^#+ /gm, "")
    .replace(/^\* /gm, "- ")
    .trim()
    .split(/\n{2,}|\n/)
    .filter((line) => line.trim() !== "");
}

/** The file install.sh installs. */
export const managedFile = (env: Env = process.env, home: string = homedir()): string =>
  join(env.XDG_DATA_HOME || join(home, ".local", "share"), "branchkit", "branchkit.cjs");

/** Refuse unless the running file is the one install.sh put down: any other belongs to a package manager or a person. */
function assertManaged(file: string, running: string): void {
  if (!existsSync(file) || realpathSync(running) !== realpathSync(file)) {
    throw new RefusalError(
      `this branchkit (${running}) was not installed by install.sh — update it the way you installed it, e.g. \`brew upgrade branchkit\``
    );
  }
}

/**
 * Replace the installed CLI with `release`. The new file is checked and started once
 * before it takes over in a single rename; the old one stays beside it as
 * branchkit.previous.cjs. Returns what else there is to say.
 */
export async function installRelease(
  release: Release,
  { env = process.env, home = homedir(), running = process.argv[1] }: { env?: Env; home?: string; running?: string } = {}
): Promise<string[]> {
  const file = managedFile(env, home);
  assertManaged(file, running);
  const bytes = await download(`${releasesUrl(env)}/download/v${release.version}/branchkit.cjs`, DOWNLOAD_TIMEOUT_MS);
  if (createHash("sha256").update(bytes).digest("hex") !== release.sha256) {
    throw new Error(`branchkit ${release.version} did not match its checksum — nothing was changed`);
  }
  const staged = join(dirname(file), `branchkit.${process.pid}.new.cjs`);
  const start = (path: string, ...args: string[]) => spawnSync(process.execPath, [path, ...args], { encoding: "utf8", timeout: 20_000 });
  // Asked before the swap: afterwards the installed skill is an older version's either way.
  const refreshSkill = skillInstalled(home);
  try {
    writeFileSync(staged, bytes, { mode: 0o755 });
    const started = start(staged, "--version");
    if (started.stdout?.trim() !== release.version) {
      const why = started.stderr?.trim().split("\n").at(-1);
      throw new Error(
        `branchkit ${release.version} does not start with Node ${process.version}${why ? ` (${why})` : ""} — nothing was changed`
      );
    }
    copyFileSync(file, join(dirname(file), "branchkit.previous.cjs"));
    renameSync(staged, file);
  } finally {
    rmSync(staged, { force: true });
  }
  if (refreshSkill) {
    return start(file, "skill", "install").status === 0
      ? ["updated the agent skill too"]
      : ["the agent skill could not be updated — run `branchkit skill install`"];
  }
  return existsSync(skillPath(home))
    ? ["the agent skill differs from the one Branchkit installed, so it was left alone — `branchkit skill install` replaces it"]
    : [];
}
