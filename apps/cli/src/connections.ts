/**
 * Who is really connected: the server's own list of connections, matched to processes on
 * this machine and the checkout each one runs in. The proof that a setup works, whatever
 * language, framework or env loader it uses.
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { basename, sep } from "node:path";

import { CodedError } from "@branchkit/core/errors";
import type { PgConnector } from "@branchkit/core/pg-ports";
import { APPLICATION_NAME } from "@branchkit/node/pg-client";

/**
 * The application name `run` gives what it starts, so that its connections are known on
 * the server's side too. Kept within the 63 bytes Postgres stores.
 */
export const runTag = (database: string): string => `branchkit:${database.slice(-53)}`;

/**
 * Programs that have a database open and are no app: Branchkit, the tools that it copies with, and the health check of a
 * container, which only asks whether the server is up. Each gives its connections its own name.
 */
const NO_APPS = new Set([APPLICATION_NAME, "pg_dump", "pg_isready", "pg_restore"]);

export const isApp = (backend: Backend): boolean => !NO_APPS.has(backend.application);

/** One client connection, as the server sees it. */
export interface Backend {
  application: string;
  database: string;
  /** Null for a unix socket, which has no port to trace. */
  port: number | null;
}

/** One connection to the server's port, as this machine sees it. */
export interface ClientSocket {
  command: string;
  cwd: string | null;
  pid: number;
  port: number;
}

export async function listBackends(connector: PgConnector): Promise<Backend[]> {
  return connector.withClient("postgres", async (client) => {
    const { rows } = await client.query<{ application: string; database: string; port: number | null }>(
      `SELECT application_name AS application, datname AS database, client_port AS port
         FROM pg_stat_activity
        WHERE backend_type = 'client backend' AND datname IS NOT NULL AND pid <> pg_backend_pid()`
    );

    return rows.map((row) => ({ ...row, port: row.port === null || row.port < 0 ? null : row.port }));
  });
}

/** lsof's output. It exits 1 when part of what it was asked for is not there, which is no failure. */
function lsof(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("lsof", ["-nP", "-w", ...args], { timeout: 10_000 }, (error, stdout) => {
      if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
        reject(
          new CodedError("`check` needs `lsof` to see which process holds a connection — install it and try again", { code: "NO_PROGRAM" })
        );
      } else {
        resolve(stdout);
      }
    });
  });
}

/** Without a UTF-8 locale, as in many an agent's shell, lsof writes the bytes of a non-ASCII path as `\\xc3\\xa9`. */
const unescapeLsof = (text: string): string =>
  text.replace(/(?:\\x[89a-f][0-9a-f])+/g, (bytes) => Buffer.from(bytes.replaceAll(String.raw`\x`, ""), "hex").toString("utf8"));

/** lsof -F output as one record per file: each line is a field, `p` starts a process and `f` a file. */
export function parseLsof(output: string): Array<{ command: string; name: string; pid: number }> {
  const files: Array<{ command: string; name: string; pid: number }> = [];
  let pid = 0;
  let command = "";

  for (const line of output.split("\n")) {
    const text = line.slice(1);

    if (line.startsWith("p")) {
      pid = Number(text);
      command = "";
    } else if (line.startsWith("c")) {
      command = text;
    } else if (line.startsWith("n")) {
      files.push({ command, name: unescapeLsof(text), pid });
    }
  }

  return files;
}

/** A loopback address as `/proc/net/tcp` writes it, each 32 bits little-endian: 127.x, ::1 or ::ffff:127.x. */
const LOOPBACK_HEX = /^(?:(?:0{16}FFFF0000)?.{6}7F|0{24}01000000)$/;

