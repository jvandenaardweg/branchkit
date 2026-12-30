/**
 * `branchkit status` — which database this worktree, or the branch that is named, uses and how that one is doing, on one
 * screen, as `git status` is for the code. An app on the wrong database, or none chosen yet, is an answer here: `check` is the one that fails.
 */
import type { MigrationStatus } from "@branchkit/core/promote-presentation";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { readBranchWork } from "@branchkit/node/branch-work";
import { type CheckoutDb, readCheckout, refusalAt, usedDb } from "@branchkit/node/checkout";
import { askingGitOnce } from "@branchkit/node/exec-git";
import { isSharing } from "@branchkit/node/shared-counters";

import type { About } from "../about";
import type { Verdict } from "../connections";
import { type CliContext, withContext } from "../context";
import { onBaseLines, otherBranchLines, type OtherSetting, otherSettings } from "../env-owner";
import { type Globals, type Io, print, progress } from "../io";
import { migrationFolders } from "../migration-folders";
import { escaped, formatAge, lock, plural } from "../output/text";
import { painter, table } from "../output/text-width";
import { migrationsOf, TONE_STYLE } from "../output/tree-lines";
import { assessMigrations, baseOf, checkpointsOf, nameBranches, placeTree, rowLabel } from "../project-tree";
import { judgeApps, lookAtConnections } from "./check";
import { findNamed, leftOverLines, type NamedBranch, orUseBase, pointBack, sameBranch } from "./target";

export interface Status {
  /** What its branch is about; null when nothing says so, and without a database of its own. */
  about: About | null;
  /** What the apps of this worktree have open; null when that can't be seen, and without a worktree. */
  apps: Verdict | null;
  base: string;
  branch: string | null;
  /** The newest first. */
  checkpoints: Array<{ name: string; savedAt: string | null }>;
  clonedAt: string | null;
  /** The one this worktree uses; null while that is undecided. */
  database: string | null;
  from: string | null;
  /** Of the database it uses. Null while that is undecided, without a migration tool, and for the base while the primary checkout is not on the main branch. */
  migrations: MigrationStatus | null;
  /** The settings in its env files that lead to another database than the one it uses. */
  settings: OtherSetting[];
  /** Whether new rows get their ids from the base's counters. Null without a database of its own, or when it has no counters. */
  sharedIds: boolean | null;
  state: CheckoutDb["state"];
  /** The migration folders that `migrations` says nothing about, for which a promote is refused. */
  uncheckedMigrations: string[];
  /** Null for a branch that is not checked out in any folder. */
  worktree: string | null;
}

const SHOWN = 3;

const few = (texts: string[]): string =>
  texts.length > SHOWN ? `${texts.slice(0, SHOWN).join(", ")} and ${texts.length - SHOWN} more` : texts.join(", ");

interface StatusOptions {
  /** How many branch databases the project has. */
  branchDbs: number;
  color: boolean;
  /** In the primary checkout, where a database goes with the branch. */
  inPrimary: boolean;
  /** On the main branch, whose work the base has. */
  isMainBranch: boolean;
  /** What to say of the databases that deleted branches left here. */
  leftOver: string[];
  /** The branch, when it was given by name. */
  named?: string;
  naming: NamingConfig;
  now: number;
  /** The settings that lead an app to the base, although the worktree has a database of its own. */
  onBase: OtherSetting[];
  /** Whether `branchkit protect` keeps the database it uses. */
  pinned: boolean;
  /** Why this checkout can't get a database of its own, while it works on the base; null when it can. */
  refusal: string | null;
  /** Whether branches are meant to share the base's counters: see `config`. */
  sharesIds: boolean;
}

