import mdx from "@mdx-js/rollup";
import rehypeShiki from "@shikijs/rehype";
import type { Plugin } from "vite";

import { highlight } from "./src/blog/highlight.ts";
import { sessions } from "./src/blog/terminal.ts";

/** The articles are text with a few components in it. This turns them into React before the other plugins see them. */
export const articles = { enforce: "pre", ...mdx({ mdExtensions: [], rehypePlugins: [[rehypeShiki, highlight], sessions] }) } as Plugin;
