import { describe, expect, it } from "vitest";

import { messageText, resultText } from "./result-text";
import type { Paint } from "./text-width";

/** Shows each color as a tag. */
const tags: Paint = (style, text) => `<${String(style)}>${text}</>`;

describe("resultText", () => {
  it("has what was done in green, and what is right below it quieter", () => {
    expect(resultText("created shop_dev_add_sale\n  a copy of shop_dev", tags)).toBe(
      "<green>created</> shop_dev_add_sale\n<dim>  a copy of shop_dev</>"
    );

    expect(resultText("reset shop_dev_add_sale\n  a copy of shop_dev as of 6m ago", tags)).toBe(
      "<green>reset</> shop_dev_add_sale\n<dim>  a copy of shop_dev as of 6m ago</>"
    );
  });

  it("leaves what comes after that alone, such as a table", () => {
    expect(resultText("merged shop_dev_add_sale into shop_dev\n\n  TABLE     ROWS", tags)).toBe(
      "<green>merged</> shop_dev_add_sale into shop_dev\n\n  TABLE     ROWS"
    );

    expect(resultText("dropped 1 database\n  shop_dev_fix_tax\n\nNot dropped:\n  shop_dev_add_sale", tags)).toBe(
      "<green>dropped</> 1 database\n<dim>  shop_dev_fix_tax</>\n\nNot dropped:\n  shop_dev_add_sale"
    );
  });

  it.each([
    "nothing to merge: shop_dev has it",
    "createdb  a table",
    "saved-searches has its own database",
    "protected/routes stays on the base",
    "shop_dev\n  created just now",
  ])("leaves %j as it is", (text) => {
    expect(resultText(text, tags)).toBe(text);
  });
});

describe("messageText", () => {
  it.each([
    ["error: there is no such branch", "<red>error:</> there is no such branch"],
    ["warning: one\nnote: another", "<yellow>warning:</> one\n<yellow>note:</> another"],
    ["→ drop shop_dev_fix_tax", "→ drop shop_dev_fix_tax"],
    // Another program's own words.
    ["pg_dump: error: no space", "pg_dump: error: no space"],
  ])("%j", (text, shown) => {
    expect(messageText(text, tags)).toBe(shown);
  });
});
