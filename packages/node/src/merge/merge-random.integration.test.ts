/**
 * Random work on a base and on a branch of it, merged both ways over and over, and compared with
 * a second version of the rules (../testing/merge-oracle). It also cuts merges short, undoes them and
 * merges again. Skipped without Docker. A longer run, or on another server:
 *
 *   MERGE_TEST_URL=postgres://… MERGE_RANDOM_SECONDS=600 MERGE_RANDOM_SEED=1000 vitest run merge-random
 */
import { PrismaMigrationAdapter } from "@branchkit/core/adapters/prisma";
import { RefusalError } from "@branchkit/core/errors";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createConnector } from "../pg-client";
import { readShared } from "../shared-counters";
import { hasServer, killedAt, MergeDatabases, startServer, take, type Which } from "../testing/merge-databases";
import {
  countersAfter,
  deletedAfter,
  differences,
  keepBehind,
  mergeStates,
  nameOf,
  readState,
  type Rows,
  type State,
  type States,
} from "../testing/merge-oracle";
import { createRandom, LOG_WORK, ORACLE_SCHEMA, RANDOM_SCHEMA, RANDOM_WORK, type Random, UNSEEN_WORK } from "../testing/merge-random-work";
import type { MergePlan } from "./merge";
import { migrateStart } from "./start-schema";
import type { MergeSide } from "./state";

const SECONDS = Number(process.env.MERGE_RANDOM_SECONDS ?? 10);
const FIRST_SEED = Number(process.env.MERGE_RANDOM_SEED ?? 1);
const ROUNDS = 3;
const COMMIT = /^COMMIT$/;

const suite = hasServer() ? describe : describe.skip;

let server: Awaited<ReturnType<typeof startServer>> | undefined;

beforeAll(async () => {
  // The oldest version that branchkit supports. The other suites run on a newer one.
  server = hasServer() ? await startServer(13) : undefined;
}, 120_000);

afterAll(async () => {
  await server?.stop();
}, 120_000);

