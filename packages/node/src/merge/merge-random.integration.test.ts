/**
 * Random work on a base and on a branch of it, merged both ways over and over, and compared with
 * a second version of the rules (../testing/merge-oracle). It also cuts merges short, undoes them and
 * merges again. Skipped without Docker. A longer run, or on another server:
 *
 *   MERGE_TEST_URL=postgres://… MERGE_RANDOM_SECONDS=600 MERGE_RANDOM_SEED=1000 vitest run merge-random
 */
import { RefusalError } from "@branchkit/core/errors";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { hasServer, MergeDatabases, startServer, take, type Which } from "../testing/merge-databases";
import { differences, keepBehind, mergeStates, nameOf, readState, type State } from "../testing/merge-oracle";
import { createRandom, ORACLE_SCHEMA, RANDOM_SCHEMA, RANDOM_WORK, type Random, UNSEEN_WORK } from "../testing/merge-random-work";
import type { MergePlan } from "./merge";
import type { MergeSide } from "./state";

const SECONDS = Number(process.env.MERGE_RANDOM_SECONDS ?? 15);
const FIRST_SEED = Number(process.env.MERGE_RANDOM_SEED ?? 1);
const ROUNDS = 3;

const suite = hasServer() ? describe : describe.skip;

suite("random work, merged", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let databases: MergeDatabases;

  beforeAll(async () => {
    server = await startServer();
    databases = await MergeDatabases.create(server.url, `random_${process.pid}`, RANDOM_SCHEMA);
  }, 120_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await databases?.drop();
    await server?.stop();
  }, 120_000);

  async function work(client: Client, random: Random, times: number): Promise<void> {
    for (let i = 0; i < times; i++) {
      await client.query(random.pick(RANDOM_WORK)(random)).catch(() => {});
    }
    if (random.chance(0.15)) {
      await client.query(random.pick(UNSEEN_WORK));
    }
  }

  /** Runs `fn` as if the process died when it was about to commit for the `nth` time; true when it got that far. */
  async function killedAt(nth: number, fn: () => Promise<unknown>): Promise<boolean> {
    const query = Client.prototype.query;
    let commits = 0;
    let died = false;
    const spy = vi.spyOn(Client.prototype, "query").mockImplementation(function kill(this: Client, ...args: unknown[]) {
      if (args[0] === "COMMIT" || died) {
        commits += 1;
        if (commits >= nth) {
          died = true;
          throw new Error("killed");
        }
      }
      return Reflect.apply(query, this, args);
    } as never);
    try {
      await fn();
    } catch (error) {
      if (!died) {
        throw error;
      }
    } finally {
      spy.mockRestore();
    }
    return died;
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
  const isAboutData = (conflict: string): boolean => /^(both|changed|deleted)-/.test(conflict);

  interface Run {
    clients: Record<Which, Client>;
    count: (what: string, times?: number) => void;
    /** `table number` of every row that is the same one in both databases, kept up here without asking the merge. */
    own: Record<MergeSide, Set<string>>;
    random: Random;
  }

  /** Random work on both sides, and one merge with all that can go wrong. False when it was refused, for a reason that is known. */
  async function runRound({ clients, count, own, random }: Run, round: string): Promise<boolean> {
    const read = (which: Which): Promise<State> => readState(clients[which], ORACLE_SCHEMA);
    const much = random.chance(0.2) ? 80 : 14;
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
    for (const { counted, ...table } of ORACLE_SCHEMA.tables) {
      for (const { values } of counted ? (states.start.get(nameOf(table))?.values() ?? []) : []) {
        own.base.add(`${nameOf(table)} ${values[(counted as NonNullable<typeof counted>).column]}`);
        own.branch.add(`${nameOf(table)} ${values[(counted as NonNullable<typeof counted>).column]}`);
      }
    }
    const counters = async (which: Which): Promise<Map<string, bigint | null>> => {
      const last = new Map<string, bigint | null>();
      for (const table of ORACLE_SCHEMA.tables) {
        if (table.counted) {
          const { rows } = await clients[which].query(`SELECT last_value, is_called FROM ${table.counted.sequence}`);
          last.set(nameOf(table), rows[0].is_called ? BigInt(rows[0].last_value) : null);
        }
      }
      return last;
    };
    /** What the merge should do now. */
    const expected = async (side: "source" | "target" | null): Promise<ReturnType<typeof keepBehind> & ReturnType<typeof mergeStates>> => {
      const kept = keepBehind(ORACLE_SCHEMA, states, own[into], await counters(into), await counters(from), new Set(skip));
      return { ...kept, ...mergeStates(ORACLE_SCHEMA, { ...states, source: kept.source }, side) };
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
      // It dies before anything is written. The first COMMIT is that of the source, when it is read.
      const died = await killedAt(1 + random.below(2), () => merge(side));
      expect(differences(states.target, await read(into)), label).toEqual([]);
      if (died) {
        count("killed early");
        for (const row of wanted.free) {
          own[into].add(row);
        }
        wanted = await expected(side);
      }
    }
    const isKilled = random.chance(0.15) && (await killedAt(3, () => merge(side)));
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
    for (const row of wanted.free) {
      own[into].add(row);
    }
    await checkPoints();
    // The start is now what the source is, without what stayed behind.
    expect(differences(wanted.source, await read("start")), label).toEqual([]);

    if (!isKilled && got.tables.length > 0 && random.chance(0.3)) {
      count("undone");
      if (random.chance(0.4)) {
        await killedAt(1 + random.below(2), () => databases.undo(into));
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
      expect(differences(wanted.source, await read("start")), label).toEqual([]);
    }
    const again = await databases.merge(from, { skip });
    expect({ conflicts: again.conflicts, tables: again.tables }, label).toEqual({ conflicts: [], tables: [] });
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
    const state: Run = { clients, count, own: { base: new Set(), branch: new Set() }, random: createRandom(seed) };
    try {
      for (let round = 1; round <= ROUNDS; round++) {
        if (!(await runRound(state, `seed ${seed}, round ${round}`))) {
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
});
