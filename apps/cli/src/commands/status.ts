/**
 * `branchkit status` — which database this worktree, or the branch that is named, uses and how that one is doing, on one
 * screen, as `git status` is for the code. An app on the wrong database, or none chosen yet, is an answer here: only with `--wait` does it fail.
 */
import { messageOf } from "@branchkit/core/errors";
import type { MigrationStatus } from "@branchkit/core/promote-presentation";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { readBranchWork } from "@branchkit/node/branch-work";
import { type Checkout, type CheckoutDb, readCheckout, refusalAt, usedDb } from "@branchkit/node/checkout";
import { askingGitOnce } from "@branchkit/node/exec-git";
import { isSharing } from "@branchkit/node/shared-counters";

import type { About } from "../about";
import type { Verdict } from "../connections";
import { type CliContext, withContext } from "../context";
import { inContainerLines, onBaseLines, otherBranchLines, type OtherSetting, otherSettings } from "../env-owner";
import { type Globals, type Io, print, progress } from "../io";
import { migrationFolders } from "../migration-folders";
import { escaped, formatAge, lock, plural } from "../output/text";
import { painter, table } from "../output/text-width";
import { migrationsOf, TONE_STYLE } from "../output/tree-lines";
import { assessMigrations, baseOf, checkpointsOf, nameBranches, placeTree, rowLabel } from "../project-tree";
import { judgeApps, lookAtConnections, waitingForApp } from "./check";
import { atBranch, findNamed, leftOverLines, type NamedBranch, orUseBase, pointBack, pointingTo, sameBranch } from "./target";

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
  /** Why it can't be seen what the apps have open; null when it can. */
  appsIssue: string | null;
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
  /** How many seconds it waited for an app. */
  waited?: number;
}

/** What the apps of the worktree have open, and what to do when that is not `status.database`. */
function appText(
  { apps, base, database }: Status,
  { appsIssue, color, named, waited }: Pick<StatusOptions, "appsIssue" | "color" | "named" | "waited">
): string {
  if (apps === null) {
    return `not known${appsIssue === null ? "" : `: ${escaped(appsIssue)}`}`;
  }

  const { clients, state, wrong } = apps;
  const paint = painter(color);
  const uses = database ?? base;
  const about = state === "wrong" ? wrong : [uses];
  const meant = clients.filter(({ databases }) => databases === null || databases.some((name) => about.includes(name)));
  const who = `${few(meant.map((client) => `${escaped(client.command)} (pid ${client.pid})`))} ${meant.length === 1 ? "uses" : "use"}`;
  const start = "start it with `branchkit run <command>`";
  // While that is undecided, the last line says what to do.
  const restart = database === null ? "" : `: run ${pointingTo(uses, base, { named })} and restart it, or ${start}`;

  return {
    none:
      waited === undefined
        ? "none connected"
        : `${paint("red", "✗")} none connected in ${waited}s: start your app, or open a page of it that reads the database`,
    ok: `${paint("green", "✓")} ${who} ${uses}`,
    unknown: `${paint("yellow", "?")} connected, but the server hides to which database (Postgres in a container does): stop the other apps, or ${start}`,
    wrong: `${paint("red", "✗")} ${who} ${wrong.join(", ")}, not ${uses}${restart}`,
  }[state];
}

