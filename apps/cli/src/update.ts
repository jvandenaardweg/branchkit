/**
 * Releases: which one is the newest, and replacing the one file install.sh put down with it.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { RefusalError } from "@branchkit/core/errors";

import { skillInstalled, skillPath } from "./skill";

// Injected by scripts/bundle.mjs in the shipped bundle.
declare const __BRANCHKIT_RELEASES_URL__: string | undefined;

export interface Release {
  /** The whole changelog, as Markdown: this version can be several behind. */
  changelog: string;
  sha256: string;
  version: string;
}

const CHECK_TIMEOUT_MS = 5000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** Where releases are served; null for a build from source, which has nothing to update to. */
export function releasesUrl(): string | null {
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
  const { changelog, sha256, version } = (value ?? {}) as Partial<Record<keyof Release, unknown>>;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("the release file is not one Branchkit can read");
  }
  // Whole escape sequences first, then any control character left: a split one could join up once Markdown is taken out.
  const text = typeof changelog === "string" ? stripVTControlCharacters(changelog).replace(/(?!\n)\p{Cc}/gu, "") : "";
  return { changelog: text, sha256, version };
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
export async function fetchLatest(): Promise<Release> {
  const url = releasesUrl();
  if (url === null) {
    throw new RefusalError("this branchkit was built from source, so there is no release to update it to");
  }
  return parseRelease((await download(`${url}/latest/download/latest.json`, CHECK_TIMEOUT_MS)).toString("utf8"));
}

/** The file install.sh installs. */
export const managedFile = (): string =>
  join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "branchkit", "branchkit.cjs");

/** Whether the running file is the one install.sh put down: any other belongs to a package manager or a person. */
export const isManaged = (): boolean => existsSync(managedFile()) && realpathSync(process.argv[1]) === realpathSync(managedFile());

export function assertManaged(): void {
  if (!isManaged()) {
    throw new RefusalError(
      `this branchkit (${process.argv[1]}) was not installed by install.sh — update it the way you installed it, e.g. \`brew upgrade branchkit\``
    );
  }
}

/**
 * Replace the installed CLI with `release`. The new file is checked and started once
 * before it takes over in a single rename; the old one stays beside it as
 * branchkit.previous.cjs. Returns what else there is to say.
 */
export async function installRelease(release: Release): Promise<string[]> {
  assertManaged();
  const file = managedFile();
  const bytes = await download(`${releasesUrl()}/download/v${release.version}/branchkit.cjs`, DOWNLOAD_TIMEOUT_MS);
  if (createHash("sha256").update(bytes).digest("hex") !== release.sha256) {
    throw new Error(`branchkit ${release.version} did not match its checksum — nothing was changed`);
  }
  const staged = join(dirname(file), `branchkit.${process.pid}.new.cjs`);
  // What the new version says about updates would be lost here.
  const quiet = { ...process.env, BRANCHKIT_NO_UPDATE_CHECK: "1" };
  const start = (path: string, ...args: string[]) =>
    spawnSync(process.execPath, [path, ...args], { encoding: "utf8", env: quiet, timeout: 20_000 });
  // Asked before the swap: afterwards the installed skill is an older version's either way.
  const refreshSkill = skillInstalled();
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
  return existsSync(skillPath(homedir()))
    ? ["the agent skill differs from the one Branchkit installed, so it was left alone — `branchkit skill install` replaces it"]
    : [];
}
