import { describe, expect, it } from "vitest";

import { meantOption, nearestVerb, understood } from "./words";

it("only suggests a verb that is close", () => {
  const verbs = ["init", "new", "use-base", "run", "env", "check", "diff", "ls", "tree", "reset", "rm", "checkpoint", "skill"];

  expect(nearestVerb("chekpoint", verbs)).toBe("checkpoint");
  expect(nearestVerb("usebase", verbs)).toBe("use-base");
  expect(nearestVerb("rest", verbs)).toBe("reset");
  expect(nearestVerb("ld", verbs)).toBe("ls");
  expect(nearestVerb("stash", verbs)).toBeNull();
  expect(nearestVerb("db", verbs)).toBeNull();
  expect(nearestVerb("x", [])).toBeNull();
});

describe("what is typed", () => {
  const verbs = (typed: string): string => understood(typed.split(" ")).argv.join(" ");

  it.each([
    ["create new-cart --from add-sale", "new new-cart --from add-sale"],
    ["list --json", "ls --json"],
    ["--worktree list list", "--worktree list ls"],
    ["delete add-sale --yes", "rm add-sale --yes"],
    ["drop", "rm"],
    ["remove delete", "rm delete"],
    ["upgrade --check", "update --check"],
    ["pull main", "sync main"],
    ["hooks install", "hook install"],
    ["checkpoint list", "checkpoint ls"],
    ["checkpoint create list", "checkpoint save list"],
    ["checkpoint --worktree remove delete x", "checkpoint --worktree remove rm x"],
  ])("%s is %s", (typed, meant) => {
    const { argv, note } = understood(typed.split(" "));
    expect(argv.join(" ")).toBe(meant);
    expect(note).toMatch(/^`.*` is the same as `.*`$/);
  });

  it.each([
    ["run npm run dev", "run -- npm run dev"],
    ["run npx -y tool", "run -- npx -y tool"],
    ["run npm test -- --watch", "run -- npm test -- --watch"],
    ["--json run --worktree add-sale --yes node -v", "--json run --worktree add-sale --yes -- node -v"],
    ["run list", "run -- list"],
  ])("`run` takes a command without a --: %s", (typed, meant) => {
    expect(understood(typed.split(" "))).toEqual({ argv: meant.split(" "), note: null });
  });

  it.each([
    "run -- npm test",
    "run --worktree list -- create",
    "run --help",
    "new list",
    "checkpoint",
    "checkpoint --help",
    "checkpoint save list",
    "hook remove",
    "--url list",
    "--json",
    "-- list",
    "toString",
  ])("nothing else is another word: %s", (typed) => {
    expect(verbs(typed)).toBe(typed);
    expect(understood(typed.split(" ")).note).toBeNull();
  });

  it("knows an option that was typed as a word", () => {
    expect(meantOption(["merge", "undo"])).toBe("As an option it is `branchkit merge --undo`");
    expect(meantOption(["sync", "list"])).toBe("As an option it is `branchkit sync --list`");
    for (const other of [["merge", "add-sale"], ["merge"], ["rm", "undo"], []]) {
      expect(meantOption(other)).toBeNull();
    }
  });
});
