/**
 * What everything printed has in common: how an age, a path and a name from a database are written, and where a line breaks.
 */
import type { DbMeta } from "@branchkit/core/db-meta";
import type { OtherUse } from "@branchkit/node/other-clones";

import { painter, takeEnd, takeStart, textWidth } from "./text-width";

/** A path under the home directory, as a person writes it. */
export const tilde = (path: string, home: string): string =>
  path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

export function formatAge(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);

  if (Number.isNaN(minutes)) {
    return "at an unknown time";
  }

  if (minutes < 1) {
    return "just now";
  }

  if (minutes < 60) {
    return `${minutes}m ago`;
  }

  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / (24 * 60))}d ago`;
}

/** `a copy of shop_dev as of 6m ago`: what a new database has. `takenAt`: when the snapshot it is a clone of was taken, when that is known. */
export const copyOfText = (source: string, takenAt: string | null | undefined, now: number): string =>
  `a copy of ${source}${takenAt ? ` as of ${formatAge(takenAt, now)}` : ""}`;

/** Cut from the middle: a row starts with its branch and ends with the directory's own name. */
export function shorten(text: string, width: number): string {
  if (textWidth(text) <= width) {
    return text;
  }

  const tail = Math.ceil((width - 1) / 2);

  return `${takeStart(text, width - 1 - tail)}…${takeEnd(text, tail)}`;
}

/** `text` as a sentence of its own. */
export const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

export const plural = (count: number, noun: string, many = `${noun}s`): string => `${count} ${count === 1 ? noun : many}`;

const CONTROL: Record<string, string> = { "\n": String.raw`\n`, "\r": String.raw`\r`, "\t": String.raw`\t` };

/** Text from a database on one line: a value, a name or a default must not move the cursor or colour the terminal. */
export const escaped = (text: string): string =>
  text.replaceAll(/\p{Cc}/gu, (char) => CONTROL[char] ?? `\\x${char.codePointAt(0)?.toString(16).padStart(2, "0")}`);

/** The same for a message, which can have lines of its own. */
/** What to say once a description was recorded, or taken away. */
export const describedText = (dbName: string, description: string | null): string =>
  description === null ? `${dbName} has no description any more` : `described ${dbName} as "${escaped(description)}"`;

export const escapedLines = (text: string): string => text.split("\n").map(escaped).join("\n");

/** `value` as a shell takes it. */
export function quoted(value: string): string {
  if (/^[\w.:@%+=/-]+$/.test(value)) {
    return value;
  }

  // bash and zsh read what `escaped` writes only in $'…'.
  return /\p{Cc}/u.test(value)
    ? `$'${escaped(value.replaceAll(/[\\']/g, String.raw`\$&`))}'`
    : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** The same between double quotes, for text that has single ones in it. */
export const inDoubleQuotes = (text: string): string => text.replaceAll(/["$\\`]/g, String.raw`\$&`);

/** A key reads as a keycap (reverse video), its label as plain text; without colour, `[c]`. Both are as wide. */
export const keycap = (key: string, color: boolean): string => (color ? painter(color)("inverse", ` ${key} `) : `[${key}]`);

/** The keys a screen takes, each as a keycap and what it does. */
export const keyLine = (color: boolean, ...pairs: Array<readonly [key: string, label: string]>): string =>
  pairs.map(([key, label]) => `${keycap(key, color)} ${label}`).join("   ");

/** Break `text` at spaces into lines of at most `width` (a longer word gets its own line). */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];

  for (const word of text.split(/\s+/)) {
    const line = lines.at(-1);

    if (line !== undefined && textWidth(line) + 1 + textWidth(word) <= width) {
      lines[lines.length - 1] = `${line} ${word}`;
    } else {
      lines.push(word);
    }
  }

  return lines;
}

/** Cut a drawn line to `width` columns, keeping its colour codes: a wrapped line would break the redraw. */
export function clip(line: string, width: number): string {
  let room = width;
  // The colour codes are the odd parts.
  // eslint-disable-next-line no-control-regex
  const parts = line.split(/(\u001B\[[0-9;]*m)/);

  return parts
    .map((part, index) => {
      if (index % 2 === 1) {
        return part;
      }

      const shown = takeStart(part, room);

      // Once something is cut, nothing after it may fill the column a wide character left free.
      room = shown === part ? room - textWidth(part) : 0;

      return shown;
    })
    .join("");
}

/** What goes after the name of a database that `branchkit protect` keeps. */
export const lock = (isProtected: boolean): string => (isProtected ? " 🔒" : "");

/** That rows of `dbName`, which has `meta`, are nowhere else; null when the last merge into the base left none behind. */
export function leftBehindText(dbName: string, { leftBehind }: Pick<DbMeta, "leftBehind">, base: string): string | null {
  if (leftBehind === undefined) {
    return null;
  }

  const isOne = leftBehind === "1";

  return `${leftBehind} ${isOne ? "row is" : "rows are"} only in ${dbName}: the last merge into ${base} left ${isOne ? "it" : "them"} behind`;
}

/** Who in another clone still works with `dbName`, for who is about to drop it; null when nobody does. */
export function otherUseText(dbName: string, use: OtherUse | "unsure" | null, home: string): string | null {
  if (use === null) {
    return null;
  }

  return use === "unsure"
    ? `another clone of this repository may still use ${dbName}`
    : `another clone of this repository still uses ${dbName}: ${tilde(use.path, home)}${use.branch === null ? "" : ` (${use.branch})`}`;
}