/** `/proc/net/tcp` and `tcp6`: the client's port of each established connection to the server, by its link in `/proc/<pid>/fd`. */
export function parseProcNetTcp(table: string, serverPort: number, loopback: boolean): Map<string, number> {
  const ports = new Map<string, number>();

  for (const line of table.split("\n")) {
    // Each line: slot, local address, remote address, state (01 is established), five more, inode.
    const fields = line.trim().split(/\s+/);
    const [, local, remote, state] = fields;

    if (state !== "01") {
      continue;
    }

    const [address, port] = remote.split(":");

    // Another server can use the same port on another machine.
    if (Number.parseInt(port, 16) === serverPort && (!loopback || LOOPBACK_HEX.test(address))) {
      ports.set(`socket:[${fields[9]}]`, Number.parseInt(local.split(":")[1], 16));
    }
  }

  return ports;
}

/** What `read` gives, or `fallback` when it can't: a path that is gone, or a process that ended or is another user's. */
export const orElse = <T>(fallback: T, read: () => T): T => {
  try {
    return read();
  } catch {
    return fallback;
  }
};

/** The id of every process on Linux. */
export const linuxPids = (proc = "/proc"): string[] => readdirSync(proc).filter((name) => /^\d+$/.test(name));

/**
 * Linux without lsof: 4.95, which Ubuntu 24.04 has, leaves out a process whose name has an
 * unclosed bracket, and the kernel cuts Next.js's `next-server (v16.5.3)` to `next-server (v1`.
 */
export function linuxClientSockets(serverPort: number, loopback: boolean, proc = "/proc"): ClientSocket[] {
  const tables = ["tcp", "tcp6"].map((name) => orElse("", () => readFileSync(`${proc}/net/${name}`, "utf8")));
  const ports = parseProcNetTcp(tables.join("\n"), serverPort, loopback);

  if (ports.size === 0) {
    return [];
  }

  const pids = linuxPids(proc).filter((pid) => Number(pid) !== process.pid);

  return pids.flatMap((pid) =>
    orElse<string[]>([], () => readdirSync(`${proc}/${pid}/fd`)).flatMap((fd) => {
      const port = ports.get(orElse("", () => readlinkSync(`${proc}/${pid}/fd/${fd}`)));

      if (port === undefined) {
        return [];
      }

      const title = orElse("", () => readFileSync(`${proc}/${pid}/comm`, "utf8").trimEnd());

      // Newer versions of Node call themselves MainThread. The other: without the half of a bracket that the cut leaves.
      const command =
        title === "MainThread" ? orElse(title, () => basename(readlinkSync(`${proc}/${pid}/exe`))) : title.replace(/ \([^)]*$/, "");

      return [{ command, cwd: orElse(null, () => readlinkSync(`${proc}/${pid}/cwd`)), pid: Number(pid), port }];
    })
  );
}

