/** The pages in docs/, which the website shows too, against the program. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Command } from "commander";
import { expect, it } from "vitest";

import { buildProgram, defaultIo } from "./program";

const folder = join(import.meta.dirname, "..", "..", "..", "docs");
const pages = readdirSync(folder).filter((file) => file.endsWith(".md"));
const read = (file: string) => readFileSync(join(folder, file), "utf8");
const program = buildProgram(defaultIo());
const optionsOf = (command: Command) => command.options.flatMap(({ long, short }) => [long, short]).filter(Boolean);

/** Without the ones that only a git hook runs. */
const visible = (command: Command) => command.createHelp().visibleCommands(command);

/** Every `branchkit …` in the text and in the blocks of commands. What a terminal prints is not a command. */
function commandsIn(text: string): string[] {
  const blocks = [...text.matchAll(/^```bash\n(.*?)^```/gms)].map(([, block]) => block);
  const prose = text.replaceAll(/^```.*?^```/gms, "");

  return [
    ...blocks.flatMap((block) => [...block.matchAll(/(?:^|&& |\()branchkit ([a-z-][^\n&)]*)/gm)]),
    ...prose.matchAll(/`branchkit ([a-z-][^`]*)`/g),
  ].map(([, words]) => words);
}

/** What is wrong with it, or nothing. */
function wrongWith(words: string): string[] {
  // What follows `run`, or stands between quotes, is somebody else's.
  const [name, ...rest] = words
    .replaceAll(/"[^"]*"/g, "text")
    .replace(/^(run) .*/, "$1")
    .split(/\s+/);

  const verb = name.startsWith("-") ? program : program.commands.find((command) => [command.name(), ...command.aliases()].includes(name));

  if (!verb) {
    return name === "help" ? [] : [`${words}: there is no ${name}`];
  }

  const [sub] = rest;
  const named = verb === program || !sub || !/^[a-z]/.test(sub) ? undefined : verb.commands.find((command) => command.name() === sub);

  if (verb !== program && verb.commands.length > 0 && sub && /^[a-z]/.test(sub) && !named) {
    return [`${words}: there is no ${name} ${sub}`];
  }

  const known = new Set([...optionsOf(program), ...optionsOf(verb), ...(named ? optionsOf(named) : []), "--help", "-h"]);

  return [name, ...rest].filter((word) => /^--?[a-z]/.test(word) && !known.has(word)).map((word) => `${words}: there is no ${word}`);
}

it.each(pages)("names only commands and options that exist in %s", (file) => {
  expect(commandsIn(read(file)).flatMap(wrongWith)).toEqual([]);
});

it("finds a command and an option that don't exist", () => {
  const text = "`branchkit nowhere` and `branchkit checkpoint keep x`\n\n```bash\ncd shop && branchkit new --quick\n```\n";

  expect(commandsIn(text).flatMap(wrongWith)).toEqual([
    "new --quick: there is no --quick",
    "nowhere: there is no nowhere",
    "checkpoint keep x: there is no checkpoint keep",
  ]);
});

it("has every command and option in commands.md", () => {
  const text = read("commands.md");
  const first = [...text.matchAll(/^\| (`.*?) \|(?: |$)/gm)].map(([, cell]) => cell).join("\n");
  const own = visible(program).filter((command) => command.name() !== "help");

  const missing = own.flatMap((command) => {
    const verbs = visible(command)
      .filter((sub) => sub.name() !== "help")
      .map((sub) => `${command.name()} ${sub.name()}`);

    return [command.name(), ...verbs].filter((name) => !new RegExp(`\`${name}[\` ]`).test(text));
  });

  expect(own.length).toBeGreaterThan(20);
  expect(missing).toEqual([]);

  const options = [program, ...own, ...own.flatMap(visible)].flatMap((command) =>
    command.options.filter(({ hidden }) => !hidden).map(({ long }) => long)
  );

  expect([...new Set(options)].filter((option) => !first.includes(`\`${option}`))).toEqual([]);
});
