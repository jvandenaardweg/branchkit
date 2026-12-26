import { readFileSync } from "node:fs";
import { release, type } from "node:os";

// Injected by scripts/bundle.mjs (esbuild define) in the shipped bundle; dev runs show "dev".
declare const __BRANCHKIT_VERSION__: string | undefined;

export const VERSION = typeof __BRANCHKIT_VERSION__ === "string" ? __BRANCHKIT_VERSION__ : "dev";

/** `0.6.0 (macOS 26.1, arm64)`: a version with the system it runs on, to paste into a bug report. */
export function withSystem(version: string, kernel = type(), kernelVersion = release()): string {
  let system = `${kernel} ${kernelVersion.split(".", 2).join(".")}`;
  if (kernel === "Darwin") {
    // Node only knows the version of Darwin. This is the file that `sw_vers` reads, without starting a program for it.
    const file = readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8");
    system = `macOS ${/<key>ProductVersion<\/key>\s*<string>([^<]*)/.exec(file)?.[1]}`;
  }
  return `${version} (${system}, ${process.arch})`;
}
