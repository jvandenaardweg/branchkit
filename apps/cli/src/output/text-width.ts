/**
 * Text measured in terminal columns, not characters: CJK text and emoji take two columns
 * each, so a path counted in characters would overflow its column and wrap the line.
 */
import { styleText } from "node:util";

import textWidth from "fast-string-width";

/** The columns `text` takes; colour codes take none. */
export { textWidth };

export type Paint = (style: Parameters<typeof styleText>[0], text: string) => string;

/** Colours text, or leaves it as it is. validateStream: false — whether to colour is the caller's decision, not stdout's. */
export const painter =
  (color: boolean): Paint =>
  (style, text) =>
    color && text !== "" ? styleText(style, text, { validateStream: false }) : text;

const segmenter = new Intl.Segmenter();

/** The characters of `text` as a reader sees them: an emoji or an accented letter is one, however it is encoded. */
export const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), ({ segment }) => segment);

/** The start of `text`, as much as fits in `width` columns. Stops reading there: a stored value can be megabytes. */
export function takeStart(text: string, width: number): string {
  let room = width;

  for (const { index, segment } of segmenter.segment(text)) {
    room -= textWidth(segment);

    if (room < 0) {
      return text.slice(0, index);
    }
  }

  return text;
}

/** `text` in at most `width` columns, cut from the end: the start of a name or a value says the most. */
export const cut = (text: string, width: number): string =>
  textWidth(text) <= width ? text : `${takeStart(text, Math.max(0, width - 1))}…`;

/** The end of `text`, as much as fits in `width` columns. */
export function takeEnd(text: string, width: number): string {
  const cells = graphemes(text);
  let room = width;

  const over = cells.findLastIndex((cell) => {
    room -= textWidth(cell);

    return room < 0;
  });

  return cells.slice(over + 1).join("");
}

/** `text` with spaces after it up to `width` columns. */
export const padEnd = (text: string, width: number): string => text + " ".repeat(Math.max(0, width - textWidth(text)));

/** `rows` in aligned columns, the first row being the header. */
export function table(rows: string[][]): string {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => textWidth(row[column]))));

  return rows
    .map((row) =>
      row
        .map((cell, column) => padEnd(cell, widths[column]))
        .join("  ")
        .trimEnd()
    )
    .join("\n");
}
