/**
 * `branchkit status` — which database this worktree uses and how that one is doing, on one screen, as `git status`
 * is for the code. An app on the wrong database, or none chosen yet, is an answer here: `check` is the one that fails.
 */
import { type MigrationStatus, migrationPillLabel } from "@branchkit/core/promote-presentation";
import type { NamingConfig } from "@branchkit/core/worktree-naming";
import { readWorktreeIdentity } from "@branchkit/node/worktree-link";

import {
  assessBranches,
  type Globals,
  type Io,
  lookAtApps,
  mainBranch,
  placeTree,
  pointBack,
  print,
  progress,
  resolveOwnDb,
} from "./commands";
import type { Verdict } from "./connections";
import { withContext } from "./context";
import { onBaseLines, otherBranchLines, type OtherSetting, otherSettings } from "./env-owner";
import { checkpointsOf } from "./interactive-model";
import { painter, table } from "./text-width";
import { formatAge, plural, rowLabel, TONE_STYLE } from "./tree";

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
  /** `base`: a worktree that chose the shared base. `primary`: the primary checkout, which works on it until its branch gets one. */
  state: "base" | "own" | "primary" | "undecided";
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
  naming: NamingConfig;
  now: number;
  /** The settings that lead an app to the base, although the worktree has a database of its own. */
  onBase: OtherSetting[];
}

export function statusLines(status: Status, { branchDbs, color, inPrimary, isMainBranch, naming, now, onBase }: StatusOptions): string[] {
  const { apps, base, checkpoints, clonedAt, from, migrations, state } = status;
  const paint = painter(color);
  const uses = status.database ?? base;
  const holder = inPrimary ? "This branch" : "This worktree";
  const [title, next] = {
    base: [`This worktree uses the shared database: ${paint("bold", base)}`, "Give it its own database: branchkit new"],
    own: [`${holder} has its own database: ${paint("bold", uses)}`, "See what changed: branchkit diff"],
    primary: [
      `This is the primary checkout, which works on the base database: ${paint("bold", base)}`,
      status.branch !== null && !isMainBranch
        ? "Give this branch its own database: branchkit new"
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
    const who = `${few(meant.map(({ command, pid }) => `${command} (pid ${pid})`))} ${meant.length === 1 ? "uses" : "use"}`;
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
    ["Branch", status.branch ?? "(detached)"],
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
  const warnings = [...otherBranchLines(status.branch, status.settings), ...onBaseLines(onBase)].map(
    (line) => `${paint("yellow", "!")} ${line}${fix}`
  );
  return [title, "", ...table(rows).split("\n"), "", ...warnings, ...(warnings.length > 0 ? [""] : []), paint("dim", next)];
}

export function runStatus(globals: Globals, io: Io): Promise<void> {
  return withContext(globals, progress(io), async (context) => {
    const { inPrimary, mainWorktreeRoot, naming, worksOnBase, worktreePath } = context;
    const [{ currentDb, databases, worktrees }, { branch }] = await Promise.all([placeTree(context), readWorktreeIdentity(worktreePath)]);
    if (currentDb === null) {
      // It can't be told which database is meant. This throws why, as every command does that uses it.
      await resolveOwnDb(context);
    }
    const here = databases.find(({ current }) => current);
    // Not from `here`: that is the worktree's own row when another worktree goes by the same database.
    const own = databases.find(({ name, role }) => role === "branch" && name === currentDb);
    if (own) {
      await assessBranches(context, [own]);
    }
    const state = worksOnBase ? "primary" : own ? "own" : here?.usesBase ? "base" : "undecided";
    const uses = own?.name ?? naming.baseDbName;
    const { onBase, settings } = await otherSettings(context, uses);
    const status: Status = {
      // The rest is worth showing without it.
      apps: await lookAtApps(context, uses, [mainWorktreeRoot, ...worktrees.map(({ path }) => path)]).catch(() => null),
      base: naming.baseDbName,
      branch,
      checkpoints: own ? checkpointsOf(databases, own.name).map((db) => ({ name: rowLabel(db), savedAt: db.at })) : [],
      clonedAt: own?.at ?? null,
      database: state === "undecided" ? null : uses,
      from: own?.from ?? null,
      migrations: own?.migrations ?? null,
      settings,
      state,
      worktree: worktreePath,
    };
    const branchDbs = databases.filter(({ role }) => role === "branch").length;
    const isMainBranch = worksOnBase && branch !== null && branch === (await mainBranch(context));
    const options = { branchDbs, color: io.color, inPrimary, isMainBranch, naming, now: Date.now(), onBase };
    print(globals, io, { ...status }, statusLines(status, options).join("\n"));
  });
}
