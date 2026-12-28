import { describe, expect, it } from "vitest";

import { hasOpenDialog, type HotkeyEventLike, hotkeyIndex, isEditableTarget } from "./hotkeys";

function event(overrides: Partial<HotkeyEventLike>): HotkeyEventLike {
  return { altKey: false, code: "Digit1", ctrlKey: false, metaKey: false, shiftKey: false, ...overrides };
}

describe("hotkeyIndex", () => {
  it("maps ⌘1–⌘9 to 0–8 on mac", () => {
    expect(hotkeyIndex(event({ code: "Digit1", metaKey: true }), true)).toBe(0);
    expect(hotkeyIndex(event({ code: "Digit9", metaKey: true }), true)).toBe(8);
  });

  it("maps Ctrl+digit off mac and ignores ⌘ there", () => {
    expect(hotkeyIndex(event({ code: "Digit2", ctrlKey: true }), false)).toBe(1);
    expect(hotkeyIndex(event({ code: "Digit2", metaKey: true }), false)).toBeNull();
  });

  it("requires the platform's primary modifier", () => {
    expect(hotkeyIndex(event({ code: "Digit1" }), true)).toBeNull();
    expect(hotkeyIndex(event({ code: "Digit1", ctrlKey: true }), true)).toBeNull();
  });

  it("rejects any extra modifier", () => {
    expect(hotkeyIndex(event({ code: "Digit1", metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(hotkeyIndex(event({ code: "Digit1", metaKey: true, altKey: true }), true)).toBeNull();
    expect(hotkeyIndex(event({ code: "Digit1", ctrlKey: true, metaKey: true }), true)).toBeNull();
  });

  it("ignores Digit0 and non-digit codes", () => {
    expect(hotkeyIndex(event({ code: "Digit0", metaKey: true }), true)).toBeNull();
    expect(hotkeyIndex(event({ code: "KeyA", metaKey: true }), true)).toBeNull();
    expect(hotkeyIndex(event({ code: "Numpad1", metaKey: true }), true)).toBeNull();
  });
});

describe("isEditableTarget", () => {
  it("flags form fields and contenteditable", () => {
    expect(isEditableTarget({ tagName: "INPUT" })).toBe(true);
    expect(isEditableTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" })).toBe(true);
    expect(isEditableTarget({ isContentEditable: true, tagName: "DIV" })).toBe(true);
  });

  it("passes ordinary elements and non-elements", () => {
    expect(isEditableTarget({ isContentEditable: false, tagName: "DIV" })).toBe(false);
    expect(isEditableTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(undefined)).toBe(false);
  });
});

describe("hasOpenDialog", () => {
  it("reflects whether the selector matches", () => {
    expect(hasOpenDialog({ querySelector: () => ({}) })).toBe(true);
    expect(hasOpenDialog({ querySelector: () => null })).toBe(false);
  });

  it("queries for dialog and alertdialog roles", () => {
    let seen = "";

    hasOpenDialog({
      querySelector: (selectors: string) => {
        seen = selectors;

        return null;
      },
    });

    expect(seen).toContain('[role="dialog"]');
    expect(seen).toContain('[role="alertdialog"]');
  });
});
