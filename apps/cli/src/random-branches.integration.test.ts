/**
 * Random work with branches, worktrees and two clones of a repo, on one server that has databases of others too: the real
 * `runCli()` against a real Postgres of its own (testcontainers) and real git. After each step every branch still has its own
 * data. Skipped without Docker. A longer run, or another one:
 *
 *   BRANCHES_RANDOM_SEEDS=100 BRANCHES_RANDOM_SEED=1000 vitest run random-branches
 */
import { createRandom } from "@branchkit/node/testing/merge-random-work";
import { describe, expect, it } from "vitest";

import { FOREIGN, RandomBranches } from "./testing/random-branches";
import { useShop } from "./testing/shop";
import { systemPgMajor } from "./testing/system-pg";

/** Four in a row from a multiple of four have every group of names and every kind of clone. These four find nearly every old bug that we put back. */
const SEEDS = Number(process.env.BRANCHES_RANDOM_SEEDS ?? 4);
const FIRST_SEED = Number(process.env.BRANCHES_RANDOM_SEED ?? 16);
const STEPS = 25;

const major = systemPgMajor();
// What it is about is the same on every Postgres, so the slow run on the oldest one goes without it.
const suite = major === null || major < 14 ? describe.skip : describe;

suite("random work with branches", () => {
  const shop = useShop(major as number);

  for (let seed = FIRST_SEED; seed < FIRST_SEED + SEEDS; seed++) {
    it(`keeps the data of each branch, seed ${seed}`, { timeout: 120_000 }, async () => {
      for (const name of ["shop_development", ...FOREIGN]) {
        await shop.sql(name === "shop_development" ? "SELECT 1" : `CREATE DATABASE "${name}"`);
        await shop.sql(`CREATE TABLE owner (who text); INSERT INTO owner VALUES ('${name}')`, name);
      }

      const work = new RandomBranches(shop, createRandom(seed), seed);

      for (let i = 0; i < STEPS; i++) {
        await work.step();
        await work.check();
      }

      expect(work.log).not.toHaveLength(0);
    });
  }
});