export function statusLines(
  status: Status,
  { branchDbs, color, inPrimary, isMainBranch, leftOver, named, naming, now, onBase, pinned, refusal, sharesIds }: StatusOptions
): string[] {
  const { apps, base, checkpoints, clonedAt, from, migrations, state } = status;
  const paint = painter(color);
  const uses = status.database ?? base;
  const here = inPrimary ? "This branch" : "This worktree";
  const holder = named === undefined ? here : escaped(named);
  const command = (verb: string): string => sameBranch(verb, { named });
  const orWhyNot = (offer: string): string => (refusal === null ? offer : `${holder} can't get its own database: ${escaped(refusal)}`);

  const onMain =
    branchDbs > 0
      ? "See them all: branchkit ls"
      : "Give a branch its own database: git switch -c <branch>, or git worktree add <path> -b <branch>, then branchkit new on it";

  const [title, next] = {
    base: [`${holder} uses the shared database: ${paint("bold", base)}`, orWhyNot(`Give it its own database: ${command("new")}`)],
    own: [`${holder} has its own database: ${paint("bold", uses)}${lock(pinned)}`, `See what changed: ${command("diff")}`],
    primary: [
      `${named === undefined ? "This is" : `${holder} is in`} the primary checkout, which works on the base database: ${paint("bold", base)}`,
      status.branch !== null && !isMainBranch ? orWhyNot(`Give this branch its own database: ${command("new")}`) : onMain,
    ],
    undecided: [
      `${holder} has no database of its own yet`,
      `Create one: ${command("new")}. Or keep the shared ${base}: ${command("use-base")}`,
    ],
  }[state];

  const appText = (): string => {
    if (apps === null) {
      return `not known, and ${command("check")} says why`;
    }

    const { clients, wrong } = apps;
    const about = apps.state === "wrong" ? wrong : [uses];
    const meant = clients.filter(({ databases }) => databases === null || databases.some((database) => about.includes(database)));
    const who = `${few(meant.map((client) => `${escaped(client.command)} (pid ${client.pid})`))} ${meant.length === 1 ? "uses" : "use"}`;

    return {
      none: "none connected",
      ok: `${paint("green", "✓")} ${who} ${uses}`,
      unknown: `${paint("yellow", "?")} connected, but the server hides to which database: ${command("check")}`,
      wrong: `${paint("red", "✗")} ${who} ${wrong.join(", ")}, not ${uses}: ${command("check")}`,
    }[apps.state];
  };

  const source = from === naming.snapshotDbName ? base : from;
  const label = migrationsOf({ migrations, role: state === "own" ? "branch" : "base" });

  const facts: Array<[string, string | false | null]> = [
    ["Branch", status.worktree !== null && escaped(status.branch ?? "(detached)")],
    ["About", status.about && escaped(status.about.text)],
    ["Checked out", status.worktree === null && "in no folder"],
    ["Copied from", source && `${source}${clonedAt === null ? "" : `, ${formatAge(clonedAt, now)}`}`],
    ["Migrations", label && paint(TONE_STYLE[label.tone], `${label.glyph} ${label.text}`)],
    ["App", status.worktree !== null && appText()],
    [
      "Checkpoints",
      checkpoints.length > 0 &&
        few(checkpoints.map(({ name, savedAt }) => (savedAt === null ? name : `${name} (${formatAge(savedAt, now)})`))),
    ],
    ["Branches", state === "primary" && branchDbs > 0 && plural(branchDbs, "database")],
  ];

  const rows = facts.flatMap(([name, value]) => (value ? [[`  ${paint("dim", name)}`, value]] : []));
  // While that is undecided, the last line says what to do.
  const fix = status.database === null ? "" : ` — ${pointBack(uses, base, { named })}`;
  const wrong = [...otherBranchLines(status.branch, status.settings, named), ...onBaseLines(onBase)].map((line) => `${line}${fix}`);

  const unchecked =
    status.uncheckedMigrations.length > 0
      ? [
          `not checked here: the migrations in ${few(status.uncheckedMigrations)}. merge, sync and diff do check them${state === "own" ? ". promote can't, so it refuses" : ""}`,
        ]
      : [];

  const alone =
    sharesIds && status.sharedIds === false
      ? [`this database gives out ids by itself, so a new row can get one that the base has too. Before you add rows: ${command("sync")}`]
      : [];

  const warnings = [...wrong, ...leftOver, ...unchecked, ...alone].map((line) => `${paint("yellow", "!")} ${escaped(line)}`);

  return [title, "", ...table(rows).split("\n"), "", ...warnings, ...(warnings.length > 0 ? [""] : []), paint("dim", next)];
}

