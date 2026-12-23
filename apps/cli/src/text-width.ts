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

/** How many of `cells` fit in `width` columns, from the first. */
function fitting(cells: string[], width: number): number {
  let room = width;
  const over = cells.findIndex((cell) => {
    room -= textWidth(cell);
    return room < 0;
  });
  return over === -1 ? cells.length : over;
}

/** The start of `text`, as much as fits in `width` columns. */
export function takeStart(text: string, width: number): string {
  const cells = graphemes(text);
  return cells.slice(0, fitting(cells, width)).join("");
}

/** The end of `text`, as much as fits in `width` columns. */
export function takeEnd(text: string, width: number): string {
  const cells = graphemes(text);
  return cells.slice(cells.length - fitting(cells.toReversed(), width)).join("");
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
