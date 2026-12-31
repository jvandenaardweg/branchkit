/**
 * The real `runCli()`, which with --json also holds what a command prints against what docs/json-output.md says it prints.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ERROR_CODES } from "@branchkit/core/errors";

import type { Io } from "../io";
import * as program from "../program";
import { PROGRAM, runProgram } from "./one-file";

/** The keys of an object, or of every object in a list; null where docs/json-output.md says no more. */
interface Shape {
  [key: string]: Shape | null;
}

/** `{a, b: [{c}], d: {e}}`, as docs/json-output.md writes it, on one or more lines. */
function parseShape(text: string): Shape {
  let at = 0;

  const read = (): Shape => {
    const shape: Shape = {};

    at += 1;

    while (text[at] !== "}") {
      const [, key, open] = /^[,\s]*(\w+)(?:: (\[?(?=\{)))?/.exec(text.slice(at)) ?? [];

      if (key === undefined) {
        throw new Error(`docs/json-output.md has a shape that can't be read: ${text}`);
      }

      at += (/^[,\s]*\w+(?:: \[?(?=\{))?/.exec(text.slice(at)) as RegExpExecArray)[0].length;
      shape[key] = open === undefined ? null : read();
      at += open === "[" ? 1 : 0;
    }

    at += 1;

    return shape;
  };

  return read();
}

const page = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "docs", "json-output.md"), "utf8");

/**
 * The block below the heading of a command, by its name with its arguments: `diff <table>`. One heading can name several commands,
 * and a command whose result depends on what it did has several headings: `undo` of a promote.
 */
export const documented = new Map(
  [...page.matchAll(/^#### (.+)\n\n```text\n(\{[^`]*\})\n```$/gm)].flatMap(([, names, shape]) =>
    [...names.matchAll(/`([^`]+)`( of a \w+)?/g)].map(([, name, what = ""]) => [`${name}${what}`, parseShape(shape)] as const)
  )
);

/** What the commands and options of earlier versions print, which are not on that page any more. */
const OLD_SHAPES = [
  ...["merge", "sync"].flatMap((verb) => [
    [`${verb} --undo`, documented.get("undo of a merge") as Shape] as const,
    [`${verb} --list`, parseShape("{merges: [{from, into, mergedAt, tables}]}")] as const,
  ]),
  ["promote --undo", documented.get("undo of a promote") as Shape] as const,
  ["check", parseShape("{state, database, wrong, clients, settings: [{key, file, database, branch}]}")] as const,
  ["changelog", parseShape("{from, to, changes: [{version, date, breaking, sections}]}")] as const,
];

/** Where `value` has other keys than `shape`. */
function mismatches(shape: Shape, value: unknown, path = ""): string[] {
  if (value === null) {
    return [];
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => mismatches(shape, item, `${path}[]`));
  }

  const object = value as Record<string, unknown>;

  return [
    ...Object.keys(shape).flatMap((key) => (key in object ? [] : [`${path}.${key} is missing`])),
    ...Object.keys(object).flatMap((key) => (key in shape ? [] : [`${path}.${key} is not in docs/json-output.md`])),
    ...Object.entries(shape).flatMap(([key, inner]) => (inner && key in object ? mismatches(inner, object[key], `${path}.${key}`) : [])),
  ];
}

/** The documented commands whose result was seen. */
export const seen = new Set<string>();

/** Throws when `text`, which `argv` printed, is not what docs/json-output.md says. */
function check(argv: string[], code: number, printed: string[]): void {
  const said = `${argv.join(" ")} printed ${printed.join("\n") || "nothing"}`;

  if (printed.length !== 1) {
    throw new Error(`stdout is not one JSON object: ${said}`);
  }

  const result = JSON.parse(printed[0]) as Record<string, unknown>;

  if ("error" in result) {
    const isCoded = (ERROR_CODES as readonly unknown[]).includes(result.code);

    if (Object.keys(result).join(",") !== "error,code,refused" || !isCoded || result.refused !== (code === 2) || code === 0) {
      throw new Error(`not how a failure is told, with exit ${code}: ${said}`);
    }

    return;
  }

  const words = argv.filter((word) => /^[a-z]/.test(word));

  const verb = words.includes("checkpoint")
    ? `checkpoint ${words[words.indexOf("checkpoint") + 1]}`
    : // Bare `branchkit` prints the list.
      (words.find((word) => VERBS.has(word)) ?? (words.length === 0 ? "ls" : undefined));

  const shapes = [...documented, ...OLD_SHAPES].filter(([name]) => name === verb || name.startsWith(`${verb} `));
  const wrong = shapes.map(([name, shape]) => ({ found: mismatches(shape, result), name }));

  if (shapes.length === 0 && !words.some((word) => FOR_PEOPLE.has(word))) {
    throw new Error(`docs/json-output.md does not say what this prints: ${said}`);
  }

  const fits = wrong.find(({ found }) => found.length === 0);

  if (fits) {
    seen.add(fits.name);
  } else if (shapes.length > 0) {
    throw new Error(
      `not what docs/json-output.md says: ${wrong.map(({ found, name }) => `${name}: ${found.join(", ")}`).join("; ")}. ${said}`
    );
  }
}

const VERBS = new Set([...documented, ...OLD_SHAPES].map(([name]) => name.split(" ")[0]));
/** A script has no use for what these print, so docs/json-output.md leaves it out. */
const FOR_PEOPLE = new Set(["config", "feedback", "hook"]);
/** Their stdout is not theirs, or not a result. */
const OTHER_OUTPUT = new Set(["run", "skill"]);

export async function runCli(argv: string[], io: Io): Promise<number> {
  const out: string[] = [];

  const kept: Io = {
    ...io,
    out(line) {
      out.push(line);
      io.out(line);
    },
  };

  const own = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
  // Nobody is asked anything with --json, so another process can do it. What `run` starts writes to this one's stdout.
  const built = own.includes("--json") && !own.includes("run") ? PROGRAM : null;
  const code = await (built === null ? program.runCli(argv, kept) : runProgram(built, argv, kept));

  if (own.includes("--json") && !own.some((word) => OTHER_OUTPUT.has(word))) {
    check(own, code, out);
  }

  return code;
}

/** What one invocation prints, and its exit code. Nobody says yes, unless `io` does. */
export async function invoke(argv: string[], io: Partial<Io> = {}): Promise<{ code: number; err: string; out: string }> {
  const err: string[] = [];
  const out: string[] = [];

  const code = await runCli(argv, {
    color: false,
    confirm: () => Promise.resolve(false),
    err: (line) => err.push(line),
    out: (line) => out.push(line),
    ...io,
  });

  return { code, err: err.join("\n"), out: out.join("\n") };
}
