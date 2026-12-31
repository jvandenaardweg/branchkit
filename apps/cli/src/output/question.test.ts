import { expect, it } from "vitest";

import { isYes, questionText, yesNoLines, yesNoText } from "./question";
import type { Paint } from "./text-width";

const plain: Paint = (_, text) => text;
const marked: Paint = (style, text) => `<${[style].flat().join(" ")}>${text}</>`;

it("looks the same for every question", () => {
  expect(questionText("Which one?", marked)).toBe("<bold cyan>?</> <bold>Which one?</>");
  expect(yesNoText("Sure?", marked)).toBe("<bold cyan>?</> <bold>Sure?</> <dim>[y/N]</>");
  expect(yesNoText("Sure?", plain, true)).toBe("? Sure? [Y/n]");
  expect(yesNoText("It writes.\nSure?", plain)).toBe("? It writes.\n  Sure? [y/N]");
});

it("folds on a narrow screen, and keeps the hint", () => {
  expect(yesNoLines("Sure?", 80, marked)).toEqual(["<bold cyan>?</> <bold>Sure? </><dim>[y/N]</>"]);
  expect(yesNoLines("Drop all of it?", 14, plain)).toEqual(["? Drop all of", "  it? [y/N]"]);
  expect(yesNoLines("Drop it?", 10, plain, true)).toEqual(["? Drop it?", "  [Y/n]"]);
});

it("takes only a yes for a yes", () => {
  expect(["y", " YES ", "", "n", "yeah"].map((typed) => isYes(typed))).toEqual([true, true, false, false, false]);
  expect(["y", "", "n"].map((typed) => isYes(typed, true))).toEqual([true, true, false]);
});
