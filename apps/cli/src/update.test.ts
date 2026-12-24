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
  releasesUrl,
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

  it("takes a release without notes", () => {
    expect(parseRelease(JSON.stringify({ sha256: "a".repeat(64), version: "1.2.3" })).notes).toBe("");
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

  it("looks on a process of its own, which outlives the command", async () => {
    const [argv, out] = [process.argv, join(home, "started")];
    const script = join(home, "branchkit.cjs");
    writeFileSync(script, `require("node:fs").writeFileSync(${JSON.stringify(out)}, process.argv.slice(2).join(" "))`);
    process.argv = [argv[0], script, "new"];
    try {
      expect(updateNotice(env, home, "0.3.1")).toBeNull();
      await vi.waitFor(() => expect(existsSync(out) && readFileSync(out, "utf8")).toBe("check-for-update"), { timeout: 5000 });
    } finally {
      process.argv = argv;
    }
  });

  it("does no harm when that process can't be started", async () => {
    const node = process.execPath;
    process.execPath = join(home, "gone");
    try {
      expect(updateNotice(env, home, "0.3.1")).toBeNull();
      // An error that nobody hears ends the process, a moment later.
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
    } finally {
      process.execPath = node;
    }
  });

  it("a cache that is damaged or can't be written changes nothing", async () => {
    mkdirSync(join(home, ".cache", "branchkit"), { recursive: true });
    writeFileSync(join(home, ".cache", "branchkit", "update.json"), '{"checkedAt": "today", "release": null}');
    const start = vi.fn();
    expect(updateNotice(env, home, "0.3.1", start)).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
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

    // It runs, and is another version than the release says.
    publish("0.4.0", cliFile("0.3.9"));
    await expect(installRelease(await fetchLatest(env), { env, home, running: file })).rejects.toThrow(
      `branchkit 0.4.0 does not start with Node ${process.version} — nothing was changed`
    );
    const node = process.execPath;
    publish("0.4.0");
    const good = await fetchLatest(env);
    process.execPath = join(home, "gone");
    await expect(installRelease(good, { env, home, running: file })).rejects.toThrow("does not start with Node");
    process.execPath = node;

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
    installSkill(home, {});
    vi.stubEnv("MARK", join(home, "no", "folder"));
    expect(await installRelease(await fetchLatest(env), { env, home, running: file })).toEqual([
      "the agent skill could not be updated — run `branchkit skill install`",
    ]);

    writeFileSync(skillPath(home), "my own version");
    expect((await installRelease(await fetchLatest(env), { env, home, running: file })).join("")).toContain("left alone");
    expect(existsSync(join(home, "mark"))).toBe(false);
  });
});

it("a build from source refuses to update, in words", async () => {
  await expect(fetchLatest({})).rejects.toThrow("built from source");
});

it("says which server it could not reach", async () => {
  await expect(fetchLatest({ BRANCHKIT_INSTALL_URL: "http://127.0.0.1:1" })).rejects.toThrow(
    "could not reach 127.0.0.1:1 — nothing was changed"
  );
});

describe("a released build", () => {
  const argv = [...process.argv];
  let file: string;
  /** The CLI as the bundle has it: its version and where it was downloaded from are part of it. */
  async function released(...args: string[]): Promise<{ code: number; err: string; out: string }> {
    vi.resetModules();
    const { runCli } = await import("./program");
    const [err, out]: [string[], string[]] = [[], []];
    const io = {
      color: false,
      confirm: () => Promise.resolve(false),
      err: (line: string) => err.push(line),
      out: (line: string) => out.push(line),
    };
    return { code: await runCli(args, io), err: err.join("\n"), out: out.join("\n") };
  }

  beforeEach(() => {
    file = managedFile({}, home);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, cliFile("0.3.1"));
    process.argv = [argv[0], file];
    for (const [name, value] of Object.entries({
      BRANCHKIT_INSTALL_URL: undefined,
      HOME: home,
      XDG_CACHE_HOME: undefined,
      XDG_DATA_HOME: undefined,
    })) {
      vi.stubEnv(name, value);
    }
    vi.stubGlobal("__BRANCHKIT_RELEASES_URL__", env.BRANCHKIT_INSTALL_URL);
    vi.stubGlobal("__BRANCHKIT_VERSION__", "0.3.1");
    vi.stubGlobal("__BRANCHKIT_SKILL__", "the skill in the bundle");
  });
  afterEach(() => {
    process.argv = argv;
    vi.unstubAllGlobals();
  });

  it("knows its version, its skill and where new ones come from, unless told otherwise", async () => {
    expect((await released("--version")).out).toBe("0.3.1");
    expect((await released("skill")).out).toBe("the skill in the bundle");
    expect(releasesUrl({})).toBe(env.BRANCHKIT_INSTALL_URL);
    expect(releasesUrl({ BRANCHKIT_INSTALL_URL: "https://x.test" })).toBe("https://x.test");
  });

  it("`update` installs the newest version and shows what changed, and then says that it is the newest", async () => {
    publish("0.4.0");
    expect(await released("update")).toEqual({
      code: 0,
      err: "→ download branchkit 0.4.0",
      out: "updated branchkit 0.3.1 to 0.4.0\n  Features\n  - one",
    });
    expect(readFileSync(file, "utf8")).toBe(cliFile("0.4.0"));
    vi.stubGlobal("__BRANCHKIT_VERSION__", "0.4.0");
    expect(await released("update")).toEqual({ code: 0, err: "", out: "branchkit 0.4.0 is the newest version" });
    expect(requests).toHaveLength(3);
  });

  it("`update --json` says the same in one object", async () => {
    publish("0.4.0");
    installSkill(home, {});
    writeFileSync(skillPath(home), "the skill in the bundle");
    vi.stubEnv("MARK", join(home, "mark"));
    const { out } = await released("update", "--json");
    expect(JSON.parse(out)).toEqual({ from: "0.3.1", notes: ["updated the agent skill too"], to: "0.4.0", updated: true });
    vi.stubGlobal("__BRANCHKIT_VERSION__", "0.5.0");
    expect(JSON.parse((await released("update", "--json")).out)).toEqual({ from: "0.5.0", notes: [], to: "0.5.0", updated: false });
  });

  it("fails an update that can't be done, and leaves the installed version", async () => {
    expect(await released("update")).toEqual({
      code: 1,
      err: `error: ${env.BRANCHKIT_INSTALL_URL}/latest/download/latest.json answered 404 — nothing was changed`,
      out: "",
    });
    expect(readFileSync(file, "utf8")).toBe(cliFile("0.3.1"));
  });

  it("remembers what the check in the background found", async () => {
    publish("0.4.0");
    expect(await released("check-for-update")).toEqual({ code: 0, err: "", out: "" });
    expect(updateNotice(env, home, "0.3.1", () => expect.fail("it was just checked"))).toContain("Branchkit 0.4.0 is available");
  });
});
