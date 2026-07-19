import { describe, expect, it } from "vitest";

import { avatarTileClasses } from "./avatar-colors";

const projects = (...names: string[]) => names.map((name, index) => ({ id: `id-${index}`, name }));

describe("avatarTileClasses", () => {
  it("assigns every project a color deterministically", () => {
    const list = projects("Shopyard", "Chartstack", "Billport", "Bookslot", "Helpdeck");
    const first = avatarTileClasses(list);
    const second = avatarTileClasses(list);
    expect(first.size).toBe(5);
    expect([...first.entries()]).toEqual([...second.entries()]);
  });

  it("keeps colors unique while the palette has free slots", () => {
    // Ten same-name projects force maximal hash collisions; probing must still spread them.
    const map = avatarTileClasses(projects(...Array.from({ length: 10 }, () => "clone")));
    expect(new Set(map.values()).size).toBe(10);
  });

  it("wraps to reuse instead of probing forever once the palette is exhausted", () => {
    const map = avatarTileClasses(projects(...Array.from({ length: 14 }, (_, i) => `p${i}`)));
    expect(map.size).toBe(14);
    for (const classes of map.values()) {
      expect(classes).toMatch(/^bg-\w+-500 text-white$/);
    }
  });

  it("does not recolor existing projects when one is appended", () => {
    const base = projects("Shopyard", "Chartstack", "Billport");
    const before = avatarTileClasses(base);
    const after = avatarTileClasses([...base, { id: "id-new", name: "Helpdeck" }]);
    for (const [id, classes] of before) {
      expect(after.get(id)).toBe(classes);
    }
  });
});
