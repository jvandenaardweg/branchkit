/// <reference types="vite/client" />

/** A guide: its text, and what goes next to it. */
declare module "*.mdx" {
  import type { ComponentType } from "react";

  // oxlint-disable-next-line typescript/no-explicit-any -- each element has props of its own
  const Text: ComponentType<{ components: Record<string, ComponentType<any>> }>;
  export default Text;
  export const contents: import("./guides/contents").Part[];
  export const sources: [name: string, url: string][];
}
