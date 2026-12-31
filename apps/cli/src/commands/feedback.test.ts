import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { describe, expect, it, vi } from "vitest";

import type { Globals } from "../io";
import { defaultIo, runCli } from "../program";
import { fakeTty } from "../testing/fake-tty";
import { browserOpener, buildIssue, holdsSecret, openBrowser, runFeedback } from "./feedback";

const globals: Globals = { json: false, yes: false };

/** Run the command with everything outside it faked; `asked` are the confirmations it showed. */
async function feedback(
  message: string | undefined,
  opts: { answer?: string; flags?: Partial<Globals>; opens?: boolean; tty?: boolean; yes?: boolean }
) {
  const asked: string[] = [];
  const err: string[] = [];
  const out: string[] = [];
  const open = vi.fn(async (_url: string) => opts.opens ?? true);
  const ask = vi.fn(async () => opts.answer ?? "");

  const io = {
    color: false,
    confirm: async (prompt: string, question?: string) => {
      asked.push(`${out.join("\n")}\n${prompt} ${question}`);

      return opts.yes ?? false;
    },
    err: (line: string) => err.push(line),
    interactive: opts.tty ?? false,
    out: (line: string) => out.push(line),
  };

  await runFeedback({ ...globals, ...opts.flags }, io, message, { ask, open, postgres: async () => 16 });

  return { ask, asked, err: err.join("\n"), open, out: out.join("\n") };
}

const params = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe("holdsSecret", () => {
  it.each([
    "fails on postgres://localhost:5432/shop today",
    "fails on postgresql+asyncpg://localhost/shop",
    "DATABASE_URL='postgresql://me:it's@localhost/shop'",
    "prisma+postgres://localhost/?api_key=abc",
    "postgres://me:my pass@localhost/shop",
    "redis://:s3cret@cache",
    "mysql://me:a/b@localhost/shop",
    "https://s3cret@example.com/repo.git",
    "me:s3cret@localhost:5432/shop",
    "host=localhost password=s3cret",
    "DB_PASS=s3cret",
    "host=localhost password = s3cret",
    "pwd:s3cret",
    "'passwd' :  's3cret'",
    "password => 's3cret'",
    '{"password": "s3cret"}',
    "tool --password s3cret",
    "tool --password   s3cret",
  ])("finds it in %s", (text) => {
    expect(holdsSecret(text)).toBe(true);
  });

  it.each([
    "the password prompt hangs, see https://www.postgresql.org/docs or mail me@example.com",
    "new refuses postgres:// links",
    "fails with https://www.npmjs.com/package/@prisma/client and npm:@prisma/client",
    "http://localhost:3000 stays on the base: 3 of the tests pass",
  ])("leaves %s", (text) => {
    expect(holdsSecret(text)).toBe(false);
  });
});

describe("buildIssue", () => {
  it("holds what was typed and the versions, and nothing else", () => {
    const { body, title } = buildIssue("diff is slow\non a big table", 16);

    expect(title).toBe("diff is slow");

    expect(body).toMatch(
      /^diff is slow\non a big table\n\n---\n- Branchkit dev\n- Node \d+\.\d+\.\d+\S*\n- (macOS|Linux) [\d.]+, \w+\n- Postgres 16$/
    );
  });

  it("says Bun in a one-file build, which runs on it and calls itself a Node too", () => {
    const own = Object.getOwnPropertyDescriptor(process, "versions") as PropertyDescriptor;

    Object.defineProperty(process, "versions", { ...own, value: { ...process.versions, bun: "1.3.0" } });

    try {
      expect(buildIssue("x", null).body).toMatch(/- Branchkit dev\n- Bun 1\.3\.0\n- (macOS|Linux) [\d.]+, \w+$/);
    } finally {
      Object.defineProperty(process, "versions", own);
    }
  });

  it("puts exactly the shown title and body in the link", () => {
    const text = 'it\'s $(broken) & `odd` 100% #1 + "é" 🐘\n;rm';
    const { body, title, url, urlHasText } = buildIssue(text, 16);

    expect(url).toMatch(/^https:\/\/github\.com\/jvandenaardweg\/branchkit\/issues\/new\?[\w.%+*&=-]+$/);
    expect(params(url)).toEqual({ body, title });
    expect(urlHasText).toBe(true);
  });

  it("cuts a long first line for the title only", () => {
    const { body, title } = buildIssue("word ".repeat(40).trim(), null);

    expect(title).toHaveLength(72);
    expect(title.endsWith("…")).toBe(true);
    expect(body).toContain("word ".repeat(40).trim());
  });

  // GitHub's sign-in page holds the link encoded once more, and loses it above some 7,400 characters.
  it("keeps a text that is too long out of the link, not out of the body", () => {
    expect(buildIssue("a".repeat(6000), 16).urlHasText).toBe(true);
    // Up to and with the longest that fits.
    const fits = (length: number): boolean => buildIssue(`a\n${"b".repeat(length)}`, 16).urlHasText;
    const longest = 7000 - encodeURIComponent(buildIssue("a\n", 16).url).length;

    expect([fits(longest), fits(longest + 1)]).toEqual([true, false]);
    expect(buildIssue("д".repeat(750), 16).urlHasText).toBe(false);

    const { body, url, urlHasText } = buildIssue("🐘".repeat(600), 16);

    expect(urlHasText).toBe(false);
    expect(encodeURIComponent(url).length).toBeLessThan(7000);
    expect(params(url).body).toMatch(/^<!-- Write or paste your text here -->\n\n---\n- Branchkit/);
    expect(body).toContain("🐘".repeat(600));
  });
});

