/**
 * What a question looks like, wherever the CLI asks one: a `?` in color, the question in bold, and for a yes or no what Enter does,
 * e.g. `? This DROPS 2 databases. Continue? [y/N]`. Every question goes through here, so that they stay the same.
 */
import { wrap } from "./text";
import type { Paint } from "./text-width";

const mark = (paint: Paint): string => paint(["bold", "cyan"], "?");

/** One that is answered with what is typed after it, or with a choice below it. */
export const questionText = (question: string, paint: Paint): string =>
  `${mark(paint)} ${paint("bold", question.replaceAll("\n", "\n  "))}`;

const hintOf = (enterIsYes: boolean): string => (enterIsYes ? "[Y/n]" : "[y/N]");

/** One that is answered with yes or no. */
export const yesNoText = (question: string, paint: Paint, enterIsYes = false): string =>
  `${questionText(question, paint)} ${paint("dim", hintOf(enterIsYes))}`;

/** The same in lines of at most `width`, for a screen that would cut it. */
export function yesNoLines(question: string, width: number, paint: Paint, enterIsYes = false): string[] {
  const hint = hintOf(enterIsYes);
  const lines = wrap(`${question} ${hint}`, width - 2);
  const last = (lines.pop() as string).slice(0, -hint.length);
  const styled = [...lines.map((line) => paint("bold", line)), `${paint("bold", last)}${paint("dim", hint)}`];

  return styled.map((line, index) => `${index === 0 ? mark(paint) : " "} ${line}`);
}

/** Whether the answer `typed` is a yes. Anything that is not clear is a no. */
export const isYes = (typed: string, enterIsYes = false): boolean => /^y(es)?$/i.test(typed.trim()) || (enterIsYes && typed.trim() === "");