suite.each([
  { isShared: true, name: "ids from the base's counters" },
  { isShared: false, name: "ids of its own" },
])("random work, merged, in a branch with $name", ({ isShared }) => {
  let databases: MergeDatabases;

  beforeAll(async () => {
    databases = await MergeDatabases.create(server?.url as string, `random_${process.pid}`, RANDOM_SCHEMA, { isShared });
  }, 120_000);

  afterAll(async () => {
    await databases?.drop();
  }, 120_000);

  async function work(client: Client, random: Random, times: number, kinds = RANDOM_WORK): Promise<void> {
    for (let i = 0; i < times; i++) {
      await client.query(random.pick(kinds)(random)).catch(() => {});
    }

    if (random.chance(0.15)) {
      await client.query(random.pick(UNSEEN_WORK));
    }
  }

  /** citext keys are in lower case in the oracle. */
  const folded = (table: string, key: string[]): string[] => (table.startsWith("label") ? key.map((value) => value.toLowerCase()) : key);
  const hasKey = (table: string): boolean => (ORACLE_SCHEMA.tables.find((one) => nameOf(one) === table)?.key.length ?? 0) > 0;
  /** A row without a key is only called by its table here. */
  const rowName = (table: string, key: string[]): string => `${table} ${hasKey(table) ? JSON.stringify(folded(table, key)) : ""}`;
  const unique = (names: string[]): string[] => [...new Set(names)].sort();
  const rowsOf = (rows: { key: string[]; table: string }[]): string[] => unique(rows.map(({ key, table }) => rowName(table, key)));

  /** Every conflict as the oracle writes it. */
  const conflictsOf = ({ conflicts }: MergePlan): string[] =>
    unique(conflicts.map(({ key, kind, table }) => `${kind} ${rowName(table, key)}`));

  const isAboutData = (conflict: string): boolean => /^(both|changed|deleted|replaced)-/.test(conflict);

  interface Run {
    clients: Record<Which, Client>;
    count: (what: string, times?: number) => void;
    /** The rows that the branch deleted and base lost with them. */
    deleted: Set<string>;
    /** What each side had in the rows that the other could not take. */
    known: Record<MergeSide, Map<string, string>>;
    /** `table number` of every other row than the start's that is the same one in both databases, kept up here without asking the merge. */
    own: Record<MergeSide, Set<string>>;
    random: Random;
    /** Tables that base got something of from the branch, before another database took its place. */
    replaced: Set<string>;
    /** Tables that base got something of from the branch. */
    shared: Set<string>;
  }

  /** Random work on both sides, and one merge with all that can go wrong. False when it was refused, for a reason that is known. */
  async function runRound(progress: Run, round: string): Promise<boolean> {
    const { clients, count, known, own, random, replaced, shared } = progress;
    const read = (which: Which): Promise<State> => readState(clients[which], ORACLE_SCHEMA);
    const much = random.chance(0.2) ? 80 : 14;

    if (random.chance(0.15)) {
      count("replaced");
      await clients.base.end();
      await databases.replaceBase();
      clients.base = await databases.connect("base");
      own.base.clear();

      for (const name of shared) {
        replaced.add(name);
      }
    }

    await work(clients.branch, random, random.below(much));
    await work(clients.base, random, random.below(much));
    const from: MergeSide = random.chance(0.65) ? "branch" : "base";
    const into: MergeSide = from === "branch" ? "base" : "branch";
    const label = `${round}, ${from} into ${into}`;

    if (random.chance(0.3)) {
      await databases.forgetPoints();
    }

    const skip = random.chance(0.25) ? [random.pick(ORACLE_SCHEMA.tables), random.pick(ORACLE_SCHEMA.tables)].map(nameOf) : [];

    count("skipped", skip.length);

    const checkPoints = async (): Promise<void> => {
      const tables = ORACLE_SCHEMA.tables.map(({ name, schema = "public" }) => `"${schema}"."${name}"`);

      expect(await databases.lostChanges(clients, tables), label).toEqual([]);
      const { basePoint, branchPoint } = await databases.start();

      count("points", [basePoint, branchPoint].filter(Boolean).length);
    };

    const states = { source: await read(from), start: await read("start"), target: await read(into) };

    /** `table number` of the rows that a state has. */
    const numbersOf = (rows: State): Set<string> =>
      new Set(
        ORACLE_SCHEMA.tables.flatMap(({ counted, ...table }) =>
          counted ? [...(rows.get(nameOf(table))?.values() ?? [])].map(({ values }) => `${nameOf(table)} ${values[counted.column]}`) : []
        )
      );

    const lastOf = async (which: Which, sequence: string): Promise<bigint | null> => {
      const { rows } = await clients[which].query(`SELECT last_value, is_called FROM ${sequence}`);

      return rows[0].is_called ? BigInt(rows[0].last_value) : null;
    };

    const counters = async (which: Which): Promise<Map<string, bigint | null>> => {
      const last = new Map<string, bigint | null>();

      for (const table of ORACLE_SCHEMA.tables) {
        if (table.counted) {
          last.set(nameOf(table), await lastOf(which, table.counted.sequence));
        }
      }

      return last;
    };

    /** Those of the other columns, by sequence. */
    const otherCounters = async (which: Which): Promise<Map<string, bigint | null>> => {
      const last = new Map<string, bigint | null>();

      for (const { sequence } of ORACLE_SCHEMA.tables.flatMap((table) => table.counters ?? [])) {
        last.set(sequence, await lastOf(which, sequence));
      }

      return last;
    };

    const countersBefore = await otherCounters(into);
    const counting = await readShared(clients.branch);

    const sharedFrom = new Map(
      ORACLE_SCHEMA.tables.flatMap((table) => {
        const found = table.counted && counting.get(`"${table.schema ?? "public"}"."${table.name}"."${table.counted.column}"`);

        return found ? [[nameOf(table), BigInt(found)] as const] : [];
      })
    );

    expect(sharedFrom.size > 0).toBe(isShared);

    /** What the merge should do now. */
    const expected = async (
      side: "source" | "target" | null,
      now: States = states
    ): Promise<ReturnType<typeof keepBehind> & ReturnType<typeof mergeStates>> => {
      const kept = keepBehind(
        ORACLE_SCHEMA,
        now,
        own[into].union(numbersOf(now.start)),
        await counters(into),
        await counters(from),
        new Set(skip),
        sharedFrom
      );

      const memory = { deleted: progress.deleted, known: known[from], replaced: from === "base" ? replaced : new Set<string>() };
      const merged = mergeStates(ORACLE_SCHEMA, { ...now, source: kept.source }, side, memory);

      return { ...kept, ...merged, stayed: unique([...kept.stayed, ...merged.leftOut]) };
    };

    const merge = (side: "source" | "target" | null): ReturnType<MergeDatabases["merge"]> =>
      databases.merge(from, { skip, take: side === null ? undefined : take(side) });

    const checkRows = (got: MergePlan, wanted: Awaited<ReturnType<typeof expected>>): void => {
      expect({ held: rowsOf(got.held), stayed: rowsOf(got.stayed) }, label).toEqual({ held: wanted.held, stayed: wanted.stayed });
    };

    // Without a side to take: it merges when nothing clashes, else it names every conflict and changes nothing.
    let side: "source" | "target" | null = null;
    let wanted = await expected(null);
    const shown = await databases.plan(from, { skip });

    checkRows(shown, wanted);
    expect((await databases.plan(from, { skip })).digest, label).toBe(shown.digest);
    const ofData = wanted.conflicts.filter(isAboutData);

    if (ofData.length > 0) {
      expect(conflictsOf(shown).filter(isAboutData), label).toEqual(ofData);
    } else {
      expect(conflictsOf(shown), label).toEqual(wanted.conflicts);
    }

    if (wanted.conflicts.length > 0) {
      expect((await merge(null)).merged, label).toBe(false);
      expect(differences(states.target, await read(into)), label).toEqual([]);

      for (const row of wanted.free) {
        own[into].add(row);
      }

      side = random.pick(["source", "target", "target"]);
      wanted = await expected(side);
      count("conflicts", wanted.conflicts.length);
    }

    if (random.chance(0.15)) {
      // It dies before anything is written. The first COMMIT is that of the source, when it is read. The counters move between the two of the ids.
      const at = random.chance(0.5) ? COMMIT : /DELETE FROM branchkit_merge\.reserving/;
      const died = await killedAt(at, 1 + random.below(2), () => merge(side));

      expect(differences(states.target, await read(into)), label).toEqual([]);

      if (died) {
        count("killed early");

        for (const row of wanted.free) {
          own[into].add(row);
        }

        wanted = await expected(side);
      }
    }

    const isKilled = random.chance(0.15) && (await killedAt(COMMIT, 3, () => merge(side)));

    if (isKilled) {
      // The target is written, the start is not. Merging again only finishes that.
      count("killed late");
      await checkPoints();
      expect(differences(wanted.result, await read(into)), label).toEqual([]);

      for (const row of wanted.free) {
        own[into].add(row);
      }
    }

    const got = await merge(side).catch((error: unknown) => {
      if (error instanceof RefusalError && error.message.includes("took over a value")) {
        return null;
      }

      throw error;
    });

    if (got === null) {
      count("refused");
      expect(differences(states.target, await read(into)), label).toEqual([]);

      return false;
    }

    count("merges");
    expect(got.merged, label).toBe(true);
    expect(differences(wanted.result, await read(into)), label).toEqual([]);

    expect(await otherCounters(into), label).toEqual(
      countersAfter(ORACLE_SCHEMA, { source: wanted.start, start: states.start }, countersBefore, await otherCounters(from))
    );

    if (!isKilled) {
      checkRows(got, wanted);
      expect(conflictsOf(got), label).toEqual(wanted.conflicts);
    }

    count(
      "rows",
      got.tables.reduce((sum, { deleted, inserted, updated }) => sum + deleted + inserted + updated, 0)
    );

    count("stayed", got.stayed.length);
    count("held", got.held.length);
    count("left out", wanted.left.size);
    count("came back", wanted.conflicts.filter((conflict) => conflict.startsWith("replaced-added")).length);
    await checkPoints();
    // The start is now what the source is, without what stayed behind.
    expect(differences(wanted.start, await read("start")), label).toEqual([]);

    if (!isKilled && got.tables.length > 0 && random.chance(0.3)) {
      count("undone");

      if (random.chance(0.4)) {
        await killedAt(COMMIT, 1 + random.below(2), () => databases.undo(into));
        await checkPoints();
      }

      if (differences(states.target, await read(into)).length > 0) {
        await databases.undo(into);
      }

      expect(differences(states.target, await read(into)), label).toEqual([]);
      expect(differences(states.start, await read("start")), label).toEqual([]);
      await checkPoints();
      expect((await merge(side)).merged, label).toBe(true);
      expect(differences(wanted.result, await read(into)), label).toEqual([]);
      expect(differences(wanted.start, await read("start")), label).toEqual([]);
    }

    /** Keeps up what the merge has to remember, after one that did what `done` says. */
    const remember = (now: States, done: Awaited<ReturnType<typeof expected>>): void => {
      for (const row of done.free) {
        own[into].add(row);
      }

      // Should one that is only left in the target come back, it is the same row. A new base may never have had it, and of a
      // table that was left alone nothing is noted.
      const [inSource, inTarget] = [numbersOf(now.source), numbersOf(done.result)];

      for (const row of numbersOf(now.start).difference(inSource).intersection(inTarget)) {
        const [table] = row.split(" ");

        if (!skip.includes(table) && (from === "branch" || !replaced.has(table))) {
          own[from].add(row);
        }
      }

      const differs = (name: string): boolean =>
        differences(new Map([[name, done.start.get(name) as Rows]]), new Map([[name, now.start.get(name) as Rows]])).length > 0;

      for (const table of ORACLE_SCHEMA.tables.map(nameOf).filter((name) => !skip.includes(name))) {
        if (from === "base") {
          replaced.delete(table);
        } else if (differs(table)) {
          shared.add(table);
        }
      }

      progress.deleted = deletedAfter(ORACLE_SCHEMA, progress.deleted, now.start, done.start, from === "branch");
      // Of a table that was left alone, nothing is known now that was not before.
      const isSkipped = (row: string): boolean => skip.some((name) => row.startsWith(`${name} `));

      known[from] = new Map([...[...known[from]].filter(([row]) => isSkipped(row)), ...done.left]);
    };

    remember(states, wanted);

    // What was settled is settled, unless that could not be done as asked. A row can come over after all, when what was in
    // its way was left out as well.
    const now = { source: states.source, start: wanted.start, target: wanted.result };
    const after = await expected(null, now);
    const again = await databases.merge(from, { skip });

    checkRows(again, after);
    expect(conflictsOf(again), label).toEqual(after.conflicts);

    if (again.merged) {
      expect(differences(after.result, await read(into)), label).toEqual([]);
      expect(differences(after.start, await read("start")), label).toEqual([]);
      count("came later", again.tables.length);
      remember(now, after);
    } else {
      expect(differences(wanted.result, await read(into)), label).toEqual([]);
      count("asked again", after.conflicts.length);

      for (const row of after.free) {
        own[into].add(row);
      }
    }

    return true;
  }

  async function run(seed: number, stats: Record<string, number>): Promise<void> {
    await databases.reset();

    const clients = {
      base: await databases.connect("base"),
      branch: await databases.connect("branch"),
      start: await databases.connect("start"),
    };

    const count = (what: string, times = 1): void => {
      stats[what] = (stats[what] ?? 0) + times;
    };

    const progress: Run = {
      clients,
      count,
      deleted: new Set(),
      known: { base: new Map(), branch: new Map() },
      own: { base: new Set(), branch: new Set() },
      random: createRandom(seed),
      replaced: new Set(),
      shared: new Set(),
    };

    try {
      for (let round = 1; round <= ROUNDS; round++) {
        if (!(await runRound(progress, `seed ${seed}, round ${round}`))) {
          return;
        }
      }
    } finally {
      await Promise.all(Object.values(clients).map((client) => client.end()));
    }
  }

  it(
    "always gives what the rules say",
    async () => {
      const until = Date.now() + SECONDS * 1000;
      const stats: Record<string, number> = {};
      let seed = FIRST_SEED;

      for (; Date.now() < until; seed++) {
        await run(seed, stats);
      }

      if (process.env.MERGE_RANDOM_SECONDS) {
        console.log(`seeds ${FIRST_SEED} to ${seed - 1}: ${JSON.stringify(stats)}`);
      }

      expect(stats.merges).toBeGreaterThan(0);
    },
    (SECONDS + 60) * 1000
  );

  /** What a merge wrote, between `before` and `after`: of a row that was there, only the values that it changed. */
  function writtenBetween(before: State, after: State): string[] {
    const written = ORACLE_SCHEMA.tables.flatMap((table) => {
      const [old, now] = [before, after].map((state) => state.get(nameOf(table)) as Rows);

      return [...new Set([...old.keys(), ...now.keys()])].flatMap((key) => {
        const [was, is] = [old.get(key), now.get(key)];

        if (JSON.stringify(was) === JSON.stringify(is)) {
          return [];
        }

        // The later of two times is taken whatever else happens, so that is not a part of it.
        const values = Object.entries(is?.values ?? {}).filter(
          ([column, value]) => was === undefined || (was.values[column] !== value && column !== "updated_at")
        );

        return [JSON.stringify([nameOf(table), key, was !== undefined, (is?.count ?? 0) - (was?.count ?? 0), values])];
      });
    });

    return written.sort();
  }

  /** Whether a merge that writes something else, after a bit more work on one side, has another digest too. */
  async function compareDigests(seed: number, stats: Record<"other" | "same", number>): Promise<void> {
    const random = createRandom(seed);

    await databases.reset();
    const clients = { base: await databases.connect("base"), branch: await databases.connect("branch") };

    try {
      await work(clients.branch, random, 1 + random.below(14));
      await work(clients.base, random, random.below(14));
      const from = random.pick<MergeSide>(["base", "branch"]);
      const into = from === "branch" ? "base" : "branch";
      const options = { take: take(random.pick(["source", "target"])) };

      const mergeOnce = async (): Promise<{ digest: string; written: string[] }> => {
        const before = await readState(clients[into], ORACLE_SCHEMA);
        const { digest, tables } = await databases.merge(from, options);
        const written = writtenBetween(before, await readState(clients[into], ORACLE_SCHEMA));

        if (tables.length > 0) {
          await databases.undo(into);
        }

        return { digest, written };
      };

      const one = await mergeOnce();

      expect((await databases.plan(from, options)).digest, `seed ${seed}, again`).toBe(one.digest);
      await work(clients[random.pick<MergeSide>(["base", "branch"])], random, 1);
      const other = await mergeOnce();
      const isSame = one.digest === other.digest;

      stats[isSame ? "same" : "other"] += 1;

      if (isSame) {
        expect(other.written, `seed ${seed}`).toEqual(one.written);
      }
    } catch (error) {
      // As in `runRound`: a rule that the start can't follow.
      if (!(error instanceof RefusalError && error.message.includes("took over a value"))) {
        throw error;
      }
    } finally {
      await Promise.all(Object.values(clients).map((client) => client.end()));
    }
  }

  it(
    "has another digest whenever it writes something else",
    async () => {
      const until = Date.now() + (SECONDS * 1000) / 3;
      const stats = { other: 0, same: 0 };

      // On a busy computer the time can be over before there was one of each.
      for (let seed = FIRST_SEED; Date.now() < until || Math.min(stats.other, stats.same) === 0; seed++) {
        await compareDigests(seed, stats);
      }

      if (process.env.MERGE_RANDOM_SECONDS) {
        console.log(`digests: ${JSON.stringify(stats)}`);
      }
    },
    (SECONDS + 60) * 1000
  );

  /**
   * An undo after more work in the database that was merged into. By the rules it is a merge as well: of what the database was
   * before, into what it is now, as if both began with what the merge left there. Any conflict and it changes nothing.
   */
  async function undoAfterWork(seed: number, stats: Record<"refused" | "undone", number>): Promise<void> {
    const random = createRandom(seed);

    await databases.reset();
    const from = random.pick<MergeSide>(["base", "branch"]);
    const into = from === "branch" ? "base" : "branch";
    const clients = { from: await databases.connect(from), into: await databases.connect(into), start: await databases.connect("start") };
    const read = (client: Client): Promise<State> => readState(client, ORACLE_SCHEMA);

    try {
      await work(clients.from, random, 1 + random.below(14));
      await work(clients.from, random, random.below(3), LOG_WORK);
      await work(clients.into, random, random.below(14));
      const [source, began] = [await read(clients.into), await read(clients.start)];
      const { conflicts, tables } = await databases.merge(from, { take: take(random.pick(["source", "target"])) });

      if (conflicts.length + tables.length === 0) {
        return;
      }

      const start = await read(clients.into);

      await work(clients.into, random, random.below(10));
      await work(clients.into, random, random.below(3), LOG_WORK);
      const target = await read(clients.into);
      const nothing = { deleted: new Set<string>(), known: new Map<string, string>(), replaced: new Set<string>() };
      const wanted = mergeStates(ORACLE_SCHEMA, { source, start, target }, null, nothing);

      // Without a key a row can't be followed: one less of what the merge wrote can be a row that somebody changed.
      const isRecounted = ORACLE_SCHEMA.tables
        .filter(({ key }) => key.length === 0)
        .some((table) => {
          const [before, after, now] = [source, start, target].map((state) => state.get(nameOf(table)) as Rows);

          return [...new Set([...before.keys(), ...after.keys()])].some((row) => {
            const [was, merged, is] = [before, after, now].map((rows) => rows.get(row)?.count ?? 0);

            return was !== merged && is !== merged;
          });
        });

      const refusal = await databases.undo(into).then(
        () => null,
        (error: unknown) => error
      );

      const isRefused = isRecounted || wanted.conflicts.length > 0;

      if (isRefused) {
        expect(refusal, `seed ${seed}: ${wanted.conflicts.join(", ")}`).toMatchObject({ code: "CHANGED_SINCE_MERGE" });
      } else {
        expect(refusal, `seed ${seed}`).toBeNull();
        expect(differences(began, await read(clients.start)), `seed ${seed}`).toEqual([]);
        // However equal its rows are, a table without a key has as many fewer or more again as the merge made it have.
        const undone = await read(clients.into);

        for (const table of ORACLE_SCHEMA.tables.filter(({ key }) => key.length === 0)) {
          const [was, merged, is, now] = [source, start, target, undone].map((state) =>
            [...(state.get(nameOf(table)) as Rows).values()].reduce((sum, { count }) => sum + count, 0)
          );

          expect(now - is, `seed ${seed}`).toBe(was - merged);
        }
      }

      expect(differences(isRefused ? target : wanted.result, await read(clients.into)), `seed ${seed}`).toEqual([]);
      stats[isRefused ? "refused" : "undone"] += 1;
    } catch (error) {
      // As in `runRound`: a rule that the start can't follow.
      if (!(error instanceof RefusalError && error.message.includes("took over a value"))) {
        throw error;
      }
    } finally {
      await Promise.all(Object.values(clients).map((client) => client.end()));
    }
  }

  it(
    "takes back only what a merge wrote, and nothing when that changed again",
    async () => {
      const until = Date.now() + (SECONDS * 1000) / 3;
      const stats = { refused: 0, undone: 0 };

      for (let seed = FIRST_SEED; Date.now() < until || Math.min(stats.refused, stats.undone) === 0; seed++) {
        await undoAfterWork(seed, stats);
      }

      if (process.env.MERGE_RANDOM_SECONDS) {
        console.log(`undone: ${JSON.stringify(stats)}`);
      }
    },
    (SECONDS + 60) * 1000
  );

  /** The values in which `after` is not `before`, by table, row and column, and by content for a table without a key. */
  function changedValues(before: State, after: State): Set<string> {
    return new Set(
      ORACLE_SCHEMA.tables.flatMap((table) => {
        const [old, now] = [before, after].map((state) => state.get(nameOf(table)) as Rows);

        return [...new Set([...old.keys(), ...now.keys()])].flatMap((key) => {
          const [was, is] = [old.get(key), now.get(key)];

          if (table.key.length === 0) {
            return was?.count === is?.count ? [] : [JSON.stringify([nameOf(table), key])];
          }

          return table.columns
            .filter((column) => column !== "updated_at" && (!was || !is || was.values[column] !== is.values[column]))
            .map((column) => JSON.stringify([nameOf(table), key, column]));
        });
      })
    );
  }

  /** Several branches are merged into base, and one that is not the last is undone. What the later ones brought has to stay. */
  async function undoOlder(branches: MergeDatabases[], seed: number, stats: Record<"refused" | "undone", number>): Promise<void> {
    const label = `seed ${seed}`;
    const random = createRandom(seed);

    await branches[0].reset();
    const base = await branches[0].connect("base");

    const clients = await Promise.all(
      branches.map(async (one) => ({ branch: await one.connect("branch"), start: await one.connect("start") }))
    );

    const read = (client: Client): Promise<State> => readState(client, ORACLE_SCHEMA);

    try {
      const merges: { after: State; before: State; brought: Set<string>; mergedAt: string; number: number; start: State }[] = [];

      for (const [number, one] of branches.entries()) {
        const { branch, start } = clients[number];

        await work(branch, random, 1 + random.below(14));
        await work(branch, random, random.below(3), LOG_WORK);
        await work(base, random, random.below(4));
        const [before, began] = [await read(base), await read(start)];

        await one.merge("branch", { take: take(random.pick(["source", "target"])) });
        const [last] = await one.keptOfAll();

        if (last?.from === one.names.branch) {
          const brought = changedValues(began, await read(start));

          merges.push({ after: await read(base), before, brought, mergedAt: last.mergedAt, number, start: began });
        }
      }

      if (merges.length < 2) {
        return;
      }

      const listed = async (): Promise<string[]> => (await branches[0].keptOfAll()).map(({ mergedAt }) => mergedAt);
      const all = merges.map(({ mergedAt }) => mergedAt).toReversed();

      expect(await listed(), label).toEqual(all);

      const chosen = random.below(merges.length - 1);
      const { after, before, mergedAt, number, start } = merges[chosen];
      const target = await read(base);
      const wrote = changedValues(before, after);
      const later = merges.slice(chosen + 1).map(({ brought }) => brought);
      const nothing = { deleted: new Set<string>(), known: new Map<string, string>(), replaced: new Set<string>() };
      const wanted = mergeStates(ORACLE_SCHEMA, { source: before, start: after, target }, null, nothing);
      const changedAgain = changedValues(after, target);

      const isRefused =
        wanted.conflicts.length > 0 ||
        later.some((brought) => !wrote.isDisjointFrom(brought)) ||
        [...wrote].some((value) => !hasKey(JSON.parse(value)[0]) && changedAgain.has(value));

      const refusal = await branches[number].undo("base", mergedAt).then(
        () => null,
        (error: unknown) => error
      );

      const undone = await read(base);

      if (isRefused) {
        expect(refusal, label).toMatchObject({ code: "CHANGED_SINCE_MERGE" });
        expect(differences(target, undone), label).toEqual([]);
      } else {
        expect(refusal, label).toBeNull();
        expect(differences(wanted.result, undone), label).toEqual([]);
        expect(differences(start, await read(clients[number].start)), label).toEqual([]);
        const taken = changedValues(target, undone);

        expect(
          later.flatMap((brought) => [...brought.intersection(taken)]),
          label
        ).toEqual([]);
      }

      expect(await listed(), label).toEqual(all.filter((time) => isRefused || time !== mergedAt));
      stats[isRefused ? "refused" : "undone"] += 1;
    } catch (error) {
      // As in `runRound`: a rule that the start can't follow.
      if (!(error instanceof RefusalError && error.message.includes("took over a value"))) {
        throw error;
      }
    } finally {
      await Promise.all([base, ...clients.flatMap(({ branch, start }) => [branch, start])].map((client) => client.end()));
    }
  }

  it(
    "undoes a merge without anything that a later one of another branch brought",
    async () => {
      const one = await MergeDatabases.create(server?.url as string, `several_${process.pid}`, RANDOM_SCHEMA, { isShared });
      const branches = [one, await one.sibling(), await one.sibling()];
      const until = Date.now() + (SECONDS * 1000) / 3;
      const stats = { refused: 0, undone: 0 };

      for (let seed = FIRST_SEED; Date.now() < until || Math.min(stats.refused, stats.undone) === 0; seed++) {
        await undoOlder(branches, seed, stats);
      }

      if (process.env.MERGE_RANDOM_SECONDS) {
        console.log(`undone, not the last: ${JSON.stringify(stats)}`);
      }

      await one.drop();
    },
    (SECONDS + 60) * 1000
  );

  /** Migrations and people add rows to one table, with values so few that they are often alike. */
  async function mixRows(mixed: MergeDatabases, seed: number): Promise<void> {
    const random = createRandom(seed);

    await mixed.reset();
    const isEmpty = random.chance(0.3);

    if (isEmpty) {
      await mixed.run("all", "TRUNCATE roles RESTART IDENTITY");
    }

    const values = (): string => `('${random.pick(["a", "b", "c"])}', ${random.below(2)})`;
    /** What made the row with a number. */
    const madeBy = { base: new Map<unknown, string>(), branch: new Map<unknown, string>() };
    const changed = { base: new Set<unknown>(), branch: new Set<unknown>() };

    const add = async (side: MergeSide, who: string, rows: string[]): Promise<void> => {
      const added = await mixed.run(side, `INSERT INTO roles (name, level) VALUES ${rows.join(", ")} RETURNING id`);

      added.forEach(({ id }, i) => madeBy[side].set(id, `${who} ${i}`));
    };

    const people = async (times: number): Promise<void> => {
      for (let i = 0; i < times; i++) {
        const side = random.pick<MergeSide>(["base", "branch"]);
        const id = 1 + random.below(8);

        if (random.chance(0.5)) {
          await add(side, `${side} ${i} of ${times}`, [values()]);
        } else {
          const change = random.pick(["UPDATE roles SET name = 'b'", `UPDATE roles SET created_at = '203${i}-01-01'`, "DELETE FROM roles"]);

          await mixed.run(side, `${change} WHERE id = ${id}`);
          changed[side].add(id);
        }
      }
    };

    const migrations = new Map<string, string>();

    for (const name of ["one", "two"].slice(random.below(2))) {
      await people(random.below(5));
      const rows = Array.from({ length: 1 + random.below(3) }, values);
      // Some also write to a row that was there from the start, and leave what is in it alone.
      const touch = !isEmpty && random.chance(0.5) ? `UPDATE roles SET level = level WHERE id = ${1 + random.below(2)}` : "";

      migrations.set(name, `INSERT INTO roles (name, level) VALUES ${rows.join(", ")}; ${touch}`);

      for (const side of ["base", "branch"] as const) {
        await mixed.run(side, `INSERT INTO _prisma_migrations (migration_name, finished_at) VALUES ('${name}', NULL)`);
        await add(side, name, rows);
        await mixed.run(side, touch);
        await mixed.run(side, `UPDATE _prisma_migrations SET finished_at = now() WHERE migration_name = '${name}'`);
      }
    }

    await people(random.below(5));

    if (random.chance(0.3)) {
      const id = 1 + random.below(2);

      for (const [side, at] of [
        ["base", "2041-01-01"],
        ["branch", "2042-01-01"],
      ] as const) {
        await mixed.run(side, `UPDATE roles SET created_at = '${at}' WHERE id = ${id}`);
        changed[side].add(id);
      }
    }

    const adapter = Object.assign(new PrismaMigrationAdapter(), {
      locate: (_dirs: readonly string[], name: string) => Promise.resolve({ folder: "", madeAt: "", sql: migrations.get(name) ?? null }),
    });

    const { url } = mixed;

    await migrateStart(
      { histories: [{ adapter }], connectionString: url, connector: createConnector(url), dirs: ["."], onEvent: () => {} },
      await mixed.start(),
      mixed.names
    );

    const read = async (which: Which): Promise<Map<unknown, string>> =>
      new Map((await mixed.run(which, "SELECT id, name || level AS value FROM roles")).map(({ id, value }) => [id, String(value)]));

    const readSet = async (which: Which): Promise<Map<unknown, unknown>> =>
      new Map(
        (await mixed.run(which, "SELECT id, created_at::text AS at FROM roles WHERE created_at > '2030-01-01'")).map(({ at, id }) => [
          id,
          at,
        ])
      );

    const [base, branch, times] = [await read("base"), await read("branch"), await readSet("branch")];
    const timesBefore = await readSet("base");
    const { conflicts, stayed } = await mixed.merge("branch", { take: take("source") });

    const isAsked = (id: unknown): boolean =>
      conflicts.some((one) => one.key[0] === String(id) && one.values.some(({ column }) => column === "created_at"));

    const isNotAsked = (isEmpty ? [] : [1, 2]).filter(
      (id) => times.has(id) && timesBefore.has(id) && times.get(id) !== timesBefore.get(id) && !isAsked(id)
    );

    expect(isNotAsked, `seed ${seed}`).toEqual([]);
    const after = await read("base");
    const isMixedUp = [...base].filter(([id, value]) => after.get(id) !== value && madeBy.base.get(id) !== madeBy.branch.get(id));

    expect(isMixedUp, `seed ${seed}`).toEqual([]);
    const behind = new Set(stayed.map(({ key }) => key[0]));

    const isLost = [...branch].filter(
      ([id, value]) => madeBy.branch.get(id)?.startsWith("branch") && after.get(id) !== value && !behind.has(String(id))
    );

    expect(isLost, `seed ${seed}`).toEqual([]);
    // Which of two times somebody wrote shows from another row of that migration, which nobody changed.
    const timesAfter = await readSet("base");
    const nobodyChanged = [...branch.keys()].filter((id) => !changed.base.has(id) && !changed.branch.has(id));

    const isTimeLost = [...times].filter(([id, at]) => {
      const maker = madeBy.branch.get(id)?.split(" ")[0];
      const isSame = base.has(id) && !changed.base.has(id) && madeBy.base.get(id) === madeBy.branch.get(id);
      const canTell = maker === undefined || nobodyChanged.some((other) => madeBy.branch.get(other)?.split(" ")[0] === maker);

      return isSame && canTell && !behind.has(String(id)) && timesAfter.get(id) !== at;
    });

    expect(isTimeLost, `seed ${seed}`).toEqual([]);
  }

  it(
    "never takes a row that somebody added for one of a migration",
    async () => {
      const mixed = await MergeDatabases.create(
        server?.url as string,
        `mixed_${process.pid}`,
        `CREATE TABLE _prisma_migrations (migration_name text PRIMARY KEY, started_at timestamptz DEFAULT now(), finished_at timestamptz DEFAULT now(), rolled_back_at timestamptz);
          CREATE TABLE roles (id serial PRIMARY KEY, name text, level int, created_at timestamptz DEFAULT clock_timestamp()); INSERT INTO roles (name, level) VALUES ('a', 0), ('b', 0)`,
        { isShared }
      );

      const until = Date.now() + (SECONDS * 1000) / 3;

      for (let seed = FIRST_SEED; Date.now() < until; seed++) {
        await mixRows(mixed, seed);
      }

      await mixed.drop();
    },
    (SECONDS + 60) * 1000
  );
});
