/** Checks the commands that a text names, such as a page of docs/ or the skill, against the ones that exist. */
import type { Command } from "commander";

import { buildProgram, defaultIo } from "../program";

export const program = buildProgram(defaultIo());

const optionsOf = (command: Command) => command.options.flatMap(({ long, short }) => [long, short]).filter(Boolean);

/** Every `branchkit …` in the text and in the blocks of commands. What a terminal prints is not a command. */
export function commandsIn(text: string): string[] {
  const blocks = [...text.matchAll(/^ *```bash\n(.*?)^ *```/gms)].map(([, block]) => block);
  const prose = text.replaceAll(/^ *```.*?^ *```/gms, "");

  return [
    ...blocks.flatMap((block) => [...block.matchAll(/(?:^ *|&& |\()branchkit ([a-z-][^\n&)]*)/gm)]),
    ...prose.matchAll(/`branchkit ([a-z-][^`]*)`/g),
  ].map(([, words]) => words);
}

/** What is wrong with it, or nothing. */
export function wrongWith(words: string): string[] {
  // What follows `run`, or stands between quotes, is somebody else's.
  const [name, ...rest] = words
    .replaceAll(/"[^"]*"/g, "text")
    .replace(/^(run) .*/, "$1")
    .split(/\s+/);

  const verb = name.startsWith("-") ? program : program.commands.find((command) => [command.name(), ...command.aliases()].includes(name));

  if (!verb) {
    return name === "help" ? [] : [`${words}: there is no ${name}`];
  }

  // A verb with subcommands takes nothing else.
  const sub = verb !== program && verb.commands.length > 0 ? rest.find((word) => /^[a-z]/.test(word)) : undefined;
  const named = verb.commands.find((command) => command.name() === sub);

  if (sub && !named) {
    return [`${words}: there is no ${name} ${sub}`];
  }

  const known = new Set(["--help", "-h", ...[program, verb, ...(named ? [named] : [])].flatMap(optionsOf)]);

  return [name, ...rest].filter((word) => /^--?[a-z]/.test(word) && !known.has(word)).map((word) => `${words}: there is no ${word}`);
}
