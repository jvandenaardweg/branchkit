/**
 * Bare `branchkit` on a terminal: the list of `ls` as a full-screen view you move through and act on. This module only routes
 * keys and redraws: ./actions has what a row offers, ./plans what some of those show first, ./execute does it, and ./frame lays the
 * screen out.
 */
import { homedir } from "node:os";

import { tableKey } from "@branchkit/core/data-diff";
import { readDbMeta } from "@branchkit/core/db-meta";
import { CodedError, messageOf, RefusalError } from "@branchkit/core/errors";
import { onAbort } from "@branchkit/core/on-abort";
import { listDifferingRows, readRow } from "@branchkit/core/table-rows";

import { findRows, searchTexts, wordsOf } from "../about";
import { envFileFor } from "../actions/env-files";
import { assertSameDbs, type DbIds, readDbIds } from "../actions/same-db";
import { changesIn } from "../changelog";
import { buildContext, type CliContext } from "../context";
import { compareWithBase } from "../diff";
import { type EnvState, envState } from "../env-state";
import { editField, type Field } from "../field";
import { type Globals, type Io, progress, silent } from "../io";
import { type Activity, applyEvent, busyLines, failureText, howFar, startActivity } from "../output/activity";
import { FRAME_MS, loadingLine, whileLoading } from "../output/loading";
import { DONE } from "../output/merge-lines";
import { tableView } from "../output/table-view";
import { escaped, leftBehindText } from "../output/text";
import { painter } from "../output/text-width";
import { runInstall, type ToolsIssue } from "../pg-tools";
import { type ListedRow, loadTree, rowLabel, type TreeDb } from "../project-tree";
import { isCancel, isEnter, type Key, processTerminal, type Terminal } from "../terminal";
import { fetchLatest, installRelease, type Release } from "../update";
import { availableUpdate } from "../update-notice";
import { VERSION } from "../version";
import {
  type Action,
  type ActionId,
  actionsFor,
  canProvisionHere,
  confirmationFor,
  defaultCheckpointName,
  hasPlan,
  needsPgTools,
  type Planned,
  touchedBy,
} from "./actions";
import { detailLines, titleOf } from "./details";
import { diffKey, diffPage, type DiffView, openDiff } from "./diff-view";
import { execute, type Executed } from "./execute";
import {
  actionLines,
  ANY_KEY,
  emptyHint,
  type Frame,
  helpLines,
  layoutFrame,
  planLines,
  type PlanView,
  type Prompt,
  scrolledTo,
  toolsIssueText,
  updatePage,
} from "./frame";
import { planFor } from "./plans";

// Not Esc: it backs out of a question, and one press too many must not close the view.
const isQuit = (key: Key): boolean => key.name === "q" || (key.ctrl === true && key.name === "c");

const hint = (text: string): Prompt => ({ kind: "status", text, tone: "info" });
const CANCELLED = hint("cancelled");
const CHANGED = hint("the tree changed meanwhile — nothing done");

/** How many rows of each kind the comparison page lists per table. */
const DIFF_ROWS = 500;

/** What the env file of the checkout at `path` leads to. Null when its `branchkit.json` can't be used: whatever is done there says why. */
function envStateAt({ naming, settings }: CliContext, path: string, database: string, url: string, found?: string): EnvState | null {
  try {
    return envState(settings.at(path).injection, path, database, url, naming, found);
  } catch {
    return null;
  }
}

/** The env file of the primary checkout, the only one where that has to be looked up. Nothing when its settings can't be read. */
const primaryEnvFile = (context: CliContext): Promise<string | undefined> =>
  envFileFor({ ...context, worktreePath: context.mainWorktreeRoot }).catch(() => undefined);

/** Where the cursor is: on the row called `name`, or at `index` once that one is gone. */
interface Cursor {
  index: number;
  name: string | null;
}

/** What is typed as a name is written, also the branch's own: `add-sale` finds `shop_dev_add_sale`. */
const lettersOf = (typed: string): string => typed.replaceAll(/[^\p{L}\p{M}\p{N}_]+/gu, " ").trim();

