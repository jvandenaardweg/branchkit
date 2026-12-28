/**
 * A line of text that is typed in: what is in it, what a key does to it, and how it is drawn.
 */
import { graphemes, type Paint, textWidth } from "./output/text-width";
import type { Key } from "./terminal";

/** What a text prompt holds: its value, and where in it the next character goes. */
export interface Field {
  cursor: number;
  value: string;
}

/** A text prompt after one keypress: typing and deleting at the cursor, moving it, ctrl+u to clear. */
export function editField({ cursor, value }: Field, key: Key): Field {
  if (key.ctrl && key.name === "u") {
    return { cursor: 0, value: "" };
  }

  if (key.name === "left" || key.name === "right") {
    return { cursor: Math.max(0, Math.min(value.length, cursor + (key.name === "left" ? -1 : 1))), value };
  }

  if (key.name === "home" || (key.ctrl && key.name === "a")) {
    return { cursor: 0, value };
  }

  if (key.name === "end" || (key.ctrl && key.name === "e")) {
    return { cursor: value.length, value };
  }

  if (key.name === "backspace") {
    return cursor === 0 ? { cursor, value } : { cursor: cursor - 1, value: value.slice(0, cursor - 1) + value.slice(cursor) };
  }

  if (key.name === "delete") {
    return { cursor, value: value.slice(0, cursor) + value.slice(cursor + 1) };
  }

  return !key.ctrl && key.sequence && key.sequence.length === 1 && key.sequence >= " "
    ? { cursor: cursor + 1, value: value.slice(0, cursor) + key.sequence + value.slice(cursor) }
    : { cursor, value };
}

/**
 * A text field's value in `room` columns, the one under the cursor inverted (the last cell is the cursor's
 * when it is at the end). A longer value shows the part around the cursor, with … where it goes on.
 */
export function fieldText(value: string, cursor: number, room: number, paint: Paint): string {
  const cells = graphemes(`${value} `);
  const size = Math.max(3, room);
  let offset = 0;

  const at = cells.findIndex((cell) => {
    offset += cell.length;

    return offset > cursor;
  });

  const widthOf = (from: number, to: number): number => textWidth(cells.slice(from, to).join(""));
  // The cursor is never on a cell that an ellipsis replaces: the window keeps one cell on either side of it.
  let start = 0;
  let end = cells.length;

  if (widthOf(start, end) > size) {
    while (start < at && widthOf(start, at + 2) > size) {
      start += 1;
    }

    end = Math.min(cells.length, at + 2);

    while (end < cells.length && widthOf(start, end + 1) <= size) {
      end += 1;
    }
  }

  return cells
    .slice(start, end)
    .map((cell, index, window) => {
      if (start + index === at) {
        return paint("inverse", cell);
      }

      return (index === 0 && start > 0) || (index === window.length - 1 && end < cells.length) ? "…" : cell;
    })
    .join("");
}
