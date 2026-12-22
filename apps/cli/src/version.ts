// Injected by scripts/bundle.mjs (esbuild define) in the shipped bundle; dev runs show "dev".
declare const __BRANCHKIT_VERSION__: string | undefined;

export const VERSION = typeof __BRANCHKIT_VERSION__ === "string" ? __BRANCHKIT_VERSION__ : "dev";
