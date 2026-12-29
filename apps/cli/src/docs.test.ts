/** The pages in docs/, which the website shows too, against the CLI. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Command } from "commander";
import { expect, it } from "vitest";

import { commandsIn, program, wrongWith } from "./testing/named-commands";

const folder = join(import.meta.dirname, "..", "..", "..", "docs");
const pages = readdirSync(folder).filter((file) => file.endsWith(".md"));
const read = (file: string) => readFileSync(join(folder, file), "utf8");

/** Without the ones that only a git hook runs. */
const visible = (command: Command) => command.createHelp().visibleCommands(command);

it.each(pages)("names only commands and options that exist in %s", (file) => {
  expect(commandsIn(read(file)).flatMap(wrongWith)).toEqual([]);
});

it("finds a command and an option that don't exist", () => {
  const text =
    "`branchkit nowhere` and `branchkit checkpoint keep x`\n\n```bash\ncd shop && branchkit new --quick\n```\n\n  ```bash\n  branchkit undo\n  ```\n";

  expect(commandsIn(text).flatMap(wrongWith)).toEqual([
    "new --quick: there is no --quick",
    "undo: there is no undo",
    "nowhere: there is no nowhere",
    "checkpoint keep x: there is no checkpoint keep",
  ]);
});

it("has every command and option in commands.md", () => {
  const text = read("commands.md");
  const firstCells = [...text.matchAll(/^\| (`.*?) \|(?: |$)/gm)].map(([, cell]) => cell).join("\n");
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

  expect([...new Set(options)].filter((option) => !firstCells.includes(`\`${option}`))).toEqual([]);
});
