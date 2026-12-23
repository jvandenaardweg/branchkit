/**
 * `branchkit feedback`: a GitHub issue with the text and versions filled in, for the user to submit there.
 * The command sends nothing itself. Issues are public, so apart from what the user typed the text holds
 * only versions: no names, paths or error messages.
 */
import { spawn } from "node:child_process";
import { arch, release, type } from "node:os";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";

import type { Globals, Io } from "./commands";
import { cut } from "./text-width";
import { VERSION } from "./version";

const NEW_ISSUE = "https://github.com/jvandenaardweg/branchkit/issues/new";
/** GitHub answers a longer link with an error, first of all for someone who still has to sign in. */
const MAX_URL = 5000;
/** Invisible in the issue when it is left in. */
const PLACEHOLDER = "<!-- Write or paste your text here -->";
const REMOVED = "[removed]";
const POSTGRES_WAIT_MS = 2000;
const OPENER_WAIT_MS = 3000;

export interface Issue {
  body: string;
  /** Empty when nothing was typed: the user writes it on GitHub. */
  title: string;
  url: string;
  /** Whether the typed text is in the link too, and not only in `body`. */
  urlHasText: boolean;
}

/** `text` without what looks like a connection string or password. A net, not a guarantee: the user reads the result first. */
export function redact(text: string): string {
  return text
    .replace(/\S+/g, (word) => (/postgres[\w+]*:\/\/|:\/\/\S*@/i.test(word) ? REMOVED : word))
    .replace(/(--password\s+|(?:password|passwd|pwd)["']?\s*[=:]\s*)(?:"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|\S+)/gi, `$1${REMOVED}`);
}

export function buildIssue(message: string, postgres: number | null): Issue {
  const title = cut(message.split("\n", 1)[0].trim(), 72);
  const versions = [
    `- Branchkit ${VERSION}`,
    `- Node ${process.versions.node}`,
    `- ${type()} ${release()} (${arch()})`,
    ...(postgres === null ? [] : [`- Postgres ${postgres}`]),
  ].join("\n");
  const bodyWith = (text: string): string => `${text}\n\n---\n${versions}`;
  const urlWith = (body: string): string => `${NEW_ISSUE}?${new URLSearchParams({ ...(title && { title }), body })}`;

  const body = bodyWith(message || PLACEHOLDER);
  const url = urlWith(body);
  const urlHasText = url.length <= MAX_URL;
  return { body, title, url: urlHasText ? url : urlWith(bodyWith(PLACEHOLDER)), urlHasText };
}

/** What opens a link here; null when there is no screen to open it on. */
export function browserOpener(platform: NodeJS.Platform, env: Record<string, string | undefined>): string[] | null {
  if (platform === "darwin") {
    return ["open"];
  }
  if (platform === "win32") {
    // By its full path: Windows looks for a bare name in the current folder first, which is the user's project.
    return [`${env.SystemRoot ?? "C:\\Windows"}\\System32\\rundll32.exe`, "url.dll,FileProtocolHandler"];
  }
  // Without a display xdg-open can start a browser in the terminal.
  return env.DISPLAY || env.WAYLAND_DISPLAY ? ["xdg-open"] : null;
}

/** Open `url` in the browser, without a shell; false when that failed. */
export function openBrowser(url: string, opener = browserOpener(process.platform, process.env)): Promise<boolean> {
  if (opener === null) {
    return Promise.resolve(false);
  }
  return new Promise((done) => {
    const child = spawn(opener[0], [...opener.slice(1), url], { detached: true, stdio: "ignore" });
    // xdg-open can stay for as long as the browser it started.
    const timer = setTimeout(() => {
      child.unref();
      done(true);
    }, OPENER_WAIT_MS);
    const settle = (opened: boolean): void => {
      clearTimeout(timer);
      done(opened);
    };
    child.on("error", () => settle(false));
    child.on("close", (code) => settle(code === 0));
  });
}

async function askMessage(): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await rl.question("Your feedback, on one line (or press Enter to write it on GitHub): ");
  } finally {
    rl.close();
  }
}

/** The major version of this project's Postgres; null without a project, or when it does not answer soon. */
async function postgresMajor(globals: Globals): Promise<number | null> {
  const read = async (): Promise<number | null> => (await (await import("./config")).readConfig(globals)).server?.version ?? null;
  return Promise.race([read().catch(() => null), sleep(POSTGRES_WAIT_MS, null, { ref: false })]);
}

/** Off a terminal and with --json it only prints: nobody is there to say yes to a browser. */
export async function runFeedback(
  globals: Globals,
  io: Io,
  words: string[],
  { ask = askMessage, open = openBrowser as (url: string) => Promise<boolean>, postgres = postgresMajor } = {}
): Promise<void> {
  const onTerminal = Boolean(io.interactive) && !globals.json;
  const major = postgres(globals);
  const typed = (words.length === 0 && onTerminal ? await ask() : words.join(" ")).trim();
  const message = redact(typed);
  const { body, title, url, urlHasText } = buildIssue(message, await major);

  if (message !== typed) {
    io.err("Left out what looks like a connection string or password. The issue is public, so check the rest of the text too.");
  }
  if (!urlHasText) {
    io.err("The text is too long for a link: paste it into the issue yourself.");
  }
  if (globals.json) {
    io.out(JSON.stringify({ body, title, url }));
    return;
  }
  io.out(`${title && `Title: ${title}\n\n`}${body}\n`);
  if (!onTerminal) {
    io.out(url);
    return;
  }
  if (!(globals.yes || (await io.confirm("This becomes a public GitHub issue once you submit it there.", "Open it in your browser?")))) {
    io.err("aborted");
    return;
  }
  if (await open(url)) {
    io.err("Opened GitHub in your browser. Nothing is sent until you submit it there.");
  } else {
    io.err("Could not open a browser. Open this link yourself:");
    io.out(url);
  }
}
