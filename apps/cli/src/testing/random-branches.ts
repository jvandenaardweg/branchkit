/**
 * Random work with branches, worktrees and a second clone, next to what is known about it: which branch has a database, and so
 * which data it has to find there again.
 */
import { copyFileSync, lstatSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Random } from "@branchkit/node/testing/merge-random-work";

import type { Ran } from "./project";
import type { useShop } from "./shop";

/** The databases that are somebody else's: their names are those of branches in {@link NAMES}, and of the snapshot. */
export const FOREIGN = ["shop_dev_tools", "shop_dev_tools_snapshot", "shop_dev_fix_pay", "shop_dev_add_cart_shadow"];

const LONG = "feature/checkout-with-saved-payment-methods-and-coupon-codes";

/**
 * Names that a database's can't have as they are, that look like another kind of database, or that only differ in what is lost. The
 * ones in a group can get in each other's way, so a run is with one group and a few others: few enough to see a name come back.
 */
const NAMES = [
  [LONG, `${LONG}-csv`, `${LONG}-pdf`],
  ["add-cart", "add_cart", "Add-Cart", "add/cart", "add-cart-shadow", "add-cart-bak-20261229081843"],
  ["fix-pay", "tools", "tools-snapshot", "snapshot", "development", "dev"],
  ["1", "ünï-cödé", "日本", "it's", 'a"b', "$(id)", "a%20b"],
];

interface Branch {
  clone: Clone;
  /** Where its database was made. */
  home: Place | null;
  /** Whether it has a database, whatever that is called. */
  hasDb: boolean;
  /** What is in that database, and in no other one that is in use. */
  id: string;
  /** Its clone was moved after its database was made. Then what is recorded leads to a folder that is gone, or to several. */
  isMoved: boolean;
  isProtected: boolean;
  /** Its database was another clone's before, and that clone can go on with it. */
  isShared: boolean;
  name: string;
  /** Also those from before it was renamed. */
  names: Set<string>;
}

interface Place {
  branch: Branch | null;
  path: string;
}

interface Clone {
  /** Folders that are gone without git knowing it. */
  absent: Place[];
  /** Of every branch there ever was. */
  ids: Set<string | null>;
  branches: Branch[];
  /** The first one is the folder that was cloned. */
  places: Place[];
}

/** Whether a folder has the database of `branch`. The one that was cloned stays on the base until `new` there. */
const isOf =
  (branch: Branch) =>
  (place: Place): boolean =>
    place === branch.home || (place.branch === branch && place !== branch.clone.places[0]);

type Step = (clone: Clone) => unknown;

type Shop = ReturnType<typeof useShop>;

/** What a command can end with when the work before it makes it impossible. Any other end is a bug. */
const REFUSALS = new Set([
  "ALREADY_EXISTS",
  "BAD_NAME",
  "DETACHED_HEAD",
  "HAS_OWN_DATABASE",
  "NAME_TAKEN",
  "NO_CHECKPOINT",
  "NO_DATABASE",
  "NOT_A_BRANCH_DATABASE",
  "PRIMARY_CHECKOUT",
  "PROTECTED",
  "USED_ELSEWHERE",
]);

