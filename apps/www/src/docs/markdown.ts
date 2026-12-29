/** The pages under /docs in plain Markdown: the files themselves. */
import { asMarkdown } from "../blog/markdown";
import { ALL_PAGES, fileOf, markdownOf } from "./pages";

const FILES = import.meta.glob<string>("../../../../docs/*.md", { query: "?raw", import: "default" });

/** `path` is the address of the page, without the .md. */
export async function docsMarkdown(path: string) {
  const page = ALL_PAGES.find((other) => other.path === path);

  if (!page) {
    return new Response("This page doesn’t exist.\n", { status: 404 });
  }

  return asMarkdown(markdownOf(page, await FILES[`../../../../docs/${fileOf(page)}`]()));
}