describe("runFeedback on a terminal", () => {
  it("shows the whole text, asks, then opens the link", async () => {
    const { asked, open, out } = await feedback("diff is slow", { tty: true, yes: true });
    const { body, title, url } = buildIssue("diff is slow", 16);

    expect(asked).toEqual([
      `Title: ${title}\n\n${body}\n\nThis becomes a public GitHub issue once you submit it there. Open it in your browser?`,
    ]);

    expect(open).toHaveBeenCalledExactlyOnceWith(url);
    expect(out).not.toContain("https://");
  });

  it("opens nothing on a no", async () => {
    const { err, open } = await feedback("x", { tty: true, yes: false });

    expect(open).not.toHaveBeenCalled();
    expect(err).toBe("aborted");
  });

  it("prints the link when no browser opens", async () => {
    const { err, out } = await feedback("x", { opens: false, tty: true, yes: true });

    expect(err).toContain("Could not open a browser");
    expect(out).toContain(buildIssue("x", 16).url);
  });

  it("asks for the text when none was given; an empty answer leaves it to GitHub", async () => {
    const typed = await feedback(undefined, { answer: " add a flag\nto new\n", tty: true, yes: true });

    expect(typed.open).toHaveBeenCalledExactlyOnceWith(buildIssue("add a flag\nto new", 16).url);

    const empty = await feedback(undefined, { answer: "", tty: true, yes: true });

    expect(params(empty.open.mock.calls[0][0])).toEqual({ body: expect.stringContaining("Write or paste your text here") });
  });

  it("drops control characters, which could hide text from the user", async () => {
    const { open, out } = await feedback("a\u001B[8m hid\rden\tb", { tty: true, yes: true });

    expect(out).toContain("a hidden\tb");
    expect(open).toHaveBeenCalledExactlyOnceWith(buildIssue("a hidden\tb", 16).url);
  });

  it("asks nothing with --yes", async () => {
    const { asked, open } = await feedback("x", { flags: { yes: true }, tty: true });

    expect(asked).toEqual([]);
    expect(open).toHaveBeenCalledOnce();
  });
});

it("takes a paste of several lines as one text, none of which answers the next question", async () => {
  const tty = fakeTty();

  try {
    const [open, out] = [vi.fn(async () => true), vi.fn()];
    const io = { ...defaultIo(), out };
    const done = runFeedback({ json: false, yes: false }, io, undefined, { open, postgres: async () => 16 });

    await vi.waitFor(() =>
      expect(stripVTControlCharacters(tty.written())).toContain("? Your feedback (or press Enter to write it on GitHub): ")
    );

    tty.type("diff is slow\ryes\ron big tables");
    await vi.waitFor(() => expect(stripVTControlCharacters(tty.written())).toContain("Open it in your browser? [y/N] "));
    expect(open).not.toHaveBeenCalled();
    tty.type("y\r");
    await done;
    expect(open).toHaveBeenCalledExactlyOnceWith(buildIssue("diff is slow\nyes\non big tables", 16).url);
  } finally {
    tty.restore();
  }
});

