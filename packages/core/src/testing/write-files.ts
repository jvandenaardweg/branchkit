import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Write `files`, by their path in `root`, with the folders that they are in. Returns `root`. */
export async function writeFiles(root: string, files: Record<string, string>): Promise<string> {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }

  return root;
}
