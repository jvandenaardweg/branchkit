/**
 * A server that hands out releases the way GitHub does, and a home folder with a Branchkit that install.sh put there. The
 * environment of this process leads to both, and to nothing else that can say something about updates.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { vi } from "vitest";

import { managedFile, systemName } from "../update";
import { AGENT_VARIABLES } from "../update-notice";

/** A stand-in for the CLI: it prints its version, and accepts `skill install`. */
export const cliFile = (version: string): string => `if (process.argv[2] !== "skill") console.log("${version}");`;

/** The same as a program. */
export const programFile = (version: string): string => `#!/bin/sh\n[ "$1" = skill ] || echo ${version}\n`;

export interface Releases {
  /** Add a program to what was published last, for this system unless another is named. */
  addProgram(script: string, system?: string): void;
  close(): Promise<void>;
  /** End every connection from here on halfway the answer. */
  cutOff(): void;
  /** Leave every request without an answer, or no longer. */
  hang(hangs: boolean): void;
  home: string;
  /** The installed file. */
  installed: string;
  /** Hand out `version` as the newest one, with `body` as its file. */
  publish(version: string, changelog: string, body?: string): void;
  /** What was asked for. */
  requests: string[];
}

/** With `version` installed and running, and nothing published. */
export async function startReleases(version: string): Promise<Releases> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-releases-")));
  const files = new Map<string | undefined, Buffer | string>();
  const sumOf = (body: Buffer | string): string => createHash("sha256").update(body).digest("hex");
  const LATEST = "/latest/download/latest.json";
  const requests: string[] = [];
  let hangs = false;
  let cutsOff = false;

  const server = createServer((request, response) => {
    requests.push(String(request.url));

    if (hangs) {
      return;
    }

    const body = files.get(request.url);

    if (cutsOff) {
      response.writeHead(200, { "content-length": 1000 }).write("half of it", () => response.destroy());

      return;
    }

    response.writeHead(body === undefined ? 404 : 200).end(body);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  for (const name of ["BRANCHKIT_NO_UPDATE_CHECK", "CI", "XDG_CACHE_HOME", "XDG_DATA_HOME", ...AGENT_VARIABLES]) {
    vi.stubEnv(name, undefined);
  }

  vi.stubEnv("BRANCHKIT_INSTALL_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("HOME", home);
  const installed = managedFile();

  mkdirSync(dirname(installed), { recursive: true });
  writeFileSync(installed, cliFile(version));
  const [, running] = process.argv;

  process.argv[1] = installed;

  return {
    addProgram(script, system = systemName()) {
      const dir = mkdtempSync(join(home, "program-"));

      writeFileSync(join(dir, "branchkit"), script, { mode: 0o755 });
      writeFileSync(join(dir, "LICENSES.txt"), "of what is in it");
      execFileSync("tar", ["-czf", join(dir, "archive"), "-C", dir, "branchkit", "LICENSES.txt"]);
      const archive = readFileSync(join(dir, "archive"));
      const latest = JSON.parse(String(files.get(LATEST))) as { version: string };

      files.set(LATEST, JSON.stringify({ ...latest, programs: { [system]: sumOf(archive) } }));
      files.set(`/download/v${latest.version}/branchkit-${system}.tar.gz`, archive);
    },
    async close() {
      process.argv[1] = running;
      vi.unstubAllEnvs();
      server.closeAllConnections();

      await new Promise((resolve) => {
        server.close(resolve);
      });

      rmSync(home, { force: true, recursive: true });
    },
    cutOff() {
      cutsOff = true;
    },
    hang(value) {
      hangs = value;
    },
    home,
    installed,
    publish(newest, changelog, body = cliFile(newest)) {
      files.set(LATEST, JSON.stringify({ version: newest, sha256: sumOf(body), notes: "for older versions", changelog }));
      files.set(`/download/v${newest}/branchkit.cjs`, body);
    },
    requests,
  };
}