/** How a clone can look to git. `made` clones `from` into `to`, and gives the folder that people work in. */
const SHAPES: ((git: Shop["git"], from: string, to: string) => string)[] = [
  (git, from, to) => {
    git(from, "clone", "-q", from, to);

    return to;
  },
  // A repo without a checkout, and only worktrees around it. What they all use is beside git's own files.
  (git, from, to) => {
    git(from, "clone", "-q", "--bare", from, `${to}.git`);
    copyFileSync(join(from, ".env"), join(`${to}.git`, ".env"));
    git(`${to}.git`, "worktree", "add", "-q", to, "main");

    return to;
  },
  // Its `.git` is a file, and so is that of each worktree.
  (git, from, to) => {
    git(from, "init", "-q", to);
    git(to, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", from, "app");

    return join(to, "app");
  },
  // Its branches are not files (with a git from before 2.47 they are), and nothing is ready for hooks.
  (git, from, to) => {
    git(from, "-c", "init.defaultRefFormat=reftable", "clone", "-q", "--template=", from, to);

    return to;
  },
];

const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

export class RandomBranches {
  /** What was done, for when it goes wrong. */
  readonly log: string[] = [];
  readonly counts = new Map<string, number>();
  private readonly clones: Clone[];
  /** The data of branches that were deleted, and the names they had: only a new branch with such a name gets it back. */
  private readonly deleted = new Map<string, Branch>();
  /** The data of protected branches that were deleted: nothing may drop it. */
  private readonly locked = new Set<string>();
  private readonly deck: Step[] = [];
  private made = 0;
  private readonly names: string[];
  /** Every name that a branch had, in the order they got it. */
  private readonly used: string[] = [];

  private readonly random: Random;
  private readonly shop: Shop;

  constructor(shop: Shop, random: Random, seed: number) {
    this.random = random;
    this.names = [...NAMES[seed % NAMES.length], random.pick(NAMES.flat()), random.pick(NAMES.flat())];
    this.shop = shop;

    const primary = (path: string): Clone => ({ absent: [], branches: [], ids: new Set(), places: [{ branch: null, path }] });
    // Not `seed % 4`, as for the names: then each name would go with one shape only.
    const second = SHAPES[(seed + Math.floor(seed / NAMES.length)) % SHAPES.length](shop.git, shop.repo, join(shop.tmp, "second"));

    copyFileSync(join(shop.repo, ".env"), join(second, ".env"));
    this.clones = [primary(shop.repo), primary(second)];
  }

  /** One random thing that git or Branchkit goes along with. */
  async step(): Promise<void> {
    const done = this.log.length;

    for (let next = 0; this.log.length === done; next++) {
      if (next >= this.deck.length) {
        this.deck.push(...this.shuffled());
      }

      const step = this.deck[next];

      await step(this.random.pick(this.clones));

      // One that could do nothing now stays for later.
      if (this.log.length > done) {
        this.deck.splice(next, 1);
      }
    }
  }

  /** Every kind of step in a random order, as often as its weight. A draw for each step would leave some out of a short run. */
  private shuffled(): Step[] {
    const steps: [number, (clone: Clone, place: Place) => unknown][] = [
      [5, (clone) => this.addWorktree(clone)],
      [3, (clone, place) => this.checkoutNew(clone, place)],
      [2, (clone, place) => this.goOn(clone, place)],
      [4, (clone, place) => this.switchTo(clone, place)],
      [3, (clone) => this.rename(clone)],
      [2, (clone) => this.deleteBranch(clone)],
      [2, (clone, place) => this.removeWorktree(clone, place)],
      [2, (clone, place) => this.moveWorktree(clone, place)],
      [3, (clone) => this.moveClone(clone)],
      [9, (_, place) => this.create(place)],
      [2, (_, place) => this.reset(place)],
      [2, (_, place) => this.checkpoint(place)],
      [2, (_, place) => this.remove(place)],
      [2, (_, place) => this.prune(place)],
      [5, (clone, place) => this.finish(clone, place)],
      [2, (_, place) => this.protect(place)],
      [2, (clone) => this.createTwice(clone)],
      [3, (_, place) => this.duringRebase(place)],
    ];

    const left = steps.flatMap(([weight, run]) =>
      Array.from({ length: weight }, (): Step => (clone) => run(clone, this.random.pick(clone.places)))
    );

    return Array.from({ length: left.length }, () => left.splice(this.random.below(left.length), 1)[0]);
  }

  /** Every checkout is on the database of its branch, and everything that is somebody's is still there. */
  async check(): Promise<void> {
    const dbs = (await this.shop.sql("SELECT datname FROM pg_database WHERE datname LIKE 'shop%' ORDER BY datname")).map(({ datname }) =>
      String(datname)
    );

    const owners = new Map(await Promise.all(dbs.map(async (db) => [db, await this.ownerOf(db)] as const)));

    for (const name of ["shop_development", ...FOREIGN]) {
      this.assert(owners.get(name) === name, `${name} has the data of ${String(owners.get(name))}`);
    }

    for (const id of this.locked) {
      this.assert([...owners.values()].includes(id), `the protected ${id} is gone`);
    }

    for (const clone of this.clones) {
      for (const branch of clone.branches.filter(({ hasDb }) => hasDb)) {
        const found = dbs.filter((db) => owners.get(db) === branch.id);

        this.assert(found.length === 1, `${branch.name} (${branch.id}) has ${found.length} databases: ${found.join(", ")}`);
      }

      for (const place of clone.places) {
        await this.checkPlace(clone, place, owners);
      }
    }
  }

  /** What `status` says of a folder is the database with the data of its branch. `owners`: whose data each database has. */
  private async checkPlace({ ids, places }: Clone, place: Place, owners: ReadonlyMap<string, string | null>): Promise<void> {
    const { branch, path } = place;
    const { out } = await this.run(path, "status");
    const { code, database = null } = JSON.parse(out) as { code?: string; database?: string | null };
    const own = database === null ? null : (owners.get(database) ?? null);
    const expected = branch?.hasDb ? branch.id : null;

    // On no branch, a worktree goes on with the database that was made for it. And a name that a branch makes can lead to one
    // that is nobody's any more, also of another clone.
    if ((branch === null && ids.has(own)) || (expected === null && own?.startsWith("data ") && !this.isUsed(own))) {
      return;
    }

    // Several were made for this folder.
    if (code === "DETACHED_HEAD") {
      this.assert(branch === null, `status in ${path} says that it is on no branch: ${out}`);

      return;
    }

    // Refused: something else has the name that this branch makes.
    if (code === "NAME_TAKEN") {
      this.assert(branch !== null && this.isTaken(branch.name), `status in ${path} says that a name is taken that is free: ${out}`);

      return;
    }

    // The folder that was cloned stays on the base until `new` there.
    const isOnBase = own === "shop_development" && (expected === null || (place === places[0] && branch?.home !== place));

    this.assert(
      isOnBase || own === expected,
      `${path} is on ${String(branch?.name)} and has to use the data of ${String(expected)}, but status says ${String(own)}: ${out}`
    );
  }

  /** Whether a checkout, or the branch it was made for, still has the data `id`: then nothing else may take it. */
  private isUsed(id: string, evenMoved = false): boolean {
    return this.clones.some(({ branches, places }) =>
      branches.some(
        (branch) => branch.id === id && branch.hasDb && !branch.isShared && (evenMoved || !branch.isMoved) && places.some(isOf(branch))
      )
    );
  }

  /** Whether `prune` has to leave the data `id` alone: also when it is protected, or when a folder may only be away. */
  private isKept(id: string): boolean {
    return this.clones.some(({ absent, branches }) =>
      branches.some(
        (branch) => branch.id === id && branch.hasDb && (this.isUsed(id, true) || branch.isProtected || absent.some(isOf(branch)))
      )
    );
  }

  /** Whether another database can have the name that the one of a branch `name` gets. */
  private isTaken(name: string): boolean {
    const slug = slugOf(name);
    const made = this.used.filter((one) => slugOf(one) === slug);

    return made.length > 1 || FOREIGN.includes(`shop_dev_${slug}`) || /_(?:shadow|bak_\d+)$/.test(slug);
  }

  private assert(isRight: boolean, what: string): void {
    if (!isRight) {
      throw new Error(`${what}\n\n${this.log.join("\n")}`);
    }
  }

  private async ownerOf(db: string): Promise<string | null> {
    const rows = await this.shop.sql("SELECT who FROM owner", db).catch(() => []);

    return rows.length === 0 ? null : String(rows[0].who);
  }

  /** Runs a command that has to work, or to be refused for a reason that this work can give. */
  private async run(path: string, ...argv: string[]): Promise<Ran> {
    // A hook of git has these, for the repo that it runs in. That can be another one than the command is for.
    const inHook = this.random.chance(0.2)
      ? { GIT_DIR: join(this.random.pick(this.clones).places[0].path, ".git"), GIT_INDEX_FILE: "gone" }
      : {};

    Object.assign(process.env, inHook);
    const ran = await this.shop.cli([...argv, "--worktree", path, "--json"]);

    delete process.env.GIT_DIR;
    delete process.env.GIT_INDEX_FILE;

    const code = ran.code === 0 ? "" : (JSON.parse(ran.out) as { code: string }).code;

    if (argv[0] !== "status") {
      this.note(`branchkit ${argv.join(" ")}`, `${path} ${code}`);
    }

    this.assert(
      code !== "NAME_TAKEN" ||
        this.clones.some(({ places }) => places.some((place) => place.path === path && place.branch && this.isTaken(place.branch.name))),
      `branchkit ${argv.join(" ")} in ${path} says that a name is taken that is free: ${ran.out}`
    );

    this.assert(ran.code === 0 || REFUSALS.has(code), `branchkit ${argv.join(" ")} in ${path} failed: ${ran.out}`);

    return ran;
  }

  private note(what: string, where: string): void {
    this.log.push(`${what}  [${where}]`);
    this.counts.set(what.split(" ").slice(0, 2).join(" "), (this.counts.get(what.split(" ").slice(0, 2).join(" ")) ?? 0) + 1);
  }

  /** False when git won't, as for a name that another branch has. */
  private git(path: string, ...args: string[]): boolean {
    try {
      this.shop.git(path, ...args);
      this.note(`git ${args.join(" ")}`, path);

      return true;
    } catch {
      return false;
    }
  }

  private newBranch(clone: Clone, name: string): Branch {
    const branch = {
      clone,
      hasDb: false,
      home: null,
      id: `data ${(this.made += 1)}`,
      isMoved: false,
      isProtected: false,
      isShared: false,
      name,
      names: new Set([name]),
    };

    this.used.push(name);
    clone.branches.push(branch);
    clone.ids.add(branch.id);

    return branch;
  }

  /** The branches that no folder is on. */
  private idle({ branches, places }: Clone): Branch[] {
    return branches.filter((branch) => places.every((place) => place.branch !== branch));
  }

  private addWorktree(clone: Clone, name = this.random.pick(this.names)): Place | undefined {
    const path = join(this.shop.tmp, `wt${(this.made += 1)}`);
    const known = clone.branches.find((branch) => branch.name === name);

    if (
      clone.places.length >= 4 ||
      !this.git(clone.places[0].path, "worktree", "add", "-q", ...(known ? [path, name] : ["-b", name, path]))
    ) {
      return;
    }

    const place = { branch: known ?? this.newBranch(clone, name), path };

    clone.places.push(place);

    return place;
  }

  private checkoutNew(clone: Clone, place: Place): void {
    const name = this.random.pick(this.names);

    if (this.git(place.path, "checkout", "-q", "-b", name)) {
      place.branch = this.newBranch(clone, name);
    }
  }

  /** The next branch in the same folder, without the last one. That is not a rename, so it doesn't get its database. */
  private async goOn(clone: Clone, place: Place): Promise<void> {
    const { branch } = place;

    if (!branch?.hasDb) {
      return;
    }

    this.checkoutNew(clone, place);
    this.deleteBranch(clone, branch);
    await this.create(place);
  }

  private switchTo(clone: Clone, place: Place): void {
    const branch = this.random.pick([null, ...this.idle(clone)]);

    if (this.git(place.path, "checkout", "-q", ...(branch === null ? ["--detach"] : [branch.name]))) {
      place.branch = branch;
    }
  }

  private rename(clone: Clone): void {
    // Mostly one that has something to lose.
    const own = clone.branches.filter(({ hasDb }) => hasDb);
    const branch = this.random.pick([null, ...(own.length > 0 ? own : clone.branches)]);
    const name = this.random.pick(this.names);

    if (!(branch !== null && this.git(clone.places[0].path, "branch", "-m", branch.name, name))) {
      return;
    }

    branch.name = name;
    branch.names.add(name);
    this.used.push(name);
  }

  private deleteBranch(clone: Clone, branch: Branch | undefined = this.idle(clone)[0]): void {
    if (!(branch !== undefined && this.idle(clone).includes(branch) && this.git(clone.places[0].path, "branch", "-q", "-D", branch.name))) {
      return;
    }

    clone.branches = clone.branches.filter((one) => one !== branch);
    this.deleted.set(branch.id, branch);

    if (branch.hasDb && branch.isProtected) {
      this.locked.add(branch.id);
    }
  }

  private removeWorktree(clone: Clone, place: Place): void {
    if (place === clone.places[0]) {
      return;
    }

    if (this.random.chance(0.3)) {
      rmSync(place.path, { recursive: true });
      this.note("rm -rf", place.path);

      // Until then git says that the folder is only away, as on a disk that is not mounted.
      if (this.random.chance(0.5)) {
        this.git(clone.places[0].path, "worktree", "prune");
        clone.absent = [];
      } else {
        clone.absent.push(place);
      }
    } else {
      this.git(clone.places[0].path, "worktree", "remove", "--force", place.path);
    }

    clone.places = clone.places.filter((one) => one !== place);
  }

  /** The work on a branch is done: its folder goes, often the branch too, somebody cleans up, and later the name is used again. */
  private async finish(clone: Clone, place: Place): Promise<void> {
    const { branch } = place;

    if (branch === null || !branch.hasDb || place === clone.places[0]) {
      return;
    }

    if (this.random.chance(0.3)) {
      await this.protect(place);
    }

    this.removeWorktree(clone, place);

    if (this.random.chance(0.7)) {
      this.deleteBranch(clone, branch);
    }

    if (this.random.chance(0.7)) {
      await this.prune(clone.places[0]);
      await this.check();
    }

    const added = this.addWorktree(clone, branch.name);

    if (added) {
      await this.create(added);
    }
  }

  private moveWorktree(clone: Clone, place: Place): void {
    const path = join(this.shop.tmp, `wt${(this.made += 1)}`);

    if (place !== clone.places[0] && this.git(clone.places[0].path, "worktree", "move", place.path, path)) {
      place.path = path;
    }
  }

  /** The whole folder gets another name, and git is told where its worktrees are now. */
  private moveClone(clone: Clone): void {
    const [primary, ...others] = clone.places;

    // Of a submodule and of worktrees around a bare repo, it is not one folder that moves.
    if (!lstatSync(join(primary.path, ".git")).isDirectory()) {
      return;
    }

    const path = join(this.shop.tmp, `clone${(this.made += 1)}`);

    renameSync(primary.path, path);
    primary.path = path;
    this.git(path, "worktree", "repair", ...others.map((place) => place.path));

    for (const branch of [...clone.branches, ...this.deleted.values()]) {
      branch.isMoved ||= branch.clone === clone;
    }

    // What is recorded of a branch has the old folder in it, and now its old name too.
    if (this.random.chance(0.5)) {
      this.rename(clone);
    }
  }

  /** What a new copy has is the base's, or that of the branch it was forked from. From now on it is this branch's. */
  private async claim({ id }: Branch, db: string): Promise<void> {
    await this.shop.sql(`UPDATE owner SET who = '${id}'`, db);
  }

  private async create(place: Place): Promise<void> {
    const { branch, path } = place;

    if (branch === null) {
      return;
    }

    const source = this.random.chance(0.2) ? branch.clone.places.find((one) => one !== place && one.branch?.hasDb)?.branch : undefined;
    const ran = await this.run(path, "new", ...(source ? ["--from", source.name] : []));

    if (ran.code !== 0) {
      return;
    }

    const { created, database } = JSON.parse(ran.out) as { created: boolean; database: string };

    if (created) {
      this.assert(!branch.hasDb, `${branch.name} had a database, and new made another one`);
      await this.claim(branch, database);
    } else if (!branch.hasDb) {
      await this.takeOver(branch, database);
    }

    Object.assign(branch, { hasDb: true, home: place, isMoved: !created && branch.isMoved });
  }

  /** Two agents that start at the same moment, each in a worktree of its own. */
  private async createTwice(clone: Clone): Promise<void> {
    // Then the first one makes it, and the other one has to wait for that.
    await this.shop.sql("DROP DATABASE IF EXISTS shop_snapshot");
    this.addWorktree(clone);
    this.addWorktree(clone);
    const [one, two] = clone.places.slice(1).filter(({ branch }) => branch !== null && !branch.hasDb);

    await Promise.all([one, two].map((place) => place && this.create(place)));
  }

  /** Halfway a rebase git says that the checkout is on no branch, and it still is on this one. */
  private async duringRebase(place: Place): Promise<void> {
    if (
      place.branch === null ||
      !this.git(
        place.path,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "sequence.editor=echo break >",
        "rebase",
        "-q",
        "-i",
        "--root"
      )
    ) {
      return;
    }

    await this.create(place);
    await this.check();
    this.git(place.path, "rebase", "--abort");
  }

  /** `branch` got a database that was there already. That has to be one that nobody has any more. */
  private async takeOver(branch: Branch, db: string): Promise<void> {
    const id = String(await this.ownerOf(db));

    // Only the clone that a branch was in knows its names, and not when there is one with that name again.
    const gone = this.deleted.get(id);
    const isKnown = gone?.clone === branch.clone && !gone.isMoved && !branch.clone.branches.some(({ name }) => gone.names.has(name));
    const isAnothers = isKnown && !gone.names.has(branch.name);

    this.assert(id.startsWith("data ") && !this.isUsed(id) && !isAnothers, `new gave ${db} to ${branch.name}, with the data of ${id}`);

    for (const other of this.clones.flatMap(({ branches }) => branches).filter((one) => one.id === id)) {
      other.hasDb = false;
      branch.isShared ||= other.isShared || other.isMoved || other.clone !== branch.clone;
    }

    branch.isShared ||= gone !== undefined && (gone.isShared || gone.isMoved || gone.clone !== branch.clone);
    this.locked.delete(id);
    await this.claim(branch, db);
  }

  private async reset(place: Place): Promise<void> {
    const ran = await this.run(place.path, "reset", "--yes");
    const branch = place.branch ?? (ran.code === 0 ? await this.goneAt(place) : undefined);

    if (ran.code !== 0 || branch === undefined) {
      return;
    }

    this.assert(!branch.isProtected, `${branch.name} is protected`);
    await this.claim(branch, (JSON.parse(ran.out) as { database: string }).database);
    branch.hasDb = true;
  }

  private async checkpoint({ branch, path }: Place): Promise<void> {
    if (branch?.hasDb && (await this.run(path, "checkpoint", "save", `c${this.made}`)).code === 0) {
      await this.run(path, "checkpoint", "restore", `c${this.made}`, "--yes");
    }
  }

  private async remove(place: Place): Promise<void> {
    const { branch, path } = place;
    const ran = await this.run(path, "rm", "--yes");

    if (ran.code !== 0 || !(JSON.parse(ran.out) as { dropped: boolean }).dropped) {
      return;
    }

    const own = branch?.hasDb ? branch : ((await this.goneAt(place)) ?? (await this.goneShared()));

    this.assert(own?.hasDb === true && !own.isProtected, `rm in ${path} dropped a database that it must not`);
    Object.assign(own as Branch, { hasDb: false });
  }

  /** On no branch, a worktree has the database that was made there, also when that branch was deleted. */
  private async goneAt(place: Place): Promise<Branch | undefined> {
    const left = await this.owners();
    const all = [...this.clones.flatMap(({ branches }) => branches), ...this.deleted.values()];

    return all.find(({ hasDb, home, id }) => hasDb && home === place && !left.has(id));
  }

  /** Of a database that several clones have used, each can say that it is its own. */
  private async goneShared(): Promise<Branch | undefined> {
    const left = await this.owners();

    return this.clones.flatMap(({ branches }) => branches).find(({ hasDb, id, isShared }) => hasDb && isShared && !left.has(id));
  }

  /** What the databases have. */
  private async owners(): Promise<Set<string | null>> {
    const names = await this.shop.sql("SELECT datname FROM pg_database WHERE datname LIKE 'shop%'");

    return new Set(await Promise.all(names.map(({ datname }) => this.ownerOf(String(datname)))));
  }

  private async protect({ branch, path }: Place): Promise<void> {
    if (branch?.hasDb && (await this.run(path, branch.isProtected ? "unprotect" : "protect")).code === 0) {
      branch.isProtected = !branch.isProtected;
    }
  }

  /** Of what it has to leave alone, `check` finds out that it is gone. */
  private async prune({ path }: Place): Promise<void> {
    const ran = await this.run(path, "prune", "--yes");
    const { dropped } = JSON.parse(ran.out) as { dropped: { name: string }[] };

    if (dropped.length === 0) {
      return;
    }

    const left = await this.owners();

    for (const branch of this.clones.flatMap(({ branches }) => branches).filter(({ id }) => !this.isKept(id))) {
      branch.hasDb &&= left.has(branch.id);
    }
  }
}
