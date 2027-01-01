/**
 * Random env files, changed and then read by what reads them outside of Branchkit: Node's own parser, and a shell for an
 * `.envrc`. What is written has to come back as it was, and everything else has to stay.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { setEnvKey } from "@branchkit/core/env-injection";
import { createRandom, type Random } from "@branchkit/node/testing/merge-random-work";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readEnvValue } from "./env-refs";

const KEY = "DATABASE_URL";
const FILES = 80;

/** What a connection string can have in it, written as people do. */
const URLS = [
  "postgres://localhost/shop",
  "postgresql://me:p%40ss@localhost:5432/shop_dev?sslmode=disable&schema=public",
  "postgres://me:a$b@127.0.0.1/shop",
  "postgres://me:it's@[::1]:5433/shop?application_name=a%20b",
  "postgres://%2Fvar%2Frun%2Fpostgresql/shop",
  "postgres://me:back\\slash@localhost/shop",
];

/** Lines that are not ours. */
const LINES: ((n: number) => string)[] = [
  () => "",
  () => "# DATABASE_URL=postgres://localhost/old",
  (n) => `NAME_${n}=plain`,
  (n) => `NAME_${n}="with a # in it"`,
  (n) => `NAME_${n}='single $quoted'`,
  (n) => `NAME_${n}=commented # what it is`,
  (n) => `MY_DATABASE_URL_${n}=postgres://localhost/other`,
  (n) => `DATABASE_URL_${n}=postgres://localhost/other`,
  (n) => `NAME_${n}=`,
];

/** Lines that set the variable, as they can be there already. */
const OURS = [
  `${KEY}=postgres://localhost/old`,
  `${KEY}="postgres://localhost/old"`,
  `${KEY}='postgres://localhost/old' # the old one`,
  `${KEY}=`,
];

let dir = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "branchkit-env-"));
});

afterAll(() => {
  rmSync(dir, { force: true, recursive: true });
});

function randomFile(random: Random, prefix: string, end: string): string {
  const lines = Array.from({ length: random.below(6) }, (_, n) => prefix + random.pick(LINES)(n)).map((line) =>
    /^export (#|$)/.test(line) ? line.slice(prefix.length) : line
  );

  for (let i = random.below(3); i > 0; i--) {
    lines.splice(random.below(lines.length + 1), 0, prefix + random.pick(OURS));
  }

  return lines.join(end) + (random.chance(0.7) ? end : "");
}

/** Every variable of ours and of {@link LINES}, as a shell that ran the file has them. */
function shellValues(file: string): Record<string, string> {
  const env = execFileSync("sh", ["-c", '. "$1" && env -0', "sh", file], { encoding: "utf8", env: { PATH: process.env.PATH } });

  return Object.fromEntries(
    env
      .split("\0")
      .filter((line) => /^(NAME_|(MY_)?DATABASE_URL)/.test(line))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
  );
}

const KINDS = [
  { end: "\n", format: "dotenv", prefix: "", read: (file: string) => ({ ...parseEnv(readFileSync(file, "utf8")) }) },
  { end: "\r\n", format: "dotenv", prefix: "", read: (file: string) => ({ ...parseEnv(readFileSync(file, "utf8")) }) },
  { end: "\n", format: "shell", prefix: "export ", read: shellValues },
] as const;

describe.each(KINDS)("a random $format file with lines that end in $end", ({ end, format, prefix, read }) => {
  it("has what was written, and everything else as before", () => {
    const random = createRandom(1);
    const file = join(dir, "env");

    for (let i = 0; i < FILES; i++) {
      const text = randomFile(random, prefix, end);

      writeFileSync(file, text);
      const { [KEY]: _, ...others } = read(file);
      const url = random.pick(URLS);

      setEnvKey(file, KEY, url, format);
      expect(read(file), text).toEqual({ ...others, [KEY]: url });

      if (text.includes(end) && text !== end) {
        const now = readFileSync(file, "utf8");

        expect(now.replaceAll(end, "").includes("\r"), text).toBe(false);
        expect(now.split(end).length, text).toBeGreaterThanOrEqual(text.split(end).length);
      }
    }
  });

  it("means the same to Branchkit", () => {
    const random = createRandom(2);
    const file = join(dir, "env");

    for (let i = 0; i < FILES; i++) {
      const text = randomFile(random, prefix, end);

      writeFileSync(file, text);

      for (const [key, value] of Object.entries(read(file))) {
        expect(readEnvValue(file, key) ?? "", `${key} in ${text}`).toBe(value);
      }
    }
  });
});
