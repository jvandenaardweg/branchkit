/**
 * `branchkit feedback`: a GitHub issue with the text and versions filled in, for the user to submit there.
 * The command sends nothing itself. Users can put anything in their text, an error message included. The
 * command adds only versions and the kind of system to it: issues are public, and names or paths could be private.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

import { RefusalError } from "@branchkit/core/errors";

import type { Globals, Io } from "../io";
import { questionText } from "../output/question";
import { cut, painter } from "../output/text-width";
import { systemName, VERSION } from "../version";
import { readConfig } from "./config";

const NEW_ISSUE = "https://github.com/jvandenaardweg/branchkit/issues/new";
/** For someone who still has to sign in, GitHub puts the link, encoded once more, in that of its sign-in page, and drops it when that gets too long. */
const MAX_ENCODED_URL = 7000;
/** Invisible in the issue when it is left in. */
const PLACEHOLDER = "<!-- Write or paste your text here -->";

/** A connection string, `user:password@host`, or a password with its name before it. A net, not a guarantee: the user reads the text too. */
const SECRET =
  /postgres[\w+]*:\/\/\w|:\/\/[^/\s]*@|:(?!\/\/)[^\s@]+@|(?:password|passwd|pwd|pass)["']?\s*=\s*\S|(?:password|passwd|pwd)["']?\s*:\s*\S|--password\s+\S/i;

/** Lines of one paste follow each other faster than this. */
const PASTE_GAP_MS = 100;
const POSTGRES_WAIT_MS = 2000;
const OPENER_WAIT_MS = 3000;

interface Issue {
  body: string;
  /** Empty when nothing was typed: the user writes it on GitHub. */
  title: string;
  url: string;
  /** Whether the typed text is in the link too, and not only in `body`. */
  urlHasText: boolean;
}

export const holdsSecret = (text: string): boolean => SECRET.test(text);

export function buildIssue(message: string, postgres: number | null): Issue {
  const title = cut(message.split("\n", 1)[0].trim(), 72);

  const versions = [
    `- Branchkit ${VERSION}`,
    // The one-file builds run on Bun, which says to be a Node too.
    process.versions.bun ? `- Bun ${process.versions.bun}` : `- Node ${process.versions.node}`,
    `- ${systemName()}`,
    ...(postgres === null ? [] : [`- Postgres ${postgres}`]),
  ].join("\n");

  const bodyWith = (text: string): string => `${text}\n\n---\n${versions}`;
  const urlWith = (body: string): string => `${NEW_ISSUE}?${new URLSearchParams({ ...(title && { title }), body })}`;

  const body = bodyWith(message || PLACEHOLDER);
  const url = urlWith(body);
  const urlHasText = encodeURIComponent(url).length <= MAX_ENCODED_URL;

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
export async function openBrowser(url: string, opener = browserOpener(process.platform, process.env)): Promise<boolean> {
  if (opener === null) {
    return false;
  }

  const child = spawn(opener[0], [...opener.slice(1), url], { detached: true, stdio: "ignore" });

  const closed = once(child, "close").then(
    ([code]) => code === 0,
    () => false
  );

  // xdg-open can stay for as long as the browser it started.
  return Promise.race([closed, sleep(OPENER_WAIT_MS, true, { ref: false })]).finally(() => child.unref());
}

async function askMessage(color: boolean): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  // The first line answers the question. The rest of a paste comes after it, and would answer the next one.
  const rest: string[] = [];

  rl.on("line", (line) => rest.push(line));

  try {
    process.stderr.write("\n");
    const first = await rl.question(`${questionText("Your feedback (or press Enter to write it on GitHub):", painter(color))} `);
    let seen: number;

    do {
      seen = rest.length;
      await sleep(PASTE_GAP_MS);
    } while (rest.length > seen);

    return [first, ...rest, rl.line].join("\n");
  } finally {
    rl.close();
  }
}

/** The major version of this project's Postgres; null without a project, or when it does not answer soon. */
function postgresMajor(globals: Globals): Promise<number | null> {
  const major = readConfig(globals)
    .then(({ server }) => server?.version ?? null)
    .catch(() => null);

  return Promise.race([major, sleep(POSTGRES_WAIT_MS, null, { ref: false })]);
}

/** Off a terminal and with --json it only prints: nobody is there to say yes to a browser. */
export async function runFeedback(
  globals: Globals,
  io: Io,
  given?: string,
  { ask = askMessage, open = openBrowser, postgres = postgresMajor } = {}
): Promise<void> {
  const major = postgres(globals);
  const typed = given ?? (io.interactive ? await ask(io.color) : "");

  // Without control characters, which can hide text on a terminal: what is shown has to be what goes in the issue.
  const message = stripVTControlCharacters(typed)
    .replace(/(?![\n\t])\p{Cc}/gu, "")
    .trim();

  if (holdsSecret(message)) {
    throw new RefusalError(
      "that looks like it holds a connection string or password, and the issue is public — take it out and run this again, or run `branchkit feedback` without a text to write it on GitHub",
      { code: "SECRET_IN_TEXT" }
    );
  }

  const { body, title, url, urlHasText } = buildIssue(message, await major);

  if (!urlHasText) {
    io.err("The text is too long for a link: paste it into the issue yourself.");
  }

  if (globals.json) {
    io.out(JSON.stringify({ body, title, url }));

    return;
  }

  io.out(`${title && `Title: ${title}\n\n`}${body}\n`);

  if (!io.interactive) {
    io.out(url);

    return;
  }

  if (!(globals.yes || (await io.confirm("This becomes a public GitHub issue once you submit it there.", "Open it in your browser?")))) {
    io.err("aborted");

    return;
  }

  if (await open(url)) {
    io.err("Opened GitHub in your browser. There is no issue until you submit it there.");
  } else {
    io.err("Could not open a browser. Open this link yourself:");
    io.out(url);
  }
}
