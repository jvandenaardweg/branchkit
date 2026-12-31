/** What `branchkit help` prints: the list of everything, and the page of one command. */
import type { Command, Help, Option } from "commander";

import { wrap } from "./output/text";
import { type Paint, painter } from "./output/text-width";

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
  --url <url>                 use this dev database
  --allow-remote              accept one on another computer
  --version                   print the version

\`branchkit help <command>\` explains one. \`branchkit\` alone lets you browse.`;

/** A command or an option, with what the reader fills in quieter than what they type as it is. */
const typed = (text: string, paint: Paint): string => text.replaceAll(/\S+/g, (word) => paint(/^["<[-]/.test(word) ? "dim" : "cyan", word));

/** `text` in the colours of a terminal: headings, what comes before two spaces in a row, and what is between backticks. */
export function coloured(text: string, color: boolean): string {
  const paint = painter(color);

  return text
    .split("\n")
    .map((line) => {
      const [, name, rest] = /^ {2}(\S.*?)( {2,}.*)$/.exec(line) ?? [];

      if (name !== undefined) {
        return `  ${typed(name, paint)}${rest.replaceAll(/`[^`]+`/g, (code) => paint("cyan", code))}`;
      }

      return /^[A-Z][a-zA-Z ]*$/.test(line) ? paint("bold", line) : line.replaceAll(/`[^`]+`/g, (code) => paint("cyan", code));
    })
    .join("\n");
}

/** A description as a sentence: in a list of commands the same words start with a small letter. */
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** `text` in lines of `width` columns, with what is between backticks on one of them: it can be copied then. */
const folded = (text: string, width: number): string[] =>
  wrap(
    text.replaceAll(/`[^`]+`/g, (code) => code.replaceAll(" ", "\uE000")),
    width
  ).map((line) => line.replaceAll("\uE000", " "));

/** The page of one command, in the style of the list. Commander's own names every option of all commands in full. */
export function commandPage(command: Command, helper: Help): string {
  const without =
    (...names: string[]) =>
    (option: Option) =>
      !names.includes(option.name());

  const own = [
    ...helper.visibleArguments(command).map((argument) => [helper.argumentTerm(argument), argument.description]),
    ...helper
      .visibleOptions(command)
      .filter(without("help"))
      .map((option) => [option.flags, option.description]),
    ...helper
      .visibleCommands(command)
      .filter((sub) => sub.name() !== "help")
      .map((sub) => [helper.subcommandTerm(sub).replace(" [options]", ""), helper.subcommandDescription(sub)]),
  ];

  const shared = helper
    .visibleGlobalOptions(command)
    .filter(without("version"))
    .map((option) => [option.flags, option.description]);

  // Commander has set it by now, to what `program.ts` says.
  const width = Math.min(helper.helpWidth as number, 80);
  const column = Math.max(...[...own, ...shared].map(([name]) => name.length)) + 4;

  const rows = (items: string[][]): string[] =>
    items.flatMap(([name, description]) =>
      folded(description, Math.max(width - column, 20)).map((line, index) => (index === 0 ? `  ${name}` : "").padEnd(column) + line)
    );

  return [
    helper.commandUsage(command).replace(" [options]", ""),
    "",
    ...folded(sentence(command.description()), width),
    "",
    ...(own.length === 0 ? [] : [...rows(own), ""]),
    "With every command",
    ...rows(shared),
  ].join("\n");
}
