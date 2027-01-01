/**
 * The line that says a newer Branchkit exists, and to an agent also that an update broke something: once a day each, on stderr.
 * The look at latest.json happens inside a command, once a day. Nothing runs in the background, and the request carries nothing
 * about the user or the project.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { changesIn, changesSince, ownChangelog } from "./changelog";
import { summaryOf } from "./output/changelog-lines";
import { plural } from "./output/text";
import { painter } from "./output/text-width";
import { cacheFolder } from "./tools-cache";
import { canBecomeProgram, fetchLatest, isManaged, isNewer, mayCheck, parseRelease, type Release } from "./update";
import { VERSION } from "./version";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** How long a finished command waits for the look that started with it. */
const PATIENCE_MS = 1000;

/** What is remembered between commands. */
interface Seen {
  /** When to ask for the newest release again. */
  lookAt: number;
  /** The versions that ran here, the last one last: that is how an update is noticed, whatever installed it. */
  ran: Array<{ since: number; version: string }>;
  /** The newest release there was. */
  release: Release | null;
  /** When who was last told what. */
  told: Record<string, number>;
}

const NOTHING: Seen = { lookAt: 0, ran: [], release: null, told: {} };

const cacheFile = (): string => join(cacheFolder(), "update.json");

function readSeen(): Seen {
  try {
    // oxlint-disable-next-line branchkit/no-json-cast -- what is in there is checked below
    const seen = { ...NOTHING, ...(JSON.parse(readFileSync(cacheFile(), "utf8")) as Partial<Seen>) };

    if (!(Array.isArray(seen.ran) && seen.told)) {
      return NOTHING;
    }

    return { ...seen, release: seen.release && parseRelease(JSON.stringify(seen.release)) };
  } catch {
    return NOTHING;
  }
}

/** Whether `news` could be kept, next to what is there. In one step: a command that runs at the same time never reads half a file. */
function remember(news: Partial<Seen>): boolean {
  const file = cacheFile();
  const next = `${file}.${process.pid}`;

  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(next, JSON.stringify({ ...readSeen(), ...news }));
    renameSync(next, file);

    return true;
  } catch {
    return false;
  }
}

/** Also false for a time that a clock was put back from. */
const isToday = (time: number, now: number): boolean => Math.abs(now - time) < DAY_MS;

/**
 * Ask for the newest release, once a day, or an hour after a time without an answer. Never fails. It is remembered first, as
 * the command can end before the answer is there, and not done where that is impossible, as in an agent's sandbox.
 */
async function look({ lookAt }: Seen): Promise<void> {
  const now = Date.now();
  // More than a day ahead: the clock was put back.
  const isDue = lookAt <= now || lookAt > now + DAY_MS;

  if (!isDue || !remember({ lookAt: now + HOUR_MS })) {
    return;
  }

  const release = await fetchLatest().catch(() => null);

  if (release) {
    remember({ lookAt: now + DAY_MS, release });
  }
}

function newerRelease(seen: Seen): Release | null {
  return seen.release && isNewer(seen.release.version, VERSION) ? seen.release : null;
}

/** The release to offer in the interactive view, which stays open long enough to wait for the look. */
export async function availableUpdate(): Promise<Release | null> {
  if (!mayCheck()) {
    return null;
  }

  await look(readSeen());

  return newerRelease(readSeen());
}

/** The version before the last update; null when that is not known. */
export function updatedFrom(): string | null {
  const before = readSeen().ran.findLast(({ version }) => version !== VERSION);

  return before && isNewer(VERSION, before.version) ? before.version : null;
}

/**
 * What coding agents set for the commands they run, first those that have an id of the session. CURSOR_TRACE_ID is not here:
 * a person's terminal in Cursor has it too.
 */
export const AGENT_VARIABLES = [
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_THREAD_ID",
  "COPILOT_AGENT_SESSION_ID",
  "OPENCODE_RUN_ID",
  "AI_AGENT",
  "ANTIGRAVITY_AGENT",
  "CLAUDECODE",
  "CODEX_SANDBOX",
  "COPILOT_CLI",
  "CURSOR_AGENT",
  "GEMINI_CLI",
  "OPENCODE",
];

