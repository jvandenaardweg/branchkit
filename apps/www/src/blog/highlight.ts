import type { RehypeShikiOptions } from "@shikijs/rehype";

import { output } from "./terminal.ts";

const text = (value: string) => ({ type: "text" as const, value });

/**
 * Colors the code in the articles with Shiki, while the site is built: a visitor gets the colored text and none of Shiki.
 * Green, amber, red and gray are the ones in home.css.
 */
export const highlight: RehypeShikiOptions = {
  langs: ["sh", "json", "yaml"],
  theme: {
    name: "branchkit",
    // What has no color of its own gets the one of the text around it.
    fg: "inherit",
    bg: "transparent",
    settings: [
      { scope: "entity.name.command", settings: { foreground: "#2fbf7d" } },
      { scope: "string.quoted", settings: { foreground: "#e9cf98" } },
      { scope: ["constant.other.option", "variable", "string.quoted variable"], settings: { foreground: "#dba63f" } },
      { scope: ["keyword.operator", "punctuation.definition.subshell"], settings: { foreground: "#9c9b94" } },
      { scope: "comment", settings: { foreground: "#8d8c85" } },
    ],
    colors: { "terminal.ansiRed": "#ef6a5a", "terminal.ansiGreen": "#2fbf7d", "terminal.ansiYellow": "#dba63f" },
  },
  mergeWhitespaces: "never",
  // A long line goes on under itself, so there is nothing to scroll with the keyboard.
  tabindex: false,
  transformers: [
    {
      // What another program than Branchkit prints is an `ansi` block, with the terminal's own codes for colors: \e[31m is red, \e[0m ends it.
      preprocess: (code, { lang }) => (lang === "ansi" ? code.replaceAll(String.raw`\e`, "\u001B") : undefined),
      pre(node) {
        node.properties["data-lang"] = this.options.lang;
      },
      // A long line goes on at the next word, never in the middle of an option like --template=shop_dev. Only an address may
      // also break before its last part.
      span(node, _line, _column, _lineElement, { content }) {
        const [, start, end] = content.match(/^(.+:\/\/.+\/)(.+)$/) ?? [];

        if (start && end) {
          node.children = [text(start), { type: "element", tagName: "wbr", properties: {}, children: [] }, text(end)];
        } else if (!/\s/.test(content)) {
          this.addClassToHast(node, "whole");
        }
      },
    },
    output,
  ],
};