describe("runFeedback without a terminal", () => {
  it("prints the text and the link, and neither asks nor opens anything", async () => {
    for (const message of ["x", undefined]) {
      const { ask, asked, open, out } = await feedback(message, { flags: { yes: true } });
      const { body, url } = buildIssue(message ?? "", 16);

      expect(out).toContain(body);
      expect(out.split("\n").at(-1)).toBe(url);
      expect([ask.mock.calls, asked, open.mock.calls]).toEqual([[], [], []]);
    }
  });

  it("says when the text did not fit in the link", async () => {
    expect((await feedback("🐘".repeat(600), {})).err).toContain("too long for a link");
  });

  it("prints one object with --json, also on a terminal", async () => {
    const { asked, open, out } = await feedback("x", { flags: { json: true }, tty: true });
    const { body, title, url } = buildIssue("x", 16);

    expect(JSON.parse(out)).toEqual({ body, title, url });
    expect([asked, open.mock.calls]).toEqual([[], []]);
  });
});

describe("branchkit feedback", () => {
  /** Run it outside a project, off a terminal. */
  async function cli(...argv: string[]): Promise<{ code: number; err: string; out: string }> {
    const err: string[] = [];
    const out: string[] = [];

    const io = {
      color: false,
      confirm: async () => false,
      err: (line: string) => err.push(line),
      out: (line: string) => out.push(line),
    };

    const code = await runCli(["--worktree", "/nowhere", "feedback", ...argv], io);

    return { code, err: err.join("\n"), out: out.join("\n") };
  }

  it("works outside a project, without the reason in the text", async () => {
    const { code, err, out } = await cli("no project");

    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toMatch(/^Title: no project\n\nno project\n\n---\n- Branchkit dev\n- Node .+\n- .+\n\nhttps:.+$/);
  });

  it("leaves Postgres out in a project without a connection string", async () => {
    const repo = mkdtempSync(join(tmpdir(), "branchkit-feedback-"));

    vi.stubEnv("DATABASE_URL", "");

    try {
      execFileSync("git", ["init", "-q", repo]);
      const { code, err, out } = await cli("no server", "--json", "--worktree", repo);

      expect({ code, err }).toEqual({ code: 0, err: "" });
      expect(JSON.parse(out).body).toMatch(/^no server\n\n---\n- Branchkit dev\n- Node .+\n- .+$/);
    } finally {
      vi.unstubAllEnvs();
      rmSync(repo, { force: true, recursive: true });
    }
  });

  it("refuses a text with a secret, and does not repeat it", async () => {
    const { code, err, out } = await cli("postgres://me:s3cret@localhost/shop fails");

    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toContain("looks like it holds a connection string or password");
    expect(err).not.toContain("s3cret");
  });

  it("refuses an unquoted text: a flag in it would be taken as branchkit's own", async () => {
    expect(await cli("add", "a", "--yes", "flag")).toMatchObject({ code: 2, out: "" });
  });
});

describe("opening the browser", () => {
  it("picks the system's own opener, and none without a display", () => {
    expect(browserOpener("darwin", {})).toEqual(["open"]);
    expect(browserOpener("win32", { SystemRoot: "D:\\Win" })).toEqual(["D:\\Win\\System32\\rundll32.exe", "url.dll,FileProtocolHandler"]);
    expect(browserOpener("win32", {})?.[0]).toBe("C:\\Windows\\System32\\rundll32.exe");
    expect(browserOpener("linux", { DISPLAY: ":0" })).toEqual(["xdg-open"]);
    expect(browserOpener("linux", { WAYLAND_DISPLAY: "wayland-0" })).toEqual(["xdg-open"]);
    expect(browserOpener("linux", {})).toBeNull();
  });

  it("passes the link as one argument, and reports a failure", async () => {
    const url = "https://example.com/?a=$(exit 3)&b=1;exit 4";
    const node = (script: string): string[] => [process.execPath, "-e", script, "--"];

    expect(
      await openBrowser(url, node(`process.exit(process.argv[1] === ${JSON.stringify(url)} && process.argv.length === 2 ? 0 : 1)`))
    ).toBe(true);

    expect(await openBrowser(url, node("process.exit(1)"))).toBe(false);
    expect(await openBrowser(url, ["branchkit-no-such-opener"])).toBe(false);
    expect(await openBrowser(url, null)).toBe(false);
  });

  it("waits three seconds at most for an opener that stays for as long as the browser", async () => {
    const from = performance.now();

    expect(await openBrowser("https://example.com", [process.execPath, "-e", "setTimeout(() => {}, 4500)", "--"])).toBe(true);
    expect(performance.now() - from).toBeLessThan(4000);
  });
});