/** The session of the agent that runs this command, or what tells most about it; undefined when it is not an agent. */
function agentSession(): string | undefined {
  const name = AGENT_VARIABLES.find((variable) => process.env[variable]);

  return name && `${name}=${process.env[name]}`;
}

export const runsForAgent = (): boolean => agentSession() !== undefined;

/** Keep which version runs. Returns what is remembered. */
function noteVersion(): Seen {
  const seen = readSeen();

  if (seen.ran.at(-1)?.version === VERSION) {
    return seen;
  }

  const ran = [...seen.ran.slice(-9), { since: Date.now(), version: VERSION }];

  remember({ ran });

  return { ...seen, ran };
}

/** For when a command starts: notes which version runs, and looks for a newer one meanwhile, unless the command is a `quiet` one. */
export async function startOfCommand({ interactive, quiet }: { interactive: boolean; quiet: boolean }): Promise<void> {
  if (!mayCheck()) {
    return;
  }

  const seen = noteVersion();

  if (!quiet && (interactive || agentSession() !== undefined)) {
    await look(seen);
  }
}

/** What an agent has to know after an update: it can still work from the skill of the version before. */
function brokenByUpdate({ ran }: Seen, now: number): string | null {
  // The version of a day ago, and not the one before this: a second update must not hide what the first one broke.
  const from = (ran.findLast(({ since }) => !isToday(since, now)) ?? ran[0])?.version ?? VERSION;

  if (from === VERSION) {
    return null;
  }

  const breaking = changesSince(ownChangelog(), from).flatMap((version) => version.breaking).length;

  return breaking === 0
    ? null
    : `Branchkit was updated from ${from} to ${VERSION}, with ${plural(breaking, "breaking change")}. Changes: branchkit changelog ${from} --json`;
}

/** Facts and no instructions: agents take a line that tells them what to do for one that doesn't come from their user. */
function available(seen: Seen, isAgent: boolean, color: boolean): string | null {
  const release = newerRelease(seen);

  if (release === null) {
    // Versions up to 0.2.0 can only install the file for Node.
    const text = `Branchkit ${VERSION} also comes in a version that needs no Node, with pg_dump and pg_restore in it: \`branchkit update\` installs that.`;

    return seen.release && canBecomeProgram(seen.release) ? painter(color && !isAgent)("green", text) : null;
  }

  const summary = summaryOf(changesIn(release));
  const what = summary === "" ? "." : `: ${summary}.`;

  if (isAgent) {
    return `Branchkit ${release.version} is available (this is ${VERSION})${what} Changes: branchkit update --check --json`;
  }

  return [
    painter(color)("green", `Branchkit ${release.version} is available (you have ${VERSION})${what}`),
    "See what changed: branchkit update --check",
    `Install it: ${isManaged() ? "branchkit update" : "the way you installed Branchkit"}`,
  ].join("\n");
}

/** What a command ends with; null when there is nothing to say. After one that `failed`, only what can be the reason. */
export async function endOfCommand({
  color,
  failed,
  interactive,
  looking,
}: {
  color: boolean;
  failed: boolean;
  interactive: boolean;
  looking: Promise<void>;
}): Promise<string | null> {
  const session = agentSession();

  if (!mayCheck() || !(interactive || session !== undefined)) {
    return null;
  }

  if (!failed) {
    await Promise.race([looking, sleep(PATIENCE_MS, undefined, { ref: false })]);
  }

  const seen = readSeen();
  const now = Date.now();
  const told = Object.fromEntries(Object.entries(seen.told).filter(([, at]) => isToday(at, now)));
  const isAgent = session !== undefined;

  const lines: Array<[key: string, textOf: () => string | null]> = [
    // Every session has read the skill by itself.
    [`${VERSION} ${session}`, () => (isAgent ? brokenByUpdate(seen, now) : null)],
    [isAgent ? "agent" : "person", () => (failed ? null : available(seen, isAgent, color))],
  ];

  for (const [key, textOf] of lines) {
    const text = key in told ? null : textOf();

    if (text !== null) {
      return remember({ told: { ...told, [key]: now } }) ? text : null;
    }
  }

  return null;
}
