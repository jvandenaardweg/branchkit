import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { Globals } from "./commands";
import { browserOpener, buildIssue, openBrowser, redact, runFeedback } from "./feedback";
import { runCli } from "./program";

const globals: Globals = { json: false, yes: false };

/** Run the command with everything outside it faked; `asked` are the confirmations it showed. */
async function feedback(
  words: string[],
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
  await runFeedback({ ...globals, ...opts.flags }, io, words, { ask, open, postgres: async () => 16 });
  return { ask, asked, err: err.join("\n"), open, out: out.join("\n") };
}

const params = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe("redact", () => {
  it.each([
    ["fails on postgres://me:s3cret@localhost:5432/shop today", "fails on [removed] today"],
    ["DATABASE_URL='postgresql://me:it's@localhost/shop'", "[removed]"],
    ["prisma+postgres://localhost/?api_key=abc", "[removed]"],
    ["redis://:s3cret@cache", "[removed]"],
    ["host=localhost password=s3cret", "host=localhost password=[removed]"],
    ["mysql://me:a/b@localhost/shop", "[removed]"],
    [String.raw`password="a\"b c" next`, "password=[removed] next"],
    ["password='never closed\nnext line", "password=[removed]\nnext line"],
    ["tool --password s3cret now", "tool --password [removed] now"],
    ["PGPASSWORD='my s3cret' psql", "PGPASSWORD=[removed] psql"],
    ['{"password": "s3cret"}', '{"password": [removed]}'],
  ])("%s", (typed, expected) => {
    expect(redact(typed)).toBe(expected);
  });

  it("leaves other text and links as they are", () => {
    const text = "the password prompt hangs,\n  see https://www.postgresql.org/docs and me@example.com";
    expect(redact(text)).toBe(text);
  });
});

describe("buildIssue", () => {
  it("holds what was typed and the versions, and nothing else", () => {
    const { body, title } = buildIssue("diff is slow\non a big table", 16);

    expect(title).toBe("diff is slow");
    expect(body).toMatch(
      /^diff is slow\non a big table\n\n---\n- Branchkit dev\n- Node \d+\.\d+\.\d+\S*\n- \w+ \S+ \(\w+\)\n- Postgres 16$/
    );
  });

  it("leaves Postgres out when its version is unknown", () => {
    expect(buildIssue("x", null).body).not.toContain("Postgres");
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

  it("keeps a text that is too long out of the link, not out of the body", () => {
    const { body, url, urlHasText } = buildIssue("🐘".repeat(600), 16);

    expect(urlHasText).toBe(false);
    expect(url.length).toBeLessThan(5000);
    expect(params(url).body).toMatch(/^<!-- Write or paste your text here -->\n\n---\n- Branchkit/);
    expect(body).toContain("🐘".repeat(600));
  });
});

describe("runFeedback on a terminal", () => {
  it("shows the whole text, asks, then opens the link", async () => {
    const { asked, open, out } = await feedback(["diff", "is slow"], { tty: true, yes: true });
    const { body, title, url } = buildIssue("diff is slow", 16);

    expect(asked).toEqual([
      `Title: ${title}\n\n${body}\n\nThis becomes a public GitHub issue once you submit it there. Open it in your browser?`,
    ]);
    expect(open).toHaveBeenCalledExactlyOnceWith(url);
    expect(out).not.toContain("https://");
  });

  it("opens nothing on a no", async () => {
    const { err, open } = await feedback(["x"], { tty: true, yes: false });

    expect(open).not.toHaveBeenCalled();
    expect(err).toBe("aborted");
  });

  it("prints the link when no browser opens", async () => {
    const { err, out } = await feedback(["x"], { opens: false, tty: true, yes: true });

    expect(err).toContain("Could not open a browser");
    expect(out).toContain(buildIssue("x", 16).url);
  });

  it("asks for the text when none was given; an empty answer leaves it to GitHub", async () => {
    const typed = await feedback([], { answer: " add a flag ", tty: true, yes: true });
    expect(typed.open).toHaveBeenCalledExactlyOnceWith(buildIssue("add a flag", 16).url);

    const empty = await feedback([], { answer: "", tty: true, yes: true });
    expect(params(empty.open.mock.calls[0][0])).toEqual({ body: expect.stringContaining("Write or paste your text here") });
  });

  it("removes a connection string everywhere, and says so", async () => {
    const { err, open, out } = await feedback(["postgres://me:s3cret@localhost/shop", "fails"], { tty: true, yes: true });

    expect(err).toContain("Left out what looks like a connection string or password");
    expect(out + open.mock.calls[0][0]).not.toMatch(/s3cret|localhost|shop/);
  });

  it("asks nothing with --yes", async () => {
    const { asked, open } = await feedback(["x"], { flags: { yes: true }, tty: true });

    expect(asked).toEqual([]);
    expect(open).toHaveBeenCalledOnce();
  });
});

describe("runFeedback without a terminal", () => {
  it("prints the text and the link, and neither asks nor opens anything", async () => {
    for (const words of [["x"], []]) {
      const { ask, asked, open, out } = await feedback(words, { flags: { yes: true } });
      const { body, url } = buildIssue(words.join(" "), 16);

      expect(out).toContain(body);
      expect(out.split("\n").at(-1)).toBe(url);
      expect([ask.mock.calls, asked, open.mock.calls]).toEqual([[], [], []]);
    }
  });

  it("says when the text did not fit in the link", async () => {
    expect((await feedback(["🐘".repeat(600)], {})).err).toContain("too long for a link");
  });

  it("prints one object with --json, also on a terminal", async () => {
    const { asked, open, out } = await feedback(["x"], { flags: { json: true }, tty: true });
    const { body, title, url } = buildIssue("x", 16);

    expect(JSON.parse(out)).toEqual({ body, title, url });
    expect([asked, open.mock.calls]).toEqual([[], []]);
  });

  it("works outside a project, without the reason in the text", async () => {
    const dir = mkdtempSync(join(tmpdir(), "branchkit-feedback-"));
    const out: string[] = [];
    try {
      const io = { color: false, confirm: async () => false, err: () => undefined, out: (line: string) => out.push(line) };
      expect(await runCli(["--worktree", dir, "feedback", "no", "project"], io)).toBe(0);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
    expect(out[0]).toMatch(/^Title: no project\n\nno project\n\n---\n- Branchkit dev\n- Node .+\n- .+\)\n$/);
  });
});

describe("opening the browser", () => {
  it("picks the system's own opener, and none without a display", () => {
    expect(browserOpener("darwin", {})).toEqual(["open"]);
    expect(browserOpener("win32", { SystemRoot: "D:\\Win" })).toEqual(["D:\\Win\\System32\\rundll32.exe", "url.dll,FileProtocolHandler"]);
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
});
