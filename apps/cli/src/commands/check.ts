/**
 * Which database the apps of this worktree, or of the branch that is named, really have open. `status` shows it. `branchkit check` only
 * says this, and is not in the help any more: scripts and agents have it from before `status --wait`.
 */
import { setTimeout as sleep } from "node:timers/promises";

import { pgConnectionParams } from "@branchkit/node/pg-connection-url";
import { listWorktreesWithTokens } from "@branchkit/node/worktree-link";

import { othersOf } from "../actions/env-files";
import { type Backend, type ClientSocket, judge, listBackends, listClientSockets, type Verdict } from "../connections";
import { type CliContext, type ConnectionTargets, connectionTargets, isLocalTargets } from "../context";
import { otherBranchLines, otherSettings } from "../env-owner";
import { isProjectDb } from "../env-refs";
import { type Globals, type Io, print } from "../io";
import { whileLoading } from "../output/loading";
import { escaped, plural } from "../output/text";
import { decidedDb, holderOf, onBranch, pointBack, sameBranch } from "./target";

/** Every connection to the server, as both ends of it see them now. */
interface Connections {
  backends: Backend[];
  sockets: ClientSocket[];
}

/** Looking takes longer than most of a command does (`lsof` does), and needs nothing but the server: start it first. */
export async function lookAtConnections({ connectionStringForDb, ctx, naming }: CliContext): Promise<Connections> {
  const baseUrl = connectionStringForDb(naming.baseDbName);
  const targets = connectionTargets(baseUrl) as ConnectionTargets;

  const [sockets, backends] = await Promise.all([
    listClientSockets(pgConnectionParams(baseUrl).port, isLocalTargets(targets)),
    listBackends(ctx.connector),
  ]);

  return { backends, sockets };
}

/** What the apps of this worktree have open, judged against `expected`. `checkouts`: those of the repo, to tell whose a process is. */
export async function judgeApps(
  context: CliContext,
  expected: string,
  checkouts: string[],
  { backends, sockets }: Connections
): Promise<Verdict> {
  const { naming, worktreePath } = context;

  const isBranchName = (database: string): boolean =>
    database !== expected && database !== naming.baseDbName && isProjectDb(naming, database);

  const others = await othersOf(context, backends.map(({ database }) => database).filter(isBranchName));

  return judge({
    backends,
    checkouts: [worktreePath, ...checkouts],
    expected,
    isProject: (database) => isProjectDb(naming, database) && !others.has(database),
    sockets,
    worktree: worktreePath,
  });
}

const CHECK_INTERVAL_MS = 250;

/** What `look` sees once an app has connected, or at `deadline`. */
export async function waitForApp(look: () => Promise<Verdict>, deadline: number): Promise<Verdict> {
  let seen = await look();

  while (seen.state === "none" && Date.now() < deadline) {
    await sleep(CHECK_INTERVAL_MS);
    seen = await look();
  }

  if (seen.state === "unknown" || seen.state === "wrong") {
    // It can be connecting right now, and only after that the server says to what.
    await sleep(CHECK_INTERVAL_MS);
    seen = await look();
  }

  return seen;
}

/** {@link waitForApp} for `seconds`, and says so. */
export const waitingForApp = (io: Io, worktree: string, seconds: number, look: () => Promise<Verdict>): Promise<Verdict> => {
  const deadline = Date.now() + seconds * 1000;

  return whileLoading(
    io,
    `waiting up to ${seconds}s for an app in ${escaped(worktree)} to connect — start it now, or open a page of it that reads the database`,
    () => waitForApp(look, deadline)
  );
};

/**
 * `check` — ask the server which database the processes of this worktree really have
 * open. Resolves to the exit code: 1 unless they are on the one this worktree uses; `wait` (seconds) gives
 * the app time to start.
 */
export function runCheck(globals: Globals, io: Io, name: string | undefined, opts: { wait?: number }): Promise<number> {
  return onBranch(globals, io, name, async (target) => {
    const { mainWorktreeRoot, naming, worktreePath: worktree } = target;
    const expected = await decidedDb(target, io);
    const listed = listWorktreesWithTokens(mainWorktreeRoot).then((worktrees) => worktrees.map(({ path }) => path));

    const look = async (): Promise<Verdict> => {
      const [connections, checkouts] = await Promise.all([lookAtConnections(target), listed]);

      return judgeApps(target, expected, checkouts, connections);
    };

    const looked = opts.wait ? waitingForApp(io, worktree, opts.wait, look) : look();

    // What the env files say, for the next app that starts: an earlier one may have been told otherwise. They can be changed during a wait.
    const said = opts.wait ? looked.then(() => otherSettings(target, expected)) : otherSettings(target, expected);
    const [verdict, { here, settings }] = await Promise.all([looked, said]);
    const holder = holderOf(target);

    const answer = {
      none: `nothing in ${worktree} is connected to this server — start your app, or open a page of it that reads the database: an app can run without a connection until it needs one. \`${sameBranch("status", target)} --wait 30\` waits for that`,
      ok: `${expected} is what ${holder} really uses`,
      unknown: `${holder} is connected, but the server hides which connection is whose (Postgres in a container does) and ${expected} is not the only database in use — stop the other apps, or start this one with \`branchkit run <command>\``,
      wrong: `${holder} uses ${verdict.wrong.join(", ")}, not ${expected} — run \`${sameBranch(expected === naming.baseDbName ? "use-base" : "new", target)}\` and restart the app, or start it with \`branchkit run <command>\``,
    }[verdict.state];

    const lines = [
      `${verdict.state === "ok" ? "✓" : "✗"} ${escaped(answer)}`,
      ...verdict.clients.map(
        (client) =>
          `  ${escaped(client.command)} (pid ${client.pid})  ${plural(client.connections, "connection")}${client.databases === null ? "" : `  ${client.databases.join(", ")}`}`
      ),
      ...otherBranchLines(here, settings, name).map((line) => `  ${escaped(line)} — ${pointBack(expected, naming.baseDbName, target)}`),
      ...settings.filter((ref) => ref.branch === null).map((ref) => escaped(`  ${ref.key} in ${ref.file} leads to ${ref.database}`)),
    ];

    print(
      globals,
      io,
      { clients: verdict.clients, database: expected, settings, state: verdict.state, wrong: verdict.wrong },
      lines.join("\n")
    );

    return verdict.state === "ok" ? 0 : 1;
  });
}
