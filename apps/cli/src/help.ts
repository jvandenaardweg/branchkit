/** What `branchkit help` prints: the list of everything, and the page of one command. */
import type { Command, Help, Option } from "commander";

import { sentence, wrap } from "./output/text";
import { painter } from "./output/text-width";

/** Every command with a line of its own, also those after another one, in the order of a branch's life. */
export const HELP = `Branchkit gives each git branch its own copy of your dev database (the base).
Leave [branch] out for the branch you're on.

Start
  init                        set up this project, once
  new [branch]                give a branch its own database
  run <command>               start your app on the branch's database
  use-base [branch]           stay on the base, without a copy
  env [branch]                print the database variables for a shell
Look
  status [branch]             which database a branch uses, and how it is doing
  ls [word]                   every branch and its database
  diff [branch] [table] [id]  what differs from the base
  describe [branch] "<text>"  say what a branch is for
Go back
  checkpoint save <name>      save the database as it is now
  checkpoint restore <name>   go back to that save
  checkpoint ls [branch]      show the saves
  checkpoint rm <name>        drop a save
  reset [branch]              start again with a fresh copy of the base
Bring data over
  sync [branch]               bring the base's changes into a branch
  merge [branch]              bring a branch's changes into the base
  promote [branch]            replace the whole base with a branch's database
  undo [branch]               take back the last of these three
Clean up
  rm [branch]                 drop a branch's database
  prune                       drop those of branches that are gone
  protect [branch]            never drop or replace this one
  unprotect [branch]          allow that again
Settings
  config                      show the settings
  config set <name> on|off    change auto-prune or shared-ids
  config share                share the env file and variable with your team
  hook install                let the env file follow when you switch branches
  hook remove                 take that out again
  skill                       print the guide for AI agents
  skill install               give it to the agents on this computer
Branchkit itself
  update                      get the newest version, and show what changed
  uninstall                   drop the copies, and take out the setup
  feedback [message]          write a GitHub issue
With every command
  --worktree <branch>         work on another branch, by name or folder
  --json                      print one JSON object
  --yes                       don't ask before data is dropped or replaced
  --url <url>                 use this database as the base
  --allow-remote              accept a base on another computer
  --version                   print the version

\`branchkit help <command>\` explains one. \`branchkit\` alone lets you browse.`;

/** Always in colour: commander takes the colours out again where `program.ts` says that there are none. */
const paint = painter(true);

/** `text` with what is between backticks in colour. */
const withCode = (text: string): string => text.replaceAll(/`[^`]+`/g, (code) => paint("cyan", code));

/** A command or an option, with what the reader fills in quieter than what they type as it is. */
const typed = (text: string): string => text.replaceAll(/\S+/g, (word) => paint(/^["<[-]/.test(word) ? "dim" : "cyan", word));

/** `HELP` in the colours of a terminal. */
export const helpList = (): string =>
  HELP.split("\n")
    .map((line) => {
      const [, name, rest] = /^ {2}(\S.*?)( {2,}.*)$/.exec(line) ?? [];

      if (name !== undefined) {
        return `  ${typed(name)}${rest}`;
      }

      return /[.`]/.test(line) ? withCode(line) : paint("bold", line);
    })
    .join("\n");

/** `text` in lines of `width` columns, with what is between backticks on one of them: it can be copied then. */
const folded = (text: string, width: number): string[] =>
  wrap(
    text.replaceAll(/`[^`]+`/g, (code) => code.replaceAll(" ", "\uE000")),
    width
  ).map((line) => withCode(line.replaceAll("\uE000", " ")));

/** The options of a page, without the two that say nothing about the command itself. */
const optionRows = (options: Option[], helper: Help): string[][] =>
  options
    .filter((option) => !["help", "version"].includes(option.name()))
    .map((option) => [helper.optionTerm(option), helper.optionDescription(option)]);

/** The page of one command, in the style of the list. */
export function commandPage(command: Command, helper: Help): string {
  const own = [
    ...helper.visibleArguments(command).map((argument) => [helper.argumentTerm(argument), helper.argumentDescription(argument)]),
    ...optionRows(helper.visibleOptions(command), helper),
    ...helper
      .visibleCommands(command)
      .filter((sub) => sub.name() !== "help")
      .map((sub) => [helper.subcommandTerm(sub), helper.subcommandDescription(sub)]),
  ];

  const shared = optionRows(helper.visibleGlobalOptions(command), helper);
  // Commander has set it by now, to what `program.ts` says.
  const width = Math.min(helper.helpWidth as number, 80);
  const column = Math.max(...[...own, ...shared].map(([name]) => name.length)) + 4;

  const rows = (items: string[][]): string[] =>
    items.flatMap(([name, description]) =>
      folded(description, Math.max(width - column, 20)).map(
        (line, index) => (index === 0 ? `  ${typed(name)}${" ".repeat(column - 2 - name.length)}` : " ".repeat(column)) + line
      )
    );

  return [
    typed(helper.commandUsage(command).replace(" [options]", "")),
    "",
    ...folded(sentence(command.description()), width),
    "",
    ...(own.length === 0 ? [] : [...rows(own), ""]),
    paint("bold", "With every command"),
    ...rows(shared),
  ].join("\n");
}