/** The rest is worth showing without it. */
const orNull = <T>(look: Promise<T>): Promise<T | null> => look.catch(() => null);

/** `status` — `name`: the branch to look at from here. One that no folder has checked out only has its database to look at. */
export async function runStatus(globals: Globals, io: Io, name?: string): Promise<void> {
  const found: Partial<NamedBranch> = name === undefined ? globals : await findNamed(globals, name);
  const { alone = null, named, place } = found;

  const show = askingGitOnce(async (context: CliContext): Promise<void> => {
    const { connectionStringForDb, ctx, inPrimary, mainWorktreeRoot, naming, worktreePath } = context;
    const connections = alone === null ? orNull(lookAtConnections(context)) : null;
    const { branchWithoutDb, checkout: placed, databases, dbs, worktrees } = await placeTree(context);
    // Asked again when it can't be told: that says why.
    const checkout = alone === null ? (placed ?? (await orUseBase(readCheckout(ctx, worktreePath), inPrimary, { named }))) : null;
    const state = checkout?.state ?? "own";
    // Alone and named by its own name, a database does not say whose it is.
    const namedBranch = named === alone ? null : (named as string);
    const branch = checkout === null ? namedBranch : checkout.identity.branch;
    const uses = alone ?? (checkout && usedDb(checkout, naming)) ?? naming.baseDbName;
    const own = state === "own" ? databases.find((db) => db.name === uses) : undefined;
    const judged = own ?? (state === "base" || state === "primary" ? baseOf(databases) : undefined);
    // With the one that it is a copy of, whose migrations it has too.
    const known = own ? databases.filter((db) => db === own || (db.role === "branch" && db.name === own.from)) : [];

    const readApps = async (): Promise<Verdict | null> => {
      const seen = await connections;

      return seen && judgeApps(context, uses, [mainWorktreeRoot, ...worktrees.map(({ path }) => path)], seen);
    };

    const [apps, { onBase, settings }, sharedIds, folders, refusal, work] = await Promise.all([
      orNull(readApps()),
      checkout === null ? { onBase: [], settings: [] } : otherSettings(context, uses),
      own ? orNull(isSharing(connectionStringForDb(own.name), own.name)) : null,
      judged && checkout ? migrationFolders(context, own ? worktreePath : mainWorktreeRoot) : null,
      checkout !== null && (state === "base" || state === "primary") ? refusalAt(ctx, checkout.identity) : null,
      own ? readBranchWork(mainWorktreeRoot) : null,
      assessMigrations(context, own || !judged ? known : [judged]),
    ]);

    nameBranches(context, known, { dbs, work });

    const status: Status = {
      about: own?.about ?? null,
      apps,
      base: naming.baseDbName,
      branch,
      checkpoints: own ? checkpointsOf(databases, own.name).map((db) => ({ name: rowLabel(db), savedAt: db.at })) : [],
      clonedAt: own?.at ?? null,
      database: state === "undecided" ? null : uses,
      from: own?.from ?? null,
      migrations: judged?.migrations ?? null,
      settings,
      sharedIds,
      state,
      uncheckedMigrations: folders?.unchecked ?? [],
      worktree: checkout && worktreePath,
    };

    const branchDbs = databases.filter(({ role }) => role === "branch").length;
    const isMainBranch = state === "primary" && branch !== null && branchWithoutDb === null;

    const options = {
      branchDbs,
      color: io.color,
      inPrimary,
      isMainBranch,
      leftOver: checkout === null ? [] : leftOverLines(checkout, { named }),
      named,
      naming,
      now: Date.now(),
      onBase,
      pinned: own?.pinned ?? false,
      refusal: refusal?.message ?? null,
      sharesIds: ctx.shareCounters !== undefined,
    };

    print(globals, io, status, statusLines(status, options).join("\n"));
  });

  await withContext({ ...globals, place }, progress(io), show);
}
