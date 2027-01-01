/** Whether two databases ran the same migrations, and what to do when they did not. */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { CodedError, RefusalError } from "@branchkit/core/errors";
import { checkoutWith, commandDir } from "@branchkit/node/package-dir";

import { type CliContext, mainBranch, primaryOnBase } from "../context";
import { compareHistories, type Lacked } from "../diff";
import type { MigrationFolder } from "../migration-folders";
import type { MigrationLogs } from "../migration-logs";
import { TOOLS } from "../migration-tools";
import { inDoubleQuotes, quoted } from "../output/text";
import type { Place } from "./merge";

/** What one of the two databases lacks, and how it gets that. */
interface Side {
  /** The checkout whose code has it, once that is merged. */
  checkout: string;
  database: string;
  /** What `how` calls that checkout. */
  here: string;
  /** Puts the commands in a sentence. */
  how(run: string): string;
  lacked: Lacked[];
  other: string;
}

/**
 * Where in `checkout` to run the command of a migration: where the config of its tool is. `dirs`: the checkouts that say that, as `checkout`
 * can lack the folder until the code is merged.
 */
function whereToRun(name: string, folder: string | false | null, checkout: string, dirs: string[], folders: MigrationFolder[]): string {
  if (!folder) {
    return `in the package of ${checkout} that ${name} comes from`;
  }

  const root = checkoutWith(dirs, folder) as string;

  const own = folders.filter(({ path }) => path === folder);
  const [command] = own.map(({ tool }) => TOOLS[tool].command);

  const find = (path: string): ReturnType<typeof commandDir> => commandDir(root, path, command);

  const { configs, dir } = find(folder);

  // Prisma can do without one. Where the config of Drizzle is, nothing else tells.
  if (command === "drizzle" && configs === 0) {
    return `in the folder of ${checkout} with the Drizzle config of ${folder}`;
  }

  const isShared = folders.some(
    ({ path, tool }) => own.some((one) => one.tool === tool) && path !== folder && existsSync(join(root, path)) && find(path).dir === dir
  );

  const option = configs === 0 ? "schema" : "config";

  return `in ${join(checkout, dir)}${configs > 1 || isShared ? ` with the ${option} of ${folder} (\`--${option}\`)` : ""}`;
}

/** The lines that say what a database lacks, and how it gets that. */
async function describeLacking(
  { ctx: { connector, migrations } }: CliContext,
  { checkout, database, here, how, lacked, other }: Side,
  dirs: string[],
  { folders }: MigrationLogs
): Promise<string[]> {
  const notes: string[] = [];
  const byHand = new Map<Lacked, string>();

  for (const adapter of new Set(lacked.map((one) => one.adapter))) {
    const own = lacked.filter((one) => one.adapter === adapter);
    const names = own.map(({ name }) => name);
    const passed = (await adapter.listPassedOver?.(connector, database, names, dirs)) ?? [];
    const skipped = own.filter(({ name }) => passed.some((one) => one.name === name));
    const files = passed.map(({ file, record }) => `-f ${quoted(file)} -c "${inDoubleQuotes(record)}"`).join(" ");

    for (const one of skipped) {
      byHand.set(one, `psql -1 -v ON_ERROR_STOP=1 ${files}`);
    }

    if (skipped.length > 0) {
      notes.push(
        `\`${adapter.migrateCommand}\` never runs ${skipped.map(({ label }) => label).join(", ")} on ${database}, which already has a newer migration. The psql command runs and records what it leaves out`
      );
    }
  }

  /** The files of psql are relative to the top of the checkout. */
  const placeOf = (one: Lacked, folder: string | false | null): string =>
    byHand.has(one) ? `in ${checkout}` : whereToRun(one.name, folder, checkout, dirs, folders);

  const commands = new Map(
    lacked.map((one) => {
      const command = byHand.get(one) ?? one.adapter.migrateCommand;
      // Alembic and Django only work from the folder of their config. The commands of the others are found from any.
      const fromConfig = one.adapter.commandTool !== undefined;
      // One of a package has no folder of its own.
      const folder = one.folder ?? (fromConfig && one.adapter.migrationsRelativePath);
      const runsAnywhere = !(folder && fromConfig);
      const place = one.adapter === migrations && runsAnywhere ? here : placeOf(one, folder);

      return [`${command} ${place}`, { command, place }];
    })
  );

  // Without `branchkit run`, the shell or an env file can lead it to another branch's database.
  const run = [...commands.values()].map(
    ({ command, place }, at, all) => `\`branchkit run -- ${command}\`${place === all[at + 1]?.place ? "" : ` ${place}`}`
  );

  return [
    `${database} lacks migrations that ${other} has: ${lacked.map(({ label }) => label).join(", ")}`,
    how(`run ${run.join(" and then ")}`),
    ...notes,
  ];
}

/** Refuses while one of the two databases has migrations that the other lacks: then their rows can't be compared. `dirs`: the checkouts to read names from. */
export async function assertSameMigrations(
  context: CliContext,
  { branchDb, branchPath }: Place,
  dirs: string[],
  logs: MigrationLogs
): Promise<void> {
  const { mainWorktreeRoot, naming } = context;
  const compared = await compareHistories(context, branchDb, dirs, logs.histories);

  if (compared === null) {
    throw new CodedError(`could not read which migrations were run on ${naming.baseDbName} and ${branchDb}`, {
      code: "MIGRATIONS_UNREADABLE",
    });
  }

  const { onlyInBase, onlyInBranch } = compared;

  if (onlyInBase.length + onlyInBranch.length === 0) {
    return;
  }

  const onBranch = (await primaryOnBase(context)) === null ? `, on ${await mainBranch(context)}` : "";
  const worktree = branchPath ?? "its worktree";

  const sides: Side[] = [
    {
      checkout: mainWorktreeRoot,
      database: naming.baseDbName,
      here: `in ${mainWorktreeRoot}`,
      how: (run) => `Merge the code first and ${run}${onBranch}, then merge the data`,
      lacked: onlyInBranch,
      other: branchDb,
    },
    {
      checkout: worktree,
      database: branchDb,
      here: "there",
      how: (run) => `Merge the main branch into the code of ${worktree} and ${run}, then merge the data`,
      lacked: onlyInBase,
      other: naming.baseDbName,
    },
  ];

  const lines = await Promise.all(
    sides.filter(({ lacked }) => lacked.length > 0).map((side) => describeLacking(context, side, dirs, logs))
  );

  throw new RefusalError(lines.flat().join("\n"), { code: "MIGRATIONS_DIFFER" });
}