async function lsofClientSockets(serverPort: number, loopback: boolean): Promise<ClientSocket[]> {
  // `-b` leaves out a look at the file systems: a third of the time, and it says nothing about sockets.
  const sockets = parseLsof(await lsof(["-b", `-iTCP:${serverPort}`, "-sTCP:ESTABLISHED", "-Fpcn"])).flatMap(({ command, name, pid }) => {
    // `127.0.0.1:53042->127.0.0.1:5432`: the server's own end of it has the ports the other way round.
    const ends = name.match(/:(\d+)->(.*):(\d+)$/);
    // Another server can use the same port on another machine.
    const ours = ends !== null && Number(ends[3]) === serverPort && (!loopback || /^(?:127\.|\[::1\]|\[::ffff:127\.)/.test(ends[2]));

    return ours && pid !== process.pid ? [{ command, pid, port: Number(ends[1]) }] : [];
  });

  if (sockets.length === 0) {
    return [];
  }

  const pids = [...new Set(sockets.map((socket) => socket.pid))].join(",");
  const dirs = new Map(parseLsof(await lsof(["-a", "-p", pids, "-d", "cwd", "-Fpn"])).map((entry) => [entry.pid, entry.name]));

  return sockets.map((socket) => ({ ...socket, cwd: dirs.get(socket.pid) ?? null }));
}

/** This machine's connections to the server, this process's own left out. `loopback`: the server is on this machine. */
export async function listClientSockets(serverPort: number, loopback: boolean): Promise<ClientSocket[]> {
  return process.platform === "linux" ? linuxClientSockets(serverPort, loopback) : await lsofClientSockets(serverPort, loopback);
}

const real = (path: string): string => orElse(path, () => realpathSync(path));

/** The checkout a directory is in: the deepest one, as worktrees can live inside the primary checkout. */
export function checkoutOf(cwd: string, checkouts: readonly string[]): string | null {
  const dir = real(cwd);

  return (
    checkouts
      .filter((root) => dir === real(root) || dir.startsWith(real(root) + sep))
      .toSorted((a, b) => b.length - a.length)
      .at(0) ?? null
  );
}

/** A process of this worktree that holds connections. */
export interface Client {
  command: string;
  connections: number;
  /** What it has open; null when the server's side of the connection could not be matched. */
  databases: string[] | null;
  pid: number;
}

export interface Verdict {
  clients: Client[];
  /** `ok`: all of this worktree's connections are right. `unknown`: connected, but not provably to what. */
  state: "none" | "ok" | "unknown" | "wrong";
  /** The databases this worktree is on, or must be on, instead of its own. */
  wrong: string[];
}

/**
 * Judge one worktree's connections. Ports match the two sides exactly when the server runs
 * on this machine. A container's published port hides the client's; there the name `run`
 * gave decides, or else the whole list: what nobody has open, this worktree does not have
 * open either.
 */
export function judge(opts: {
  backends: Backend[];
  checkouts: readonly string[];
  /** This worktree's database. */
  expected: string;
  /** The project's databases: being on one of these other than `expected` is wrong, any other database is not judged. */
  isProject(database: string): boolean;
  sockets: ClientSocket[];
  worktree: string;
}): Verdict {
  const { backends, expected, isProject } = opts;
  const byPort = new Map(backends.flatMap((backend) => (backend.port === null ? [] : [[backend.port, backend.database] as const])));

  const mine = opts.sockets.filter(
    ({ command, cwd }) => !NO_APPS.has(command) && cwd !== null && checkoutOf(cwd, opts.checkouts) === opts.worktree
  );

  const clients = new Map<number, Client>();

  for (const socket of mine) {
    const client = clients.get(socket.pid) ?? { command: socket.command, connections: 0, databases: [], pid: socket.pid };
    const database = byPort.get(socket.port);

    client.connections++;

    if (database === undefined) {
      client.databases = null;
    } else if (client.databases !== null && !client.databases.includes(database)) {
      client.databases.push(database);
    }

    clients.set(socket.pid, client);
  }

  const all = [...clients.values()];
  // Only when they account for every connection that has no match: another app may run untagged.
  const tagged = backends.filter((backend) => backend.application === runTag(expected));

  if (tagged.length > 0 && tagged.length >= mine.filter((socket) => !byPort.has(socket.port)).length) {
    for (const client of all) {
      client.databases ??= [...new Set(tagged.map((backend) => backend.database))];
    }
  }

  const result = (state: Verdict["state"], wrong: string[] = []): Verdict => ({ clients: all, state, wrong });

  if (all.length === 0) {
    return result("none");
  }

  const seen = all.flatMap((client) => client.databases ?? []);
  const wrong = [...new Set(seen.filter((database) => database !== expected && isProject(database)))];

  if (wrong.length > 0) {
    return result("wrong", wrong);
  }

  if (all.every((client) => client.databases !== null)) {
    return result(seen.includes(expected) ? "ok" : "none");
  }

  const open = [...new Set(backends.filter(isApp).map((backend) => backend.database))];

  if (open.length === 0) {
    return result("none");
  }

  if (open.every((database) => database === expected)) {
    return result("ok");
  }

  return open.includes(expected) || !open.every(isProject) ? result("unknown") : result("wrong", open);
}
