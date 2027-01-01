/**
 * What `prune` says about the copies that a command left unfinished when it was stopped.
 */
import { formatSize } from "@branchkit/core/format-size";

import type { Unfinished } from "../actions/unfinished";
import { escaped, plural } from "./text";

/** `2 unfinished copies`. */
export const unfinishedCount = (unfinished: unknown[]): string => plural(unfinished.length, "unfinished copy", "unfinished copies");

/** Each one with its size, under a line that says what they are. Nothing without any. */
export const unfinishedLines = (unfinished: Unfinished[]): string[] =>
  unfinished.length === 0
    ? []
    : [
        `${unfinishedCount(unfinished)}, left by a stopped command:`,
        "",
        ...unfinished.flatMap(({ name, sizeBytes }) => [
          `  ${escaped(name)}`,
          ...(sizeBytes === null ? [] : [`    ${formatSize(sizeBytes)}`]),
        ]),
      ];