export function statusLines(
  status: Status,
  {
    appsIssue,
    branchDbs,
    color,
    inPrimary,
    isMainBranch,
    leftOver,
    named,
    naming,
    now,
    onBase,
    pinned,
    refusal,
    sharesIds,
    waited,
  }: StatusOptions
): string[] {
  const { base, checkpoints, clonedAt, from, migrations, state } = status;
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

  const source = from === naming.snapshotDbName ? base : from;
  const label = migrationsOf({ migrations, role: state === "own" ? "branch" : "base" });

  const facts: Array<[string, string | false | null]> = [
    ["Branch", status.worktree !== null && escaped(status.branch ?? "(detached)")],
    ["About", status.about && escaped(status.about.text)],
    ["Checked out", status.worktree === null && "in no folder"],
    ["Copied from", source && `${source}${clonedAt === null ? "" : `, ${formatAge(clonedAt, now)}`}`],
    ["Migrations", label && paint(TONE_STYLE[label.tone], `${label.glyph} ${label.text}`)],
    ["App", status.worktree !== null && appText(status, { appsIssue, color, named, waited })],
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

  const warnings = [...wrong, ...inContainerLines(status.settings), ...leftOver, ...unchecked, ...alone].map(
    (line) => `${paint("yellow", "!")} ${escaped(line)}`
  );

  return [title, "", ...table(rows).split("\n"), "", ...warnings, ...(warnings.length > 0 ? [""] : []), paint("dim", next)];
}

/** The rest is worth showing without it. */
const orNull = <T>(look: Promise<T>): Promise<T | null> => look.catch(() => null);

interface LookedAtApps {
  apps: Verdict | null;
  /** Why that can't be seen. */
  appsIssue: string | null;
}

/**
 * What the apps have open, and the settings in the env files, which are for the next app that starts: those can be changed during a
 * wait. That the apps can't be seen is only a failure for who waits for one. `connections`: as they are now.
 */
async function readRunning(
  io: Io,
  context: CliContext,
  connections: ReturnType<typeof lookAtConnections> | null,
  { checkout, checkouts, expected, wait }: { checkout: Checkout | null; checkouts: string[]; expected: string; wait: number | undefined }
): Promise<LookedAtApps & { onBase: OtherSetting[]; settings: OtherSetting[] }> {
  if (connections === null || checkout === null) {
    return { apps: null, appsIssue: null, onBase: [], settings: [] };
  }

  const judged = async (seen: typeof connections): Promise<Verdict> => judgeApps(context, expected, checkouts, await seen);

  if (wait !== undefined) {
    let first: typeof connections | null = connections;

    const apps = await waitingForApp(io, context.worktreePath, wait, () => {
      const seen = first ?? lookAtConnections(context);

      first = null;

      return judged(seen);
    });

    const { onBase, settings } = await otherSettings(context, expected);

    return { apps, appsIssue: null, onBase, settings };
  }

  const [looked, { onBase, settings }] = await Promise.all([
    judged(connections).then(
      (apps) => ({ apps, appsIssue: null }),
      (error: unknown) => ({ apps: null, appsIssue: messageOf(error) })
    ),
    otherSettings(context, expected),
  ]);

  return { ...looked, onBase, settings };
}

/** For `--wait`: whether the apps are on the database that was chosen. */
const exitCodeOf = ({ apps, database }: Status): number => (database !== null && apps?.state === "ok" ? 0 : 1);

/**
 * `status` — `name`: the branch to look at from here. One that no folder has checked out only has its database to look at. Resolves
 * to the exit code. With `wait` (seconds) an app gets that long to connect, and it is 1 unless that is on the database chosen here.
 */
export async function runStatus(globals: Globals, io: Io, name?: string, { wait }: { wait?: number } = {}): Promise<number> {
  // An app runs in a folder, so there is nothing to wait for without one.
  const isAnywhere = name !== undefined && wait === undefined;
  const found: Partial<NamedBranch> = isAnywhere ? await findNamed(globals, name) : await atBranch(globals, name);
  const { alone = null, named, place } = found;

  const show = askingGitOnce(async (context: CliContext): Promise<number> => {
    const { connectionStringForDb, ctx, inPrimary, mainWorktreeRoot, naming, worktreePath } = context;
    const connections = alone === null ? lookAtConnections(context) : null;

    // Whoever awaits it hears of a failure, unless something else fails first.
    connections?.catch(() => undefined);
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

    // Without a choice there is no database that an app could be right about.
    const waited = state === "undecided" ? undefined : wait;
    const checkouts = [mainWorktreeRoot, ...worktrees.map(({ path }) => path)];

    const [{ apps, appsIssue, onBase, settings }, sharedIds, folders, refusal, work] = await Promise.all([
      readRunning(io, context, connections, { checkout, checkouts, expected: uses, wait: waited }),
      own ? orNull(isSharing(connectionStringForDb(own.name), own.name)) : null,
      judged && checkout ? migrationFolders(context, own ? worktreePath : mainWorktreeRoot, [naming.baseDbName, judged.name]) : null,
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
      appsIssue,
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
      waited,
    };

    print(globals, io, status, statusLines(status, options).join("\n"));

    return wait === undefined ? 0 : exitCodeOf(status);
  });

  return withContext({ ...globals, place }, progress(io), show);
}
