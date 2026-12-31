// Puts pictures on the branch `pr-screenshots`, which has nothing else and is never merged. With plain git, because the API of
// GitHub for this isn't there in a cloud session, and without a checkout, so that nothing here changes.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const BRANCH = "pr-screenshots";
const PICTURES = "https://raw.githubusercontent.com/jvandenaardweg/branchkit";
/** The maintainer, as on `main`. The git of a cloud session has another name. */
const [NAME, EMAIL] = ["Jordy van den Aardweg", "5155373+jvandenaardweg@users.noreply.github.com"];

/** Put `files` in the folder of pull request `number`. Returns the Markdown that shows them. */
export function putPictures(number, files) {
  if (!/^\d+$/.test(number) || files.some((file) => !/^[\w-]+\.png$/.test(basename(file)))) {
    throw new Error("Give the number of the pull request, and pictures with a name like reset-dark.png");
  }

  const temp = mkdtempSync(join(tmpdir(), "branchkit-put-"));

  const env = {
    ...process.env,
    GIT_AUTHOR_EMAIL: EMAIL,
    GIT_AUTHOR_NAME: NAME,
    GIT_COMMITTER_EMAIL: EMAIL,
    GIT_COMMITTER_NAME: NAME,
    GIT_INDEX_FILE: join(temp, "index"),
    LC_ALL: "C",
  };

  const git = (...args) => execFileSync("git", args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const paths = files.map((file) => [`${number}/${basename(file)}`, git("hash-object", "-w", "--", file)]);

  const push = () => {
    git("fetch", "-q", "origin", BRANCH);
    const tip = git("rev-parse", "FETCH_HEAD");

    git("read-tree", tip);

    for (const [path, blob] of paths) {
      git("update-index", "--add", "--cacheinfo", `100644,${blob},${path}`);
    }

    const commit = git("commit-tree", git("write-tree"), "-p", tip, "-m", `docs: add pictures for pull request ${number}`);

    git("push", "-q", "origin", `${commit}:refs/heads/${BRANCH}`);

    return commit;
  };

  try {
    for (let tries = 1; ; tries++) {
      try {
        const commit = push();

        // With the commit in the address, so that a picture stays the same when a later one gets its name.
        return paths.map(([path]) => `![${basename(path, ".png").replaceAll("-", " ")}](${PICTURES}/${commit}/${path})`).join("\n\n");
      } catch (error) {
        // Somebody else pushed in between: go on from theirs.
        if (tries === 5 || !/fetch first|non-fast-forward|cannot lock ref|failed to update ref/.test(error.stderr)) {
          throw error;
        }
      }
    }
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}
