/**
 * What the work on a branch is about, as far as git tells: the title it was merged with, and its own commits. Nothing is fetched,
 * and no hosting service is asked.
 */
import { execGit } from "./exec-git";
import { askGit, findMainBranch } from "./git";

/** The merge of a pull request, or of a merge request. */
export interface MergedRequest {
  at: string;
  /** Whether the branch still ends where it was merged. When not, it can be a new one with the name of an old one. */
  isSame: boolean;
  /** As its host writes it: `#12` or `!12`. */
  number: string;
  /** The commit of the main branch before it. */
  parent: string;
  /** The last commit of the branch. */
  tip: string;
  title: string;
}

/** What git knows of one branch. */
export interface BranchWork {
  /** The subjects of its commits that the main branch has not, the oldest first. */
  commits: string[];
  /** The first of `commits` that is its own: not of the branch that it was made on. When it has none, the first of them all. */
  first: string | null;
  merged: MergedRequest | null;
}

/**
 * The commits that `git log` gives for `args`, each with its fields. A NUL ends each field: that is the one character a message
 * can't have, so nothing in one passes for a field of its own.
 */
async function log(repoDir: string, fields: string[], ...args: string[]): Promise<string[][]> {
  const { stdout } = await execGit([
    "-C",
    repoDir,
    "log",
    "-z",
    "--no-show-signature",
    `--format=${fields.map((field) => `%${field}`).join("%x00")}`,
    ...args,
  ]);

  const values = stdout.split("\0").slice(0, -1);

  return Array.from({ length: values.length / fields.length }, (_, at) => values.slice(at * fields.length, (at + 1) * fields.length));
}

/** Whether `text` is the whole hash of a commit, and so nothing that git takes for an option or another name. */
const isHash = (text: string): boolean => /^(?:[\da-f]{40}|[\da-f]{64})$/.test(text);

/** How far back to look for merges. */
const MERGES = 2000;

/** The branch and the number that a merge names, as GitHub or GitLab writes it; null for any other. */
function requestOf(subject: string, body: string): { branch: string; number: string } | null {
  const [, pull, head] = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)$/.exec(subject) ?? [];

  if (pull !== undefined) {
    return { branch: head, number: `#${pull}` };
  }

  const [, branch] = /^Merge branch '(.+)' into '.+'$/.exec(subject) ?? [];
  const [, number] = /^See merge request \S*!(\d+)$/m.exec(body) ?? [];

  return branch === undefined || number === undefined ? null : { branch, number: `!${number}` };
}

/** The last merge of each branch, by the branch's name: that is still in it when the branch is deleted. */
async function readMerged(repoDir: string, mains: string[]): Promise<Map<string, Omit<MergedRequest, "isSame">>> {
  const merged = new Map<string, Omit<MergedRequest, "isSame">>();
  const found = await log(repoDir, ["P", "cI", "s", "b"], "--first-parent", "--merges", "-n", String(MERGES), ...mains);

  for (const [parents, at, subject, body] of found) {
    const request = requestOf(subject, body);
    const [title] = body.trim().split("\n");

    if (request !== null && title !== "" && !merged.has(request.branch)) {
      const [parent, tip] = parents.split(" ");

      merged.set(request.branch, { at, number: request.number, parent, tip, title: title.trim() });
    }
  }

  return merged;
}

/** A branch's own line of commits, the newest first: what it took over from others hangs beside it. `from`: the commit it began at. */
interface Line {
  commits: string[];
  from: string;
}

/** The line of commits from each of `tips` back to the first one that the main branch has. */
function linesOf(tips: Iterable<string>, commits: ReadonlyMap<string, { parents: string[] }>): Map<string, Line> {
  const lines = new Map<string, Line>();

  for (const tip of tips) {
    const line: Line = { commits: [], from: tip };

    for (let commit = commits.get(tip); commit !== undefined; commit = commits.get(line.from)) {
      line.commits.push(line.from);
      line.from = commit.parents[0];
    }

    lines.set(tip, line);
  }

  return lines;
}

/** What git knows of each branch: those that are there, and those that were merged. Null when it can't say, or doesn't know the main branch. */
export async function readBranchWork(repoDir: string): Promise<Map<string, BranchWork> | null> {
  try {
    const main = await findMainBranch(repoDir);

    if (main === null) {
      return null;
    }

    // Both: the local one is often behind, and what is only there is no work of a branch either.
    const mainRefs = [`refs/heads/${main.name}`, `refs/remotes/origin/${main.name}`];
    const { stdout } = await execGit(["-C", repoDir, "for-each-ref", "--format=%(objectname) %(refname)", "--", "refs/heads", mainRefs[1]]);

    const refs = stdout
      .trim()
      .split("\n")
      .map((line) => [line.slice(line.indexOf(" ") + 1), line.slice(0, line.indexOf(" "))] as const);

    const mains = refs.filter(([ref]) => mainRefs.includes(ref)).map(([, sha]) => sha);

    if (mains.length === 0) {
      // Without one to compare with, all there ever was would be the work of a branch.
      return null;
    }

    const tips = new Map(refs.filter(([ref]) => !mainRefs.includes(ref)).map(([ref, sha]) => [ref.replace("refs/heads/", ""), sha]));
    const [open, merged] = await Promise.all([log(repoDir, ["H", "P", "s"], "--branches", "--not", ...mains), readMerged(repoDir, mains)]);
    const commits = new Map(open.map(([sha, parents, subject]) => [sha, { parents: parents.split(" "), subject }]));
    const tipShas = new Set(tips.values());
    const lines = linesOf(tipShas, commits);

    const workOf = (name: string): BranchWork => {
      const request = merged.get(name);
      const line = lines.get(tips.get(name) ?? "") ?? { commits: [], from: "" };
      const isSame = line.from === request?.tip;

      // A merge says nothing of the work.
      const subjectsOf = (shas: string[]): string[] =>
        shas
          .map((sha) => commits.get(sha) as { parents: string[]; subject: string })
          .filter(({ parents }) => parents.length === 1)
          .flatMap(({ subject }) => subject || [])
          .toReversed();

      const all = subjectsOf(line.commits);
      const below = line.commits.findIndex((sha, index) => index > 0 && tipShas.has(sha));
      const own = below === -1 ? all : subjectsOf(line.commits.slice(0, below));
      // With commits that did not begin where it was merged, it is about something else now.
      const isOther = line.commits.length > 0 && !isSame;

      return { commits: all, first: own[0] ?? all[0] ?? null, merged: request === undefined || isOther ? null : { ...request, isSame } };
    };

    // The main branch of a fork can be what was merged. Here that name is the main branch.
    merged.delete(main.name);

    return new Map([...new Set([...tips.keys(), ...merged.keys()])].map((name) => [name, workOf(name)]));
  } catch {
    return null;
  }
}

/** The subjects of the commits that came with a merge, the oldest first. None when git can't say. */
export async function readMergedCommits(repoDir: string, { parent, tip }: Pick<MergedRequest, "parent" | "tip">): Promise<string[]> {
  if (![parent, tip].every(isHash)) {
    return [];
  }

  const range = ["--end-of-options", `${parent}..${tip}`];
  const subjects = await askGit(repoDir, "log", "--no-show-signature", "--no-merges", "--first-parent", "--format=%s", ...range);

  return subjects ? subjects.split("\n").toReversed() : [];
}
