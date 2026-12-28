import { describe, expect, it } from "vitest";

import { editField, type Field, fieldText } from "./field";
import { graphemes, painter, textWidth } from "./output/text-width";
import type { Key } from "./terminal";

describe("editField", () => {
  const press = (field: Field, ...pressed: Key[]): Field => pressed.reduce(editField, field);
  const char = (sequence: string): Key => ({ name: sequence, sequence });

  it("types and deletes where the cursor is", () => {
    const moved = press({ cursor: 4, value: "shpo" }, { name: "left" }, { name: "left" });

    expect(moved).toEqual({ cursor: 2, value: "shpo" });
    expect(press(moved, { name: "delete" }, { name: "right" }, char("p"))).toEqual({ cursor: 4, value: "shop" });
    expect(press(moved, { name: "backspace" }, char("H"))).toEqual({ cursor: 2, value: "sHpo" });
  });

  it("jumps to either end, stops at them, and clears on ctrl+u", () => {
    const field = { cursor: 2, value: "shop" };

    expect(press(field, { name: "home" }, { name: "left" }, { name: "backspace" })).toEqual({ cursor: 0, value: "shop" });
    expect(press(field, { ctrl: true, name: "e" }, { name: "right" }, { name: "delete" })).toEqual({ cursor: 4, value: "shop" });
    expect(press(field, { ctrl: true, name: "a" })).toEqual({ cursor: 0, value: "shop" });
    expect(press(field, { ctrl: true, name: "u" })).toEqual({ cursor: 0, value: "" });
    // An arrow's escape sequence, or any other control key, types nothing.
    expect(press(field, { name: "up", sequence: "\u001B[A" }, { ctrl: true, name: "x", sequence: "\u0018" })).toEqual(field);
  });
});

describe("a text field with wide characters", () => {
  const FAMILY = "👨‍👩‍👧";
  const plain = painter(false);
  /** Marks the cursor, so it can be found in what is drawn. */
  const marked = (style: unknown, text: string): string => (style === "inverse" ? `[${text}]` : text);
  const value = `~/データベース/🚀/${FAMILY}/feature`;

  it("never takes more than its room and always shows the cursor's character", () => {
    let cursor = 0;

    for (const cell of [...graphemes(value), " "]) {
      for (const room of [6, 10, 17, 80]) {
        expect(textWidth(fieldText(value, cursor, room, plain))).toBeLessThanOrEqual(room);
        expect(fieldText(value, cursor, room, marked)).toContain(`[${cell}]`);
      }

      cursor += cell.length;
    }
  });
});
