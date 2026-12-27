/**
 * `branchkit status` — which database this worktree uses and how that one is doing, on one screen, as `git status`
 * is for the code. An app on the wrong database, or none chosen yet, is an answer here: `check` is the one that fails.
 */
import { migrationPillLabel, type MigrationStatus } from "@branchkit/core/promote-presentation";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { type CheckoutDb, readCheckout, refusalAt, usedDb } from "@branchkit/node/checkout";
import { askingGitOnce } from "@branchkit/node/exec-git";
import { isSharing } from "@branchkit/node/shared-counters";

import type { Verdict } from "../connections";
import { type CliContext, withContext } from "../context";
import { onBaseLines, otherBranchLines, type OtherSetting, otherSettings } from "../env-owner";
import { type Globals, type Io, print, progress } from "../io";
import { migrationFolders } from "../migration-folders";
import { escaped, formatAge, lock, plural } from "../output/text";
import { painter, table } from "../output/text-width";
import { TONE_STYLE } from "../output/tree-lines";
import { assessBranches, checkpointsOf, placeTree, rowLabel } from "../project-tree";
import { judgeApps, lookAtConnections } from "./check";
import { leftOverLines, orUseBase, pointBack } from "./target";

export interface Status {
  /** What the apps of this worktree have open; null when that can't be seen. */
  apps: Verdict | null;
  base: string;
  branch: string | null;
  /** The newest first. */
  checkpoints: Array<{ name: string; savedAt: string | null }>;
  clonedAt: string | null;
  /** The one this worktree uses; null while that is undecided. */
  database: string | null;
  from: string | null;
  /** Null without a database of its own, or a migration tool. */
  migrations: MigrationStatus | null;
  /** The settings in its env files that lead to another database than the one it uses. */
  settings: OtherSetting[];
  /** Whether new rows get their ids from the base's counters. Null without a database of its own, or when it has no counters. */
  sharedIds: boolean | null;
  state: CheckoutDb["state"];
  /** The migration folders that `migrations` says nothing about, for which a promote is refused. */
  uncheckedMigrations: string[];
  worktree: string;
}

const SHOWN = 3;
const few = (texts: string[]): string =>
  texts.length > SHOWN ? `${texts.slice(0, SHOWN).join(", ")} and ${texts.length - SHOWN} more` : texts.join(", ");

export interface StatusOptions {
  /** How many branch databases the project has. */
  branchDbs: number;
  color: boolean;
  /** In the primary checkout, where a database goes with the branch. */
  inPrimary: boolean;
  /** On the main branch, whose work the base has. */
  isMainBranch: boolean;
  /** What to say of the databases that deleted branches left here. */
  leftOver: string[];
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
  { branchDbs, color, inPrimary, isMainBranch, leftOver, naming, now, onBase, pinned, refusal, sharesIds }: StatusOptions
): string[] {
  const { apps, base, checkpoints, clonedAt, from, migrations, state } = status;
  const paint = painter(color);
  const uses = status.database ?? base;
  const holder = inPrimary ? "This branch" : "This worktree";
  const orWhyNot = (offer: string): string => (refusal === null ? offer : `${holder} can't get its own database: ${escaped(refusal)}`);
  const [title, next] = {
    base: [`This worktree uses the shared database: ${paint("bold", base)}`, orWhyNot("Give it its own database: branchkit new")],
    own: [`${holder} has its own database: ${paint("bold", uses)}${lock(pinned)}`, "See what changed: branchkit diff"],
    primary: [
      `This is the primary checkout, which works on the base database: ${paint("bold", base)}`,
      status.branch !== null && !isMainBranch
        ? orWhyNot("Give this branch its own database: branchkit new")
        : branchDbs > 0
          ? "See them all: branchkit tree"
          : "Give a branch its own database: git switch -c <branch>, or git worktree add <path> -b <branch>, then branchkit new on it",
    ],
    undecided: [`${holder} has no database of its own yet`, `Create one: branchkit new. Or keep the shared ${base}: branchkit use-base`],
  }[state];

  const appText = (): string => {
    if (apps === null) {
      return "not known, and branchkit check says why";
    }
    const { clients, wrong } = apps;
    const about = apps.state === "wrong" ? wrong : [uses];
    const meant = clients.filter(({ databases }) => databases === null || databases.some((database) => about.includes(database)));
    const who = `${few(meant.map(({ command, pid }) => `${escaped(command)} (pid ${pid})`))} ${meant.length === 1 ? "uses" : "use"}`;
    return {
      none: "none connected",
      ok: `${paint("green", "✓")} ${who} ${uses}`,
      unknown: `${paint("yellow", "?")} connected, but the server hides to which database: branchkit check`,
      wrong: `${paint("red", "✗")} ${who} ${wrong.join(", ")}, not ${uses}: branchkit check`,
    }[apps.state];
  };
  const source = from === naming.snapshotDbName ? base : from;
  const label = migrations && migrationPillLabel(migrations);
  const facts: Array<[string, string | false | null]> = [
    ["Branch", escaped(status.branch ?? "(detached)")],
    ["Copied from", source && `${source}${clonedAt === null ? "" : `, ${formatAge(clonedAt, now)}`}`],
    ["Migrations", label && paint(TONE_STYLE[label.tone], `${label.glyph} ${label.text}`)],
    ["App", appText()],
    [
      "Checkpoints",
      checkpoints.length > 0 &&
        few(checkpoints.map(({ name, savedAt }) => (savedAt === null ? name : `${name} (${formatAge(savedAt, now)})`))),
    ],
    ["Branches", state === "primary" && branchDbs > 0 && plural(branchDbs, "database")],
  ];
  const rows = facts.flatMap(([name, value]) => (value ? [[`  ${paint("dim", name)}`, value]] : []));
  // While that is undecided, the last line says what to do.
  const fix = status.database === null ? "" : ` — ${pointBack(uses, base)}`;
  const wrong = [...otherBranchLines(status.branch, status.settings), ...onBaseLines(onBase)].map((line) => `${line}${fix}`);
  const unchecked =
    status.uncheckedMigrations.length > 0
      ? [`not checked: the migrations in ${few(status.uncheckedMigrations)}. Branchkit can check only one folder, so promote refuses`]
      : [];
  const alone =
    sharesIds && status.sharedIds === false
      ? [
          `this database gives out ids by itself, so a new row can get one that the base has too. Before you add rows: branchkit merge ${base}`,
        ]
      : [];
  const warnings = [...wrong, ...leftOver, ...unchecked, ...alone].map((line) => `${paint("yellow", "!")} ${escaped(line)}`);
  return [title, "", ...table(rows).split("\n"), "", ...warnings, ...(warnings.length > 0 ? [""] : []), paint("dim", next)];
}

