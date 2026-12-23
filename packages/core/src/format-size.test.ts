import { expect, it } from "vitest";

import { formatSize } from "./format-size";

const MB = 1024 * 1024;

it.each([
  [0, "0 B"],
  [7_800_000, "7.4 MB"],
  [412 * MB, "412 MB"],
  [3.7 * 1024 * MB, "3.7 GB"],
])("size %d → %s", (bytes, text) => expect(formatSize(bytes)).toBe(text));
