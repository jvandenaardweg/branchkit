import { defaultNamingForBase } from "@branchkit/core/worktree-naming";
import { describe, expect, it } from "vitest";

import { actionsFor, canProvisionHere, confirmationFor, type Frame, layoutFrame, type Scope } from "./interactive-model";
import { buildTree, type TreeDb } from "./tree";

const naming = defaultNamingForBase("shop_development");
const meta = (fields: Record<string, string> = {}) => fields;

const dbs: TreeDb[] = buildTree({
  catalog: [
    { meta: {}, name: "shop_development", sizeBytes: 1 },
    { meta: meta({ snapshotAt: "2026-12-15T10:00:00Z" }), name: "shop_snapshot", sizeBytes: 1 },
    { meta: {}, name: "shop_development_bak_20261213120000", sizeBytes: 1 },
    { meta: meta({ clonedFrom: "shop_snapshot" }), name: "shop_dev_feature", sizeBytes: 1 },
    { meta: meta({ clonedFrom: "shop_snapshot", protectedAt: "2026-12-15T10:00:00Z" }), name: "shop_dev_pinned", sizeBytes: 1 },
    { meta: meta({ clonedFrom: "shop_snapshot" }), name: "shop_dev_old", sizeBytes: 1 },
  ],
  checkpoints: [
    { dbName: "ckpt_shop_dev_feature_before", name: "before", of: "shop_dev_feature", savedAt: null, sizeBytes: 1 },
    { dbName: "ckpt_shop_dev_gone_x", name: "x", of: "shop_dev_gone", savedAt: null, sizeBytes: 1 },
  ],
  currentDb: "shop_dev_new",
  naming,
  worktrees: [
    { branch: "main", isMain: true, path: "/code/shop" },
    { branch: "feature", isMain: false, path: "/code/feature" },
    { branch: "pinned", isMain: false, path: "/code/pinned" },
    { branch: "new", isMain: false, path: "/code/new" },
  ],
});
const byName = (name: string): TreeDb => dbs.find((db) => db.name === name) as TreeDb;
const keys = (db: TreeDb, scope: Scope): string =>
  actionsFor(db, dbs, scope)
    .map((action) => `${action.key}:${action.id}`)
    .join(" ");

const fresh: Scope = { currentDb: "shop_dev_new", isPrimaryCheckout: false };
const provisioned: Scope = { currentDb: "shop_dev_feature", isPrimaryCheckout: false };
const primary: Scope = { currentDb: "shop_development", isPrimaryCheckout: true };

describe("actionsFor", () => {
  it("offers copy and back up on base, and nothing that would drop it", () => {
    expect(keys(byName("shop_development"), provisioned)).toBe("c:copy b:backup");
  });

  it("offers only refresh on the snapshot, restore and drop on a backup", () => {
    expect(keys(byName("shop_snapshot"), provisioned)).toBe("r:refresh");
    expect(keys(byName("shop_development_bak_20261213120000"), provisioned)).toBe("r:restore d:drop");
  });

  it("offers roll back only on a checkpoint whose database still exists", () => {
    expect(keys(byName("ckpt_shop_dev_feature_before"), provisioned)).toBe("r:restore d:drop");
    expect(keys(byName("ckpt_shop_dev_gone_x"), provisioned)).toBe("d:drop");
  });

  it("offers the env file and reset only for a branch database with a worktree", () => {
    expect(keys(byName("shop_dev_feature"), provisioned)).toBe("c:copy e:env s:checkpoint r:reset p:pin d:drop");
    expect(keys(byName("shop_dev_old"), provisioned)).toBe("c:copy s:checkpoint p:pin d:drop");
  });

  it("labels the pin key by the database's state", () => {
    expect(actionsFor(byName("shop_dev_pinned"), dbs, provisioned).find((a) => a.id === "pin")?.label).toBe("unpin");
  });

  it("offers new and fork only to a linked worktree that has no database yet", () => {
    expect(canProvisionHere(dbs, fresh)).toBe(true);
    expect(keys(byName("shop_dev_feature"), fresh)).toBe("c:copy e:env s:checkpoint f:fork r:reset p:pin d:drop n:new");
    expect(keys(byName("shop_development"), fresh)).toBe("c:copy b:backup n:new");
    expect(canProvisionHere(dbs, provisioned)).toBe(false);
    expect(canProvisionHere(dbs, primary)).toBe(false);
    expect(canProvisionHere(dbs, { currentDb: null, isPrimaryCheckout: false })).toBe(false);
  });
});

describe("confirmationFor", () => {
  it("asks before every destructive action, naming what is lost", () => {
    expect(confirmationFor("drop", byName("shop_dev_feature"), dbs, naming.baseDbName)).toBe(
      "Drop shop_dev_feature and its checkpoint? Its data is lost."
    );
    expect(confirmationFor("drop", byName("ckpt_shop_dev_feature_before"), dbs, naming.baseDbName)).toBe(
      'Drop checkpoint "before" of shop_dev_feature?'
    );
    expect(confirmationFor("reset", byName("shop_dev_feature"), dbs, naming.baseDbName)).toContain("fresh clone");
    expect(confirmationFor("restore", byName("shop_development_bak_20261213120000"), dbs, naming.baseDbName)).toContain(
      "over shop_development"
    );
    expect(confirmationFor("restore", byName("ckpt_shop_dev_feature_before"), dbs, naming.baseDbName)).toContain(
      'Roll shop_dev_feature back to checkpoint "before"'
    );
  });

  it("asks nothing for actions that lose no data", () => {
    for (const id of ["copy", "env", "checkpoint", "fork", "new", "pin", "refresh", "backup"] as const) {
      expect(confirmationFor(id, byName("shop_dev_feature"), dbs, naming.baseDbName)).toBeNull();
    }
  });
});

describe("layoutFrame", () => {
  const frame = (selected: number, top = 0): Frame => ({
    actions: [{ id: "copy", key: "c", label: "copy URL" }],
    color: false,
    header: "shop",
    prompt: { kind: "confirm", question: "Drop it?" },
    rows: Array.from({ length: 10 }, (_, index) => `row ${index}`),
    selected,
    top,
  });

  it("marks the selection and puts the actions and the prompt under the tree", () => {
    const { lines } = layoutFrame(frame(1), 40);

    expect(lines.slice(0, 4)).toEqual(["shop", "", "  row 0", "❯ row 1"]);
    expect(lines.at(-2)).toBe("c copy URL   ↑↓ move  q quit");
    expect(lines.at(-1)).toBe("Drop it? [y/N]");
  });

  it("scrolls only as far as it takes to keep the selection in view", () => {
    // 9 rows tall: 4 tree rows fit.
    expect(layoutFrame(frame(2), 9).top).toBe(0);
    const down = layoutFrame(frame(6), 9);
    expect(down.top).toBe(3);
    expect(down.lines[0]).toBe("shop  (7/10)");
    expect(down.lines.slice(2, 6)).toEqual(["  row 3", "  row 4", "  row 5", "❯ row 6"]);
    expect(layoutFrame(frame(4, 3), 9).top).toBe(3);
    expect(layoutFrame(frame(1, 3), 9).top).toBe(1);
  });
});
