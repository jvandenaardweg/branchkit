import { defineConfig } from "oxfmt";
import ultracite from "ultracite/oxfmt";

export default defineConfig({
  ...ultracite,
  // Match the old Biome formatter's scope (ts/tsx + scripts only) and style
  // (140-column lines). Markdown/CSS/JSON/YAML were never formatter-managed here.
  ignorePatterns: [...ultracite.ignorePatterns, "**/*.md", "**/*.css", "**/*.json", "**/*.jsonc", "**/*.yaml", "**/*.yml"],
  printWidth: 140,
  // Newer oxfmt versions sort Tailwind classes in another order, which would rewrite ~65 files.
  sortTailwindcss: false,
});
