/// <reference types="vite/client" />

/** An article: its text, and what goes next to it. */
declare module "*.mdx" {
  import type { ComponentType } from "react";

  // oxlint-disable-next-line typescript/no-explicit-any -- each element has props of its own
  const Text: ComponentType<{ components: Record<string, ComponentType<any>> }>;

  export default Text;
  export const contents: import("./blog/contents").Part[];
}

/** A page of /docs, made by docs-md.ts. */
declare module "*.md" {
  export { contents, default } from "*.mdx";
  export const heading: string;
}
