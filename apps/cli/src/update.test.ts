import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installSkill, skillInstalled, skillPath } from "./skill";
import {
  availableUpdate,
  check,
  fetchLatest,
  installRelease,
  isNewer,
  managedFile,
  mayCheck,
  parseRelease,
  plainNotes,
  updateNotice,
} from "./update";

const DAY_MS = 24 * 60 * 60 * 1000;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
/** A stand-in for the CLI: prints its version, and marks the skill it is asked to install. */
const cliFile = (version: string): string =>
  `if (process.argv[2] === "skill") require("node:fs").writeFileSync(process.env.MARK, "installed by ${version}"); else console.log("${version}");`;

let home: string;
let server: Server;
let files: Record<string, string>;
let requests: string[];
let env: Record<string, string | undefined>;

/** Serve `version` as the current release. */
function publish(version: string, body = cliFile(version)): void {
  files["/latest/download/latest.json"] = JSON.stringify({ version, sha256: sha256(body), notes: "### Features\n\n* one" });
  files[`/download/v${version}/branchkit.cjs`] = body;
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "branchkit-update-"));
  files = {};
  requests = [];
  server = createServer((request, response) => {
    requests.push(request.url ?? "");
    const body = files[request.url ?? ""];
    response.writeHead(body === undefined ? 404 : 200).end(body);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  env = { BRANCHKIT_INSTALL_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise((resolve) => {
    server.close(resolve);
  });
  rmSync(home, { force: true, recursive: true });
});

describe("isNewer", () => {
  it.each([
    ["0.10.0", "0.9.9", true],
    ["1.0.0", "0.9.9", true],
    ["0.3.1", "0.3.1", false],
    ["0.3.0", "0.3.1", false],
  ])("%s over %s: %s", (candidate, current, newer) => {
    expect(isNewer(candidate, current)).toBe(newer);
  });
});

describe("parseRelease", () => {
  it.each([
    ["a whole sequence", "\u001B[2Jhi"],
    ["one split by Markdown", "\u001B**[2Jhi"],
    ["one split by another", "\u001B\u001B[0m[2Jhi"],
    ["a one-byte introducer", "\u009B**2Jhi"],
    ["a carriage return", "old\rhi"],
  ])("leaves no control character in the notes: %s", (_case, notes) => {
    const release = parseRelease(JSON.stringify({ version: "1.2.3", sha256: "a".repeat(64), notes: `one\n${notes}` }));
    expect(release.notes).toMatch(/^one\n.*hi$/);
    expect(plainNotes(release.notes).join("")).not.toMatch(/\p{Cc}/u);
  });

  it.each([
    ["a sign-in page", "<html>"],
    ["a version that is a path", JSON.stringify({ version: "../1.0.0", sha256: "a".repeat(64) })],
    ["no checksum", JSON.stringify({ version: "1.0.0" })],
    ["nothing", "null"],
  ])("refuses %s", (_case, json) => {
    expect(() => parseRelease(json)).toThrow("not one Branchkit can read");
  });
});

describe("plainNotes", () => {
  it("reads release-please's changelog as text", () => {
    const notes = `## [0.2.0](https://x.test/compare) (2026-12-22)


### Features

* **core:** link databases ([#63](https://x.test/63)) ([0619f85](https://x.test/0619f85))
* see [the docs](https://x.test/docs)`;

    expect(plainNotes(notes)).toEqual(["Features", "- core: link databases", "- see the docs"]);
    expect(plainNotes("")).toEqual([]);
  });
});

describe("the daily check", () => {
  it("is off without an address, in CI and when asked", () => {
    expect(mayCheck({})).toBe(false);
    expect(mayCheck({ BRANCHKIT_INSTALL_URL: "file:///x" })).toBe(false);
    expect(mayCheck({ ...env, CI: "true" })).toBe(false);
    expect(mayCheck({ ...env, BRANCHKIT_NO_UPDATE_CHECK: "1" })).toBe(false);
    expect(mayCheck(env)).toBe(true);
  });

  it("tells about a newer version from what was found before, and starts a new check once a day", async () => {
    publish("0.4.0");
    const start = vi.fn();

    expect(updateNotice(env, home, "0.3.1", start)).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);

    await check(env, home);
    expect(updateNotice(env, home, "0.3.1", start)).toBe("Branchkit 0.4.0 is available (you have 0.3.1). Run `branchkit update`.");
    expect(updateNotice(env, home, "0.4.0", start)).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);

    await check(env, home, Date.now() - DAY_MS - 1000);
    updateNotice(env, home, "0.3.1", start);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("keeps what it knew when it can't connect, and waits a day before it tries again", async () => {
    publish("0.4.0");
    await check(env, home);
    files = {};
    await check(env, home);

    expect((await availableUpdate(env, home, "0.3.1"))?.version).toBe("0.4.0");
    expect(requests).toHaveLength(2);
  });

  it("the interactive view waits for a due check, and does not ask again within the day", async () => {
    publish("0.4.0");

    expect((await availableUpdate(env, home, "0.3.1"))?.version).toBe("0.4.0");
    expect(await availableUpdate(env, home, "0.4.0")).toBeNull();
    expect(requests).toEqual(["/latest/download/latest.json"]);
  });

  it("a cache that is damaged or can't be written changes nothing", async () => {
    mkdirSync(join(home, ".cache", "branchkit"), { recursive: true });
    writeFileSync(join(home, ".cache", "branchkit", "update.json"), "{");
    expect(updateNotice(env, home, "0.3.1", () => undefined)).toBeNull();

    writeFileSync(join(home, "file"), "");
    await expect(check({ ...env, XDG_CACHE_HOME: join(home, "file") }, home)).resolves.toBeUndefined();
  });
});

describe("installRelease", () => {
  let file: string;

  beforeEach(() => {
    file = managedFile({}, home);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, cliFile("0.3.1"));
    vi.stubEnv("MARK", join(home, "mark"));
  });

  it("replaces the installed file, reached through its link, and keeps the old one", async () => {
    publish("0.4.0");
    const link = join(home, "branchkit");
    symlinkSync(file, link);

    expect(await installRelease(await fetchLatest(env), { env, home, running: link })).toEqual([]);

    expect(readFileSync(file, "utf8")).toBe(cliFile("0.4.0"));
    expect(readFileSync(join(dirname(file), "branchkit.previous.cjs"), "utf8")).toBe(cliFile("0.3.1"));
    expect(readdirSync(dirname(file)).sort()).toEqual(["branchkit.cjs", "branchkit.previous.cjs"]);
  });

  it("changes nothing when the checksum differs or the new version does not start", async () => {
    publish("0.4.0");
    const release = await fetchLatest(env);
    files["/download/v0.4.0/branchkit.cjs"] = "tampered";
    await expect(installRelease(release, { env, home, running: file })).rejects.toThrow("did not match its checksum");

    publish("0.4.0", 'throw new Error("needs a newer Node")');
    await expect(installRelease(await fetchLatest(env), { env, home, running: file })).rejects.toThrow("does not start with Node");

    files = {};
    await expect(installRelease(release, { env, home, running: file })).rejects.toThrow("answered 404");
    expect(readFileSync(file, "utf8")).toBe(cliFile("0.3.1"));
    expect(readdirSync(dirname(file))).toEqual(["branchkit.cjs"]);
  });

  it("leaves a branchkit it did not install to whatever did", async () => {
    publish("0.4.0");
    const other = join(home, "other.cjs");
    writeFileSync(other, "");
    await expect(installRelease(await fetchLatest(env), { env, home, running: other })).rejects.toThrow("was not installed by install.sh");
    expect(requests).toEqual(["/latest/download/latest.json"]);
  });

  it("updates the agent skill along, unless it was changed or never installed", async () => {
    publish("0.4.0");
    installSkill(home, {});
    expect(skillInstalled(home)).toBe(true);
    expect(await installRelease(await fetchLatest(env), { env, home, running: file })).toEqual(["updated the agent skill too"]);
    expect(readFileSync(join(home, "mark"), "utf8")).toBe("installed by 0.4.0");

    rmSync(join(home, "mark"));
    writeFileSync(skillPath(home), "my own version");
    expect((await installRelease(await fetchLatest(env), { env, home, running: file })).join("")).toContain("left alone");
    expect(existsSync(join(home, "mark"))).toBe(false);
  });
});

it("a build from source refuses to update, in words", async () => {
  await expect(fetchLatest({})).rejects.toThrow("built from source");
});
