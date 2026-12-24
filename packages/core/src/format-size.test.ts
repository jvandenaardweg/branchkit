import { expect, it } from "vitest";

import { formatSize } from "./format-size";

const MB = 1024 * 1024;

it.each([
  [0, "0 B"],
  [1, "1 B"],
  [1023, "1023 B"],
  [1024, "1.0 KB"],
  [99.9 * 1024, "99.9 KB"],
  [100 * 1024, "100 KB"],
  [7_800_000, "7.4 MB"],
  [412 * MB, "412 MB"],
  [3.7 * 1024 * MB, "3.7 GB"],
  [5 * MB * MB, "5.0 TB"],
  [5000 * MB * MB, "5000 TB"],
])("size %d → %s", (bytes, text) => expect(formatSize(bytes)).toBe(text));