/** An action running in the background. */
interface Job {
  activity: Activity;
  /** Settles once the action and what follows it are over; never rejects. */
  done: Promise<void>;
  touched: Set<string>;
  /** Works through pg_dump/pg_restore or Homebrew: long, and leaves nothing half made in the tree when it is cut short. Not a promote: base and snapshot would no longer match. */
  usesTools: boolean;
}

/** How the view finds and installs a newer Branchkit; replaced in tests. */
export interface Updates {
  available(): Promise<Release | null>;
  install(release: Release): Promise<string[]>;
  latest(): Promise<Release>;
}

const UPDATES: Updates = {
  available: () => availableUpdate(),
  install: async (release) => (await installRelease(release)).notes,
  latest: () => fetchLatest(),
};

/**
 * The interactive loop over an open context, on a screen that it takes over once it has something to show. Returns when the
 * user quits, with the actions still running. Exported for tests.
 */
export async function interact(context: CliContext, terminal: Terminal, opening?: string, updates: Updates = UPDATES): Promise<Job[]> {
  // The ids first: they and the tree take turns on one connection, so a database replaced in between has an id that is no longer right.
  const load = () => Promise.all([readDbIds(context.ctx.connector), loadTree(context), primaryEnvFile(context)]);
  let [ids, tree, primaryFile] = await load();
  let rows: ListedRow[] = [];
  // A worktree without a database starts on its own row, where it can get one. Right after the setup in the
  // primary checkout, the first worktree still to choose is the next step.
  const next = opening === undefined ? undefined : tree.databases.find((db) => db.role === "worktree" && !db.usesBase);

  let cursor: Cursor = {
    index: 0,
    name: tree.databases.find((db) => db.current && db.role === "worktree")?.name ?? next?.name ?? tree.currentDb,
  };

  let top = 0;
  const jobs: Job[] = [];
  let ticker: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  // Checked up front: tools that can't serve this server would only fail at the end of a long copy.
  let toolsIssue: ToolsIssue | null = context.toolsIssue();

  const firstPrompt = (): Prompt | null => {
    if (toolsIssue) {
      return { kind: "status", text: toolsIssueText(toolsIssue), tone: "error" };
    }

    if (opening !== undefined) {
      return { kind: "status", text: opening, tone: "ok" };
    }

    const needsDb =
      tree.branchWithoutDb === null && canProvisionHere(tree.databases, tree) && !tree.databases.some((db) => db.current && db.usesBase);

    return needsDb
      ? hint("This worktree has no database yet. Press enter to give it one, or enter on a branch to start from that one.")
      : null;
  };

  let prompt = firstPrompt();

  /** The selected row's actions, each locked while a running job holds a database it would touch. */
  const actionsAt = (db: ListedRow): Action[] =>
    actionsFor(db, tree.databases, tree).map((action) => {
      const touched = touchedBy(action.id, db, tree.databases, tree, context.naming);

      return { ...action, locked: touched.some((name) => jobs.some((job) => job.touched.has(name))) };
    });

  /** A page in place of the tree, until a key closes it. */
  let page: (() => string[]) | null = null;
  /** What a job had to say that ended meanwhile, or while a question was up. */
  let unseen: Prompt | null = null;
  /** A search for a database, which leaves only the rows that match. With a cursor of its own: a job that ends meanwhile still moves the other one along. */
  let find: { cursor: Cursor; field: Field; texts: ReadonlyMap<string, string[]> } | null = null;
  let update: string | null = null;

  let loads = 0;
  let landed = 0;

  /** Read the tree again. Two reads can overlap: an older one that ends last is dropped. */
  const reload = async (): Promise<void> => {
    loads += 1;
    const own = loads;
    const loaded = await load();

    if (own <= landed) {
      return;
    }

    landed = own;
    [ids, tree, primaryFile] = loaded;
  };

  /** What the panel shows for `db`. */
  const detailsOf = (db: ListedRow, now: number): Frame["details"] => {
    // A worktree's row shows the base it shares, and nothing while it has not chosen.
    const shared = db.usesBase ? context.naming.baseDbName : null;
    const worksOn = db.role === "worktree" ? shared : db.name;
    const url = worksOn === null ? "" : context.connectionStringForDb(worksOn);
    const hasEnv = db.role === "worktree" || (db.role === "branch" && !db.orphan);

    return detailLines(db, tree.databases, {
      env:
        hasEnv && db.path !== null && worksOn !== null
          ? envStateAt(context, db.path, worksOn, url, db.path === context.mainWorktreeRoot ? primaryFile : undefined)
          : null,
      home: homedir(),
      now,
      url,
    });
  };

  const draw = (): void => {
    if (closed) {
      // An action that outlives the view: the screen is the shell's again.
      return;
    }

    // A running action redraws on its own: the page stays up until a key closes it.
    if (page) {
      const lines = page().slice(0, terminal.rows());

      terminal.write(`\u001B[H${lines.map((line) => `${line}\u001B[K`).join("\r\n")}\u001B[J`);

      return;
    }

    const now = Date.now();

    const view = tableView(tree.databases, {
      color: terminal.color,
      // The gutter takes four columns, and the last one stays free (see layoutFrame).
      columns: terminal.columns() - 5,
      find: find ? lettersOf(find.field.value) : "",
      found: find ? findRows(tree.databases, find.texts, wordsOf(find.field.value)) : undefined,
      home: homedir(),
      naming: context.naming,
      now,
      project: tree.project,
      server: tree.server,
      startCopies: tree.startCopies,
      unfinished: tree.unfinished,
    });

    rows = view.rows.map((row) => row.db);
    const at = find?.cursor ?? cursor;
    const named = rows.findIndex((db) => db.name === at.name);
    const selected = named === -1 ? Math.max(0, Math.min(at.index, rows.length - 1)) : named;
    // None when nothing matches what is typed.
    const db: ListedRow | undefined = rows[selected];

    Object.assign(at, { index: selected, name: db?.name ?? null });

    const layout = layoutFrame(
      {
        busy: busyLines(
          jobs.map((candidate) => candidate.activity),
          now
        ),
        color: terminal.color,
        details: db ? detailsOf(db, now) : [],
        columns: view.columns,
        empty: find === null ? emptyHint(tree.databases, tree) : [],
        header: view.facts,
        offers: [
          ...(toolsIssue?.install ? [["i", `install pg ${toolsIssue.serverMajor} tools`] as const] : []),
          ...(update === null ? [] : [["v", `update to ${update}`] as const]),
        ],
        prompt:
          find === null
            ? prompt
            : { ...find.field, help: db ? "enter go to it  ↑↓ select  esc back" : "nothing found  esc back", kind: "input", label: "Find" },
        rows: view.rows.map((row) => row.text),
        here: rows.findIndex((row) => row.current),
        selected,
        top,
        width: terminal.columns(),
      },
      terminal.rows()
    );

    top = layout.top;
    terminal.write(`\u001B[H${layout.lines.map((line) => `${line}\u001B[K`).join("\r\n")}\u001B[J`);
  };

  /** What to ask before `id`, as the commands do: also when the database has the only copy of rows. Null when it needs no question. */
  const questionFor = (id: ActionId, db: TreeDb): string | null => {
    const { baseDbName } = context.naming;
    const question = confirmationFor(id, db, tree.databases, baseDbName);
    const only = leftBehindText(db.name, db, baseDbName);

    return question === null || only === null ? question : `${only}. ${question}`;
  };

  const ask = async (question: string): Promise<boolean> => {
    prompt = { kind: "confirm", question };
    let key: Key;

    do {
      draw();
      key = await terminal.readKey();
      // Resizing the terminal is no answer.
    } while (key.name === "resize");

    return key.name === "y";
  };

  /** What was typed, without the spaces around it. Null when that was taken back. */
  const askText = async (label: string, initial = ""): Promise<string | null> => {
    let field: Field = { cursor: initial.length, value: initial };

    for (;;) {
      prompt = { kind: "input", label, ...field };
      draw();
      const key = await terminal.readKey();

      if (isEnter(key)) {
        return field.value.trim();
      }

      if (isCancel(key)) {
        return null;
      }

      field = editField(field, key);
    }
  };

  /** A finished job's outcome. While a page or a question is up, it waits for that to go. */
  const report = (outcome: Prompt): void => {
    if (page !== null || prompt?.kind === "confirm" || prompt?.kind === "input") {
      unseen = outcome;
    } else {
      prompt = outcome;
    }
  };

  let loading = 0;

  /**
   * Keep the lines that say what is loading moving until `work` is over: also while that reports nothing. Or
   * until `signal` gives it up, as Postgres can take long to come to an end then.
   */
  const moving = async <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => {
    loading += 1;
    ticker ??= setInterval(draw, FRAME_MS);

    const givenUp = new Promise<never>((_, reject) => {
      onAbort(signal, () => reject(signal?.reason as Error));
    });

    try {
      return await Promise.race([work, givenUp]);
    } finally {
      loading -= 1;

      if (loading === 0) {
        clearInterval(ticker);
        ticker = undefined;
      }
    }
  };

  /** The context with an event sink of its own, so concurrent actions never mix up each other's steps. */
  const reportingTo = (activity: Activity): CliContext => ({
    ...context,
    ctx: {
      ...context.ctx,
      onEvent: (event) => {
        applyEvent(activity, event);
        context.ctx.onEvent(event);
      },
    },
  });

  /** Run work in the background: the loop keeps taking keys while it works. */
  const background = (
    title: string,
    holds: { touched: string[]; usesTools: boolean },
    work: (own: CliContext) => Promise<string>,
    after: () => Promise<void>
  ): void => {
    const job: Job = {
      activity: startActivity(title, Date.now()),
      done: Promise.resolve(),
      touched: new Set(holds.touched),
      usesTools: holds.usesTools,
    };

    jobs.push(job);

    const finish = async (): Promise<void> => {
      try {
        const done = await work(reportingTo(job.activity));

        await after();
        // Last, as it says that the next key can go ahead.
        report({ kind: "status", text: done, tone: "ok" });
      } catch (error) {
        // The tools check refuses before anything is copied: say so with the fix, not the raw refusal.
        toolsIssue = context.toolsIssue();
        const refusedForTools = toolsIssue !== null && error instanceof Error && error.message === toolsIssue.message;

        // What failed halfway can have changed the databases, such as a backup that is there now.
        await reload().catch(() => undefined);

        report({
          kind: "status",
          text: refusedForTools && toolsIssue ? toolsIssueText(toolsIssue) : failureText(error, job.activity),
          tone: "error",
        });
      } finally {
        jobs.splice(jobs.indexOf(job), 1);
        draw();
      }
    };

    job.done = moving(finish());
  };

  /** `shown`: the ids of the databases when the key was pressed. */
  const start = (id: Executed, label: string, db: TreeDb, input: string, shown: DbIds): void => {
    const touched = touchedBy(id, db, tree.databases, tree, context.naming);
    // The base and the snapshot are meant by their role: which database has it now makes no difference.
    const { baseDbName, snapshotDbName } = context.naming;
    // One that was not there yet is about to be made.
    const meant = touched.filter((name) => name !== baseDbName && name !== snapshotDbName && shown.has(name));

    background(
      `${label}: ${rowLabel(db)}`,
      { touched, usesTools: id === "backup" },
      async (own) => {
        if (meant.length > 0) {
          await assertSameDbs(own, meant, shown);
        }

        if (db.role === "branch" && (id === "drop" || id === "reset")) {
          // A merge can have left them since the question was asked, or since the tree was read for it.
          const meta = await readDbMeta(own.ctx.connector, db.name);
          const only = leftBehindText(db.name, meta, baseDbName);

          if (only !== null && meta.leftBehind !== db.leftBehind) {
            throw new RefusalError(`${only} — nothing done`, { code: "CHANGED_MEANWHILE" });
          }
        }

        return execute(id, db, own, tree, terminal, input);
      },
      async () => {
        if (id !== "copy" && id !== "env") {
          await reload();
        }

        if (cursor.name !== db.name) {
          // The user has moved on: the next key is for the row they are on.
          return;
        }

        if (db.role === "worktree") {
          // Its row is gone once it has a database: follow it there.
          cursor.name = tree.databases.find((other) => other.path === db.path)?.name ?? cursor.name;
        } else if (id === "new" || id === "fork") {
          cursor.name = tree.currentDb;
        }
      }
    );
  };

  /** i: install the server's client tools with Homebrew, after a confirm. */
  const install = async (): Promise<void> => {
    // The key is there only while the tools are missing and Homebrew can install them.
    const { install: command, serverMajor } = toolsIssue as ToolsIssue & { install: string };

    if (jobs.some((job) => job.activity.title === command)) {
      prompt = hint("already installing");

      return;
    }

    if (!(await ask(`Install the Postgres ${serverMajor} client tools now? This runs: ${command}`))) {
      prompt = CANCELLED;

      return;
    }

    prompt = null;

    background(
      command,
      { touched: [], usesTools: true },
      async (own) => {
        await runInstall(command, own.ctx.onEvent);
        toolsIssue = context.toolsIssue();

        if (toolsIssue) {
          throw new CodedError(`${command} finished, but ${toolsIssueText(toolsIssue)}`, { code: "NO_PG_TOOLS" });
        }

        return "installed the Postgres client tools — backup and promote can run now";
      },
      () => Promise.resolve()
    );
  };

  /** Show a page until the next key, and return that key. */
  const showPage = async (lines: () => string[]): Promise<Key> => {
    page = lines;
    let key: Key;

    do {
      draw();
      key = await terminal.readKey();
    } while (key.name === "resize");

    page = null;

    return key;
  };

  /** Say on the status line that `what` goes on until `work` is over. */
  const lookUp = <T>(what: string, work: Promise<T>): Promise<T> => {
    const since = Date.now();

    prompt = {
      kind: "status",
      get text() {
        return loadingLine(what, since, Date.now());
      },
      tone: "loading",
    };

    draw();

    return moving(work);
  };

  /** v: show what a newer Branchkit brings, and install it on a yes. */
  const offerUpdate = async (): Promise<void> => {
    let release: Release;

    try {
      // Asked again: the version offered can be a day old, and so can its checksum.
      release = await lookUp("look up what changed", updates.latest());
    } catch (error) {
      prompt = { kind: "status", text: failureText(error), tone: "error" };

      return;
    }

    const shown = { changes: changesIn(release), version: release.version };
    const place = { fits: 1, top: 0 };

    const changes = (): string[] => {
      const { lines, ...drawn } = updatePage(shown, VERSION, terminal.color, terminal.columns(), terminal.rows(), place.top);

      // Where the page really is: a scroll past the end stops there.
      Object.assign(place, drawn);

      return lines;
    };

    let key: Key;
    let to: number | null;

    do {
      key = await showPage(changes);
      to = scrolledTo(key, place);
      place.top = to ?? place.top;
    } while (to !== null);

    if (key.name !== "y") {
      prompt = hint("not updated");

      return;
    }

    update = null;
    prompt = null;

    background(
      `update to ${release.version}`,
      // It swaps one file at the very end: quitting before that leaves the installed version as it was.
      { touched: [], usesTools: true },
      async () => {
        try {
          const notes = await updates.install(release);

          return [`updated to ${release.version} — quit and start branchkit again to use it`, ...notes].join(" — ");
        } catch (error) {
          update = release.version;

          throw error;
        }
      },
      () => Promise.resolve()
    );
  };

  /** What a page shows while it looks up `what`, and the context that reports to. */
  const lookingPage = (what: string): { own: CliContext; page: PlanView } => {
    const activity = startActivity("", Date.now());

    return {
      own: reportingTo(activity),
      page: {
        get body() {
          const line = loadingLine(howFar(activity), activity.startedAt, Date.now());

          return [`→ ${what}`, painter(terminal.color)("cyan", line)];
        },
        notes: [],
        prompt: hint("Press Esc to cancel."),
      },
    };
  };

  /** What a page shows for a branch that could not be `done`. */
  const failedPage = (db: TreeDb, done: string, error: unknown): PlanView => ({
    body: [`${db.name} was not ${done}`],
    notes: [...failureText(error).split("\n"), ""],
    prompt: ANY_KEY,
  });

  /** Show what `id` changes and loses, and ask. What it takes to do only that when the answer was yes, else null. */
  const confirmPlan = async (id: Planned, db: TreeDb): Promise<string | null> => {
    const cancel = new AbortController();
    const { baseDbName } = context.naming;

    const { own, page: comparing } = lookingPage(
      id === "promote" ? `compare ${db.name} with ${baseDbName}` : `find what changed in ${id === "merge" ? db.name : baseDbName}`
    );

    let input = "";
    let view = comparing;
    const opts = { color: terminal.color, signal: cancel.signal, width: terminal.columns() };

    void moving(planFor(id, db, own, opts), cancel.signal)
      .then(
        (planned) => {
          ({ input, view } = planned);
        },
        (error: unknown) => {
          view = failedPage(db, { ...DONE, promote: "promoted" }[id], error);
        }
      )
      .then(draw);

    // What is on screen when a key is pressed: a `y` typed while it still compares is no answer.
    const drawn = { view };

    const lines = (): string[] => {
      drawn.view = view;

      return planLines(view, terminal.color, terminal.columns(), terminal.rows());
    };

    let key: Key;

    do {
      key = await showPage(lines);
    } while (drawn.view === comparing && !isCancel(key) && !isQuit(key));

    cancel.abort();

    return drawn.view.prompt.kind === "confirm" && key.name === "y" ? input : null;
  };

  /** diff: what a branch's database and the base have that the other has not, to walk through until esc. */
  const browseDiff = async (db: TreeDb): Promise<void> => {
    const { connector } = context.ctx;
    const cancel = new AbortController();
    const { own, page: comparing } = lookingPage(`compare ${db.name} with ${context.naming.baseDbName}`);
    const state: { message: PlanView; view: DiffView | null } = { message: comparing, view: null };

    /** Read what the page now shows and has not read yet: the rows of a table that was opened, or the one row. */
    const read = async (view: DiffView): Promise<void> => {
      view.readingSince = Date.now();
      const { row, table } = view;
      const { base, database } = view.diff;

      if (row !== null && table !== null) {
        const values = await readRow(connector, base, database, table.ref, Object.values(row.pk)).then(
          (found) => found.row ?? "This row is gone from both since they were compared.",
          failureText
        );

        // Unless another row was opened meanwhile.
        if (view.row === row) {
          view.values = values;
        }
      } else if (table?.data !== undefined && !view.rows.has(tableKey(table.ref))) {
        const listed = listDifferingRows(connector, base, database, table.data, { detail: view.detail, limit: DIFF_ROWS });

        view.rows.set(tableKey(table.ref), await listed.catch(failureText));
      }

      draw();
    };

    void moving(compareWithBase(own, db.name, db.orphan ? null : db.path, { limit: DIFF_ROWS, signal: cancel.signal }), cancel.signal)
      .then((compared) => {
        state.view = openDiff(compared, tree.project);
      })
      .catch((error: unknown) => {
        state.message = failedPage(db, "compared", error);
      })
      .then(draw);

    for (;;) {
      const key = await showPage(() => {
        const [color, width, height] = [terminal.color, terminal.columns(), terminal.rows()];

        if (state.view === null) {
          return planLines(state.message, color, width, height);
        }

        const { lines, ...drawn } = diffPage(state.view, color, width, height, Date.now());

        // Where the page really is: a scroll past the end stops there.
        Object.assign(state.view, drawn);

        return lines;
      });

      const { view } = state;
      const isLeaving = view === null && isCancel(key);
      const change = view === null ? {} : diffKey(view, key);

      if (isQuit(key) || isLeaving || state.message !== comparing || change === null) {
        break;
      }

      if (view !== null) {
        Object.assign(view, change);

        if (change.table || change.row) {
          void moving(read(view));
        }
      }
    }

    cancel.abort();
  };

  /** enter: what can be done with a row. What was chosen, or null. */
  const choose = async (db: ListedRow): Promise<Action | null> => {
    // By its id: a job that ends can add an action or take one away.
    let [{ id }] = actionsAt(db);
    const placeIn = (actions: Action[]): number => actions.findIndex((action) => action.id === id);

    const list = (): string[] => {
      const actions = actionsAt(db);

      return actionLines(titleOf(db), actions, placeIn(actions), terminal.color, terminal.columns(), terminal.rows());
    };

    for (;;) {
      const key = await showPage(list);
      const actions = actionsAt(db);
      const at = placeIn(actions);

      if (isEnter(key)) {
        prompt = at === -1 ? CHANGED : null;

        return actions[at] ?? null;
      }

      if (isCancel(key) || isQuit(key)) {
        return null;
      }

      const to = { down: at + 1, end: actions.length, home: 0, j: at + 1, k: at - 1, up: at - 1 }[key.name ?? ""] ?? at;

      ({ id } = actions[Math.max(0, Math.min(actions.length - 1, to))]);
    }
  };

  /** `shown`: the ids of the databases when the list with this action opened. */
  const run = async (action: Action, db: TreeDb, shown: DbIds): Promise<void> => {
    if (action.locked) {
      prompt = hint(`${action.label} waits for the running action on this database to finish`);

      return;
    }

    if (toolsIssue && needsPgTools(action.id)) {
      prompt = { kind: "status", text: toolsIssueText(toolsIssue), tone: "error" };

      return;
    }

    const { id } = action;

    if (id === "diff") {
      prompt = null;
      await browseDiff(db);

      return;
    }

    const question = questionFor(id, db);
    /** What the action needs to know of the answer; null for a no. */
    let input: string | null = "";

    if (hasPlan(id)) {
      input = await confirmPlan(id, db);
    } else if (id === "checkpoint") {
      input = (await askText(`Checkpoint name for ${db.name}`, defaultCheckpointName(new Date()))) || null;
    } else if (id === "describe") {
      input = await askText(`What ${db.name} is for`, db.about?.source === "description" ? escaped(db.about.text) : "");
    } else if (question !== null && !(await ask(question))) {
      input = null;
    }

    if (input === null) {
      prompt = CANCELLED;

      return;
    }

    // A job that finished while the list or the question was up may have changed the tree: ask again.
    draw();
    const fresh = actionsAt(rows[cursor.index]).find((candidate) => candidate.id === id);

    if (rows[cursor.index].name !== db.name || !fresh || fresh.locked) {
      prompt = CHANGED;

      return;
    }

    prompt = null;
    start(id, action.label, db, input, shown);
  };

  /** The row that is at `to` now, or the first or last one. */
  const cursorAt = (to: number): Cursor => {
    const index = Math.max(0, Math.min(rows.length - 1, to));

    return { index, name: rows[index]?.name ?? null };
  };

  const move = (to: number): void => {
    cursor = cursorAt(to);
  };

  /** /: only the databases whose name or work matches what is typed, until enter goes to one of them or esc back to the tree as it was. */
  const findDatabase = async (): Promise<void> => {
    prompt = null;
    // Keys that are pressed meanwhile wait: it only asks git, which takes a moment.
    const texts = await searchTexts(context.mainWorktreeRoot, tree.databases, tree.works);

    find = { cursor: { ...cursor }, field: { cursor: 0, value: "" }, texts };

    for (;;) {
      draw();
      const key = await terminal.readKey();

      if (isEnter(key) || isCancel(key)) {
        if (isEnter(key) && find.cursor.name !== null) {
          ({ cursor } = find);
        }

        find = null;

        return;
      }

      if (key.name === "up" || key.name === "down") {
        find.cursor = cursorAt(find.cursor.index + (key.name === "up" ? -1 : 1));
        continue;
      }

      const field = editField(find.field, key);
      const letters = lettersOf(field.value);

      if (letters !== lettersOf(find.field.value)) {
        // The best match of what is typed now, or the whole tree again.
        find.cursor = letters === "" ? { ...cursor } : { index: 0, name: null };
      }

      find.field = field;
    }
  };

  // Only now that there is something to show: until keys are read, ctrl+c has to end the program by itself.
  terminal.enter();

  // Not waited for: the view opens at once and the offer appears when the answer is in.
  void updates
    .available()
    .then((release) => {
      update = release?.version ?? null;

      if (update !== null) {
        draw();
      }
    })
    .catch(() => undefined);

  try {
    for (;;) {
      if (unseen !== null && (prompt === null || prompt === CANCELLED)) {
        [prompt, unseen] = [unseen, null];
      }

      draw();
      const key = await terminal.readKey();

      if (isQuit(key)) {
        // Leaving mid-copy would stop pg_dump/pg_restore half way: quitting waits, ctrl+c insists.
        if (jobs.length === 0 || (key.ctrl && key.name === "c")) {
          return jobs;
        }

        prompt = { kind: "status", text: "still running — wait for it to finish, or press ctrl+c to quit anyway", tone: "error" };
        continue;
      }

      const pageRows = Math.max(1, terminal.rows() - 6);

      if (key.sequence === "?") {
        await showPage(() => helpLines(terminal.color, terminal.columns()));
      } else if (key.sequence === "/") {
        await findDatabase();
      } else if (key.name === "v" && !key.ctrl && update !== null) {
        await offerUpdate();
      } else if (key.name === "i" && !key.ctrl && toolsIssue?.install) {
        await install();
      } else if (key.ctrl && key.name === "r") {
        // What other terminals, the desktop app or psql changed since this view last looked.
        // Not waited for: behind a running clone it takes as long as that does, and keys must keep working.
        void lookUp("reload", reload())
          .then(
            () => report(hint("reloaded")),
            (error: unknown) => report({ kind: "status", text: `reload failed: ${messageOf(error)}`, tone: "error" })
          )
          .then(draw);
      } else if (key.name === "escape") {
        prompt = null;
      } else if (key.name === "up" || key.name === "k") {
        move(cursor.index - 1);
      } else if (key.name === "down" || key.name === "j") {
        move(cursor.index + 1);
      } else if (key.name === "pageup") {
        move(cursor.index - pageRows);
      } else if (key.name === "pagedown") {
        move(cursor.index + pageRows);
      } else if (key.name === "home") {
        move(0);
      } else if (key.name === "end") {
        move(rows.length - 1);
      } else if (isEnter(key)) {
        const [db, shown] = [rows[cursor.index], ids];

        prompt = null;
        const action = await choose(db);

        if (action !== null) {
          await run(action, db, shown);
        }
      }
    }
  } finally {
    closed = true;
    clearInterval(ticker);
    terminal.leave();
  }
}

/** Bare `branchkit` on a terminal. */
export async function runInteractive(
  globals: Globals,
  io: Io,
  terminal: Terminal = processTerminal(io),
  /** A line the view opens with, in place of its own hint: what the setup before it just did. */
  opening?: string
): Promise<void> {
  // Each action reports through its own sink too (see interact). What still runs once the view is closed goes on here.
  let onEvent = silent;
  const context = await buildContext(globals, (event) => onEvent(event));
  let running: Job[] = [];

  try {
    running = await interact(context, terminal, opening);
  } finally {
    // A clone can't be stopped halfway, and until its last step the new database has no record of where it belongs.
    const clones = running.filter((job) => !job.usesTools);

    if (clones.length > 0) {
      const titles = clones.map((job) => job.activity.title).join(", ");

      onEvent = progress(io);
      await whileLoading(io, `finishing ${titles} (ctrl+c stops waiting)`, () => Promise.all(clones.map((job) => job.done)));
    }

    await context.dispose();
  }
}
