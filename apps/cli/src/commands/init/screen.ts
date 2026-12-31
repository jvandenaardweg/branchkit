/**
 * The screen `init` draws below the prompt: a list to choose from, a line to type in, and what is going on.
 */
import { codeOf, CodedError } from "@branchkit/core/errors";
import type { OnEvent } from "@branchkit/core/pg-ports";

import { editField, type Field } from "../../field";
import type { Io } from "../../io";
import { applyEvent, busyLines, failureText, startActivity } from "../../output/activity";
import { FRAME_MS } from "../../output/loading";
import { isYes } from "../../output/question";
import { clip } from "../../output/text";
import { painter } from "../../output/text-width";
import { isCancel, isEnter, processTerminal, type Terminal } from "../../terminal";
import { type Choice, choiceLines, confirmLines, inputLines } from "./init-view";

/** Draws below the shell prompt, each frame over the last one. */
export class Screen {
  private drawn = 0;
  private readonly terminal: Terminal;

  constructor(terminal: Terminal) {
    this.terminal = terminal;
  }

  get color(): boolean {
    return this.terminal.color;
  }

  get width(): number {
    return this.terminal.columns();
  }

  draw(lines: string[]): void {
    const up = this.drawn > 1 ? `\u001B[${this.drawn - 1}A` : "";

    this.terminal.write(`\r${up}\u001B[J${lines.map((line) => clip(line, this.width - 1)).join("\r\n")}`);
    this.drawn = lines.length;
  }

  /** Leave the last frame where it is; the next one starts below it. */
  keep(): void {
    this.terminal.write("\r\n");
    this.drawn = 0;
  }

  async choose<T>(title: string, notes: string[], choices: Array<Choice<T>>, initial = 0): Promise<T | null> {
    let selected = Math.max(0, initial);

    for (;;) {
      this.draw(choiceLines(title, notes, choices, selected, this.color));
      const key = await this.terminal.readKey();

      if (isEnter(key)) {
        return choices[selected].value;
      }

      if (isCancel(key) || key.name === "q") {
        return null;
      }

      if (key.name === "up" || key.name === "k") {
        selected = Math.max(0, selected - 1);
      } else if (key.name === "down" || key.name === "j") {
        selected = Math.min(choices.length - 1, selected + 1);
      }
    }
  }

  /** Ask for a yes or no; null when the user backs out. */
  async confirm(title: string, notes: string[], enterIsYes: boolean): Promise<boolean | null> {
    let field: Field = { cursor: 0, value: "" };

    for (;;) {
      this.draw(confirmLines(title, notes, field, enterIsYes, this.color, this.width));
      const key = await this.terminal.readKey();

      if (isCancel(key)) {
        return null;
      }

      if (isEnter(key)) {
        return isYes(field.value, enterIsYes);
      }

      field = editField(field, key);
    }
  }

  /** Ask for text until `check` accepts it (returns null) or the user backs out. */
  async input(title: string, initial: string, check: (value: string) => Promise<string | null> | string | null): Promise<string | null> {
    // From an env file it can hold what moves the cursor, which nobody can have typed.
    const start = initial.replaceAll(/\p{Cc}/gu, "");
    let field: Field = { cursor: start.length, value: start };
    let problem: string | null = null;

    for (;;) {
      const { cursor, value } = field;

      this.draw(inputLines(title, value, problem, this.color, this.width, cursor));
      const key = await this.terminal.readKey();

      if (isCancel(key)) {
        return null;
      }

      if (isEnter(key)) {
        this.draw(inputLines(title, value, null, this.color, this.width, cursor).slice(0, 3));
        problem = value.trim() === "" ? "Type a value, or press Esc to go back." : await check(value.trim());

        if (problem === null) {
          return value.trim();
        }
      } else {
        field = editField(field, key);
      }
    }
  }
}

/** Ask one question below the shell prompt, with the setup's chooser; null when the user backed out. */
export async function chooseInline<T>(io: Io, title: string, notes: string[], choices: Array<Choice<T>>, initial = 0): Promise<T | null> {
  const terminal = processTerminal(io, { inline: true });
  const screen = new Screen(terminal);

  terminal.enter();

  try {
    const picked = await screen.choose(title, notes, choices, initial);

    screen.keep();

    return picked;
  } finally {
    terminal.leave();
  }
}

/** Run `work` with its steps and progress on one redrawn line. Keys are not read meanwhile, so ctrl+c interrupts it. */
export async function withProgress(terminal: Terminal, title: string, work: (onEvent: OnEvent) => Promise<void>): Promise<void> {
  const activity = startActivity(title, Date.now());
  const screen = new Screen(terminal);
  const draw = (): void => screen.draw(busyLines([activity], Date.now()).map((line) => painter(terminal.color)("cyan", line)));
  const ticker = setInterval(draw, FRAME_MS);

  draw();

  try {
    await work((event) => {
      // One step, named by `title`: core's longer step label would push the progress off a narrow terminal.
      if (event.type !== "step:start") {
        applyEvent(activity, event);
      }
    });
  } catch (error) {
    throw new CodedError(failureText(error, activity).replace(/^error: /, ""), { cause: error, code: codeOf(error) });
  } finally {
    clearInterval(ticker);
    screen.draw([""]);
  }
}
