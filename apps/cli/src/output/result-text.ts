/** The colors of what a command says itself: what it did, and what is wrong. A table, a tree and a question have their own. */
import type { Paint } from "./text-width";

/** What a command did, as the first word of what it prints. With the space, as a branch can be called `saved-searches`. */
const DID = /^(?:created|described|dropped|merged|promoted|protected|reset|restored|saved|synced|unprotected)(?= )/;

/**
 * The result of a command: the word for what it did is green, and what is right below that, starting more to the right, is quieter. Any
 * other result stays as it is.
 */
export function resultText(text: string, paint: Paint): string {
  const [did] = text.match(DID) ?? [];

  if (did === undefined) {
    return text;
  }

  const [first, ...rest] = text.slice(did.length).split("\n");
  const other = rest.findIndex((line) => !line.startsWith("  "));
  const details = other === -1 ? rest.length : other;

  return [`${paint("green", did)}${first}`, ...rest.map((line, i) => (i < details ? paint("dim", line) : line))].join("\n");
}

/** A line about how it goes: what kind of message it is stands out, and the message itself is as bright as any text. */
export const messageText = (text: string, paint: Paint): string =>
  text.replaceAll(/^(?:(error:)|warning:|note:)/gm, (kind, error?: string) => paint(error ? "red" : "yellow", kind));