/** The rest is worth showing without it. */
const orNull = <T>(look: Promise<T>): Promise<T | null> => look.catch(() => null);

export function runStatus(globals: Globals, io: Io): Promise<void> {
  const show = askingGitOnce(async (context: CliContext): Promise<void> => {
    const { connectionStringForDb, ctx, inPrimary, mainWorktreeRoot, naming, worktreePath } = context;
    const connections = orNull(lookAtConnections(context));
    const { branchWithoutDb, checkout: placed, databases, worktrees } = await placeTree(context, { sizes: false });
    // Asked again when it can't be told: that says why.
    const checkout = placed ?? (await orUseBase(readCheckout(ctx, worktreePath), inPrimary));
    const { state } = checkout;
    const { branch } = checkout.identity;
    const own = state === "own" ? databases.find(({ name }) => name === checkout.dbName) : undefined;
    const uses = usedDb(checkout, naming) ?? naming.baseDbName;
    const readApps = async (): Promise<Verdict | null> => {
      const seen = await connections;
      return seen && judgeApps(context, uses, [mainWorktreeRoot, ...worktrees.map(({ path }) => path)], seen);
    };
    const [apps, { onBase, settings }, sharedIds, folders, refusal] = await Promise.all([
      orNull(readApps()),
      otherSettings(context, uses),
      own ? orNull(isSharing(connectionStringForDb(own.name), own.name)) : null,
      own ? migrationFolders(context, worktreePath) : null,
      state === "base" || state === "primary" ? refusalAt(ctx, checkout.identity) : null,
      own && assessBranches(context, [own]),
    ]);
    const status: Status = {
      apps,
      base: naming.baseDbName,
      branch,
      checkpoints: own ? checkpointsOf(databases, own.name).map((db) => ({ name: rowLabel(db), savedAt: db.at })) : [],
      clonedAt: own?.at ?? null,
      database: state === "undecided" ? null : uses,
      from: own?.from ?? null,
      migrations: own?.migrations ?? null,
      settings,
      sharedIds,
      state,
      uncheckedMigrations: folders?.unchecked ?? [],
      worktree: worktreePath,
    };
    const branchDbs = databases.filter(({ role }) => role === "branch").length;
    const isMainBranch = state === "primary" && branch !== null && branchWithoutDb === null;
    const options = {
      branchDbs,
      color: io.color,
      inPrimary,
      isMainBranch,
      leftOver: leftOverLines(checkout),
      naming,
      now: Date.now(),
      onBase,
      pinned: own?.pinned ?? false,
      refusal: refusal?.message ?? null,
      sharesIds: ctx.shareCounters !== undefined,
    };
    print(globals, io, status, statusLines(status, options).join("\n"));
  });
  return withContext(globals, progress(io), show);
}
