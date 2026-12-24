/**
 * A server that hands out releases the way GitHub does, and a home folder with a Branchkit that install.sh put there.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { managedFile } from "../update";

/** A stand-in for the CLI: it prints its version, and accepts `skill install`. */
export const cliFile = (version: string): string => `if (process.argv[2] !== "skill") console.log("${version}");`;

export interface Releases {
  close(): Promise<void>;
  home: string;
  /** The installed file. */
  installed: string;
  /** Hand out `version` as the newest one. */
  publish(version: string, changelog: string): void;
  /** What was asked for. */
  requests: string[];
  url: string;
}

/** With `version` installed, and nothing published. */
export async function startReleases(version: string): Promise<Releases> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-releases-")));
  const installed = managedFile({}, home);
  mkdirSync(dirname(installed), { recursive: true });
  writeFileSync(installed, cliFile(version));

  const files = new Map<string | undefined, string>();
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(String(request.url));
    const body = files.get(request.url);
    response.writeHead(body === undefined ? 404 : 200).end(body);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  return {
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      rmSync(home, { force: true, recursive: true });
    },
    home,
    installed,
    publish(newest, changelog) {
      const body = cliFile(newest);
      const sha256 = createHash("sha256").update(body).digest("hex");
      files.set("/latest/download/latest.json", JSON.stringify({ version: newest, sha256, notes: "for older versions", changelog }));
      files.set(`/download/v${newest}/branchkit.cjs`, body);
    },
    requests,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
}
