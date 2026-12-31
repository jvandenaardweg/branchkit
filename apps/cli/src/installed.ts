/**
 * What Branchkit has on this computer outside of projects: itself, as install.sh put it down, and what that, `init` and `update`
 * added for the shell and for coding agents. Only for taking it away again.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { messageOf } from "@branchkit/core/errors";

import { type Part, wholePart } from "./actions/parts";
import { allowedCommands, disallowCommands } from "./agents";
import { plural, tilde } from "./output/text";
import { skillPlaces } from "./skill";
import { cacheFolder } from "./tools-cache";
import { INSTALLED_FILES, isManaged, managedFile, runningFile } from "./update";

type Env = Record<string, string | undefined>;

export interface Installed {
  /** Whether the program itself is among `parts`: install.sh put it there. */
  hasProgram: boolean;
  kept: string[];
  parts: Part[];
}

const remove = (path: string): void => rmSync(path, { force: true, recursive: true });
const filePart = (path: string, home: string): Part => wholePart(tilde(path, home), () => remove(path));

/** The folders where `branchkit` is a link to a file in `folder`. The one that install.sh was told of is only known by PATH. */
function linkedIn(folder: string, home: string, env: Env): string[] {
  const dirs = [env.BRANCHKIT_BIN_DIR, join(home, ".local", "bin"), ...(env.PATH ?? "").split(":")];

  return [...new Set(dirs)].filter((dir): dir is string => {
    const link = join(dir ?? "", "branchkit");

    // By their real paths: the home folder can be reached through a link too.
    return Boolean(dir) && existsSync(link) && lstatSync(link).isSymbolicLink() && dirname(realpathSync(link)) === realpathSync(folder);
  });
}

/** What install.sh adds to a shell's startup file for the commands in `dir`, for fish and for the others. */
const pathLines = (dir: string): string[] =>
  [`export PATH="${dir}:$PATH"`, `fish_add_path "${dir}"`].map((line) => `\n# branchkit\n${line}\n`);

/** The startup files that install.sh can have added that to. */
const startupFiles = (home: string, env: Env): string[] => [
  join(env.ZDOTDIR || home, ".zshrc"),
  ...[".bashrc", ".bash_profile", ".bash_login", ".profile"].map((name) => join(home, name)),
  join(env.XDG_CONFIG_HOME || join(home, ".config"), "fish", "config.fish"),
];

/** Those lines, for each of `dirs`. They stay for a folder with other commands in it, which would no longer be found. */
function pathParts(dirs: string[], home: string, env: Env): { kept: string[]; parts: Part[] } {
  const found = startupFiles(home, env)
    .filter((file) => existsSync(file))
    .flatMap((file) =>
      dirs.flatMap((dir) => pathLines(dir).flatMap((lines) => (readFileSync(file, "utf8").includes(lines) ? [{ dir, file, lines }] : [])))
    );

  const isShared = ({ dir }: { dir: string }): boolean => existsSync(dir) && readdirSync(dir).some((name) => name !== "branchkit");
  const nameOf = ({ dir, file }: { dir: string; file: string }): string => `the PATH line for ${tilde(dir, home)} in ${tilde(file, home)}`;

  const removeLines = ({ file, lines }: { file: string; lines: string }): void =>
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(lines, () => "")
    );

  return {
    kept: found.filter(isShared).map((at) => `${nameOf(at)}: other commands are in that folder`),
    parts: found.filter((at) => !isShared(at)).map((at) => wholePart(nameOf(at), () => removeLines(at))),
  };
}

/** Branchkit itself. Another file than the one of install.sh belongs to whatever put it there. */
function programParts(home: string, env: Env): { kept: string[]; parts: Part[] } {
  if (!isManaged()) {
    return {
      kept: [`${tilde(runningFile(), home)}: install.sh did not install this Branchkit, so remove it the way you installed it`],
      parts: [],
    };
  }

  const folder = dirname(managedFile());
  const dirs = linkedIn(folder, home, env);
  const path = pathParts([...new Set([...dirs, join(home, ".local", "bin")])], home, env);

  return {
    kept: path.kept,
    parts: [
      ...path.parts,
      ...dirs.map((dir) => filePart(join(dir, "branchkit"), home)),
      {
        name: tilde(folder, home),
        async remove() {
          for (const name of readdirSync(folder).filter((entry) => INSTALLED_FILES.test(entry))) {
            remove(join(folder, name));
          }

          if (readdirSync(folder).length > 0) {
            return { isRemoved: true, left: `${tilde(folder, home)}: it has files that are not Branchkit's` };
          }

          rmdirSync(folder);

          return { isRemoved: true, left: null };
        },
      },
    ],
  };
}

/** The rules in Claude Code's settings that let agents run our commands. */
function ruleParts(home: string): { kept: string[]; parts: Part[] } {
  try {
    const { count, path } = allowedCommands(home);
    const name = `${plural(count, "rule")} for branchkit in ${tilde(path, home)}`;

    return { kept: [], parts: count === 0 ? [] : [wholePart(name, () => disallowCommands(home))] };
  } catch (error) {
    return { kept: [`rules for branchkit in Claude Code's settings, if there are any: ${messageOf(error)}`], parts: [] };
  }
}

/** All of it, and what stays. Branchkit itself goes last, and only when the rest is gone: it is needed to try again. */
export function installedParts(home: string, env: Env): Installed {
  const cache = cacheFolder(env, home);
  const rules = ruleParts(home);
  const program = programParts(home, env);

  return {
    hasProgram: isManaged(),
    kept: [...rules.kept, ...program.kept],
    parts: [
      ...rules.parts,
      ...skillPlaces(home, env).map((path) => filePart(path, home)),
      ...(existsSync(cache) ? [filePart(cache, home)] : []),
      ...program.parts.map((part) => ({ ...part, needsRest: true as const })),
    ],
  };
}
