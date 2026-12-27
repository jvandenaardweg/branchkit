import { expect, it } from "vitest";

import { nearestVerb } from "./words";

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
