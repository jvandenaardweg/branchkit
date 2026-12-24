/**
 * Programs that stand in for the ones a command runs, and the system it runs on.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Write `programs`, shell scripts by name, to `dir` and return it: for the front of `PATH`, or for all of it. */
export function programsIn(dir: string, programs: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  for (const [name, script] of Object.entries(programs)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  return dir;
}

/** Have `process.platform` say `platform` until what this returns is called. */
export function pretendPlatform(platform: NodeJS.Platform): () => void {
  const own = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
  Object.defineProperty(process, "platform", { ...own, value: platform });
  return () => Object.defineProperty(process, "platform", own);
}
