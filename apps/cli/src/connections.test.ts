import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type Backend,
  checkoutOf,
  type ClientSocket,
  judge,
  linuxClientSockets,
  listBackends,
  listClientSockets,
  parseLsof,
  parseProcNetTcp,
  runTag,
} from "./connections";
import { pretendPlatform, programsIn } from "./testing/on-path";

const WORKTREE = "/code/shop-feature";
const backend = (database: string, port: number | null): Backend => ({ application: "", database, port });
const socket = (port: number, cwd: string | null = WORKTREE, pid = 1): ClientSocket => ({ command: "node", cwd, pid, port });

const verdict = (backends: Backend[], sockets: ClientSocket[]) =>
  judge({
    backends,
    checkouts: ["/code/shop", WORKTREE],
    expected: "shop_dev_feature",
    isProject: (database) => database === "shop" || database.startsWith("shop_dev_"),
    sockets,
    worktree: WORKTREE,
  });

describe("judging a worktree's connections", () => {
  it("with a server on this machine, ports say exactly who has what open", () => {
    expect(verdict([backend("shop_dev_feature", 10), backend("shop", 11)], [socket(10), socket(11, "/code/shop", 2)])).toEqual({
      clients: [{ command: "node", connections: 1, databases: ["shop_dev_feature"], pid: 1 }],
      state: "ok",
      wrong: [],
    });

    expect(verdict([backend("shop", 10)], [socket(10, `${WORKTREE}/apps/web`)])).toMatchObject({ state: "wrong", wrong: ["shop"] });
  });

  it("one connection to the base is wrong, whatever the others are on", () => {
    expect(verdict([backend("shop_dev_feature", 10), backend("shop", 11)], [socket(10), socket(11)])).toMatchObject({
      state: "wrong",
      wrong: ["shop"],
    });
  });

  it("a test database beside the branch database is fine, alone it proves nothing", () => {
    expect(verdict([backend("shop_dev_feature", 10), backend("shop_test", 11)], [socket(10), socket(11)]).state).toBe("ok");
    expect(verdict([backend("shop_test", 11)], [socket(11)]).state).toBe("none");
  });

  it("counts the connections of a process, and names each of its databases once", () => {
    expect(verdict([backend("shop_dev_feature", 10), backend("shop_dev_feature", 11)], [socket(10), socket(11)]).clients).toEqual([
      { command: "node", connections: 2, databases: ["shop_dev_feature"], pid: 1 },
    ]);

    // One that can't be told leaves the process undecided, whatever comes after it; a client on a socket has no port at all.
    expect(verdict([backend("shop", 11), backend("shop_test", null)], [socket(10), socket(11), socket(11)]).clients).toMatchObject([
      { connections: 3, databases: null },
    ]);
  });

  it("with ports hidden, decides only when the whole list leaves one answer", () => {
    expect(verdict([backend("shop_dev_feature", 90)], [socket(10)]).state).toBe("ok");
    expect(verdict([backend("shop", 90)], [socket(10)])).toMatchObject({ state: "wrong", wrong: ["shop"] });
    expect(verdict([backend("shop", 90), backend("shop_dev_feature", 91)], [socket(10)]).state).toBe("unknown");
    expect(verdict([backend("shop", 90), backend("shop_test", 91)], [socket(10)]).state).toBe("unknown");
    expect(verdict([], [socket(10)]).state).toBe("none");
  });

  it.each(["branchkit", "pg_dump", "pg_isready", "pg_restore"])("%s is no app, whatever it has open", (application) => {
    const [onBase, elsewhere] = ["shop", "postgres"].map((database) => ({ ...backend(database, 99), application }));

    for (const other of [onBase, elsewhere]) {
      expect(verdict([backend("shop_dev_feature", 90), other], [socket(10)]).state).toBe("ok");
      expect(verdict([backend("shop", 90), other], [socket(10)])).toMatchObject({ state: "wrong", wrong: ["shop"] });
    }

    // Neither when it runs in this worktree, where somebody else has the base open.
    const here = { ...socket(99, WORKTREE, 2), command: application };

    expect(verdict([onBase], [here])).toEqual({ clients: [], state: "none", wrong: [] });
    expect(verdict([backend("shop", 90), { ...elsewhere, port: 91 }], [here]).state).toBe("none");
    // An app can have any other name.
    expect(verdict([backend("shop", 90), { ...elsewhere, application: `${application}2` }], [socket(10)]).state).toBe("unknown");
  });

  it("with ports hidden, the name `run` gave says which connections are this worktree's, unless some lack it", () => {
    const named = (database: string, port: number): Backend => ({ ...backend(database, port), application: runTag("shop_dev_feature") });

    expect(verdict([named("shop_dev_feature", 90), backend("shop", 91)], [socket(10)])).toMatchObject({
      clients: [{ databases: ["shop_dev_feature"] }],
      state: "ok",
    });

    expect(verdict([named("shop", 90), backend("shop_dev_feature", 91)], [socket(10)]).state).toBe("wrong");
    expect(verdict([named("shop_dev_feature", 90), backend("shop", 91)], [socket(10), socket(11, WORKTREE, 2)]).state).toBe("unknown");
  });

  it("that name fits in the 63 bytes Postgres keeps of it, and ends as the database does", () => {
    expect(runTag("shop_dev_feature")).toBe("branchkit:shop_dev_feature");
    const long = `shop_dev_${"a".repeat(40)}_${"b".repeat(13)}`;

    expect(runTag(long)).toBe(`branchkit:${long.slice(10)}`);
    expect(runTag(long)).toHaveLength(63);
  });

  it("says nothing of the worktree while one of its processes can't be told", () => {
    const [told, hidden] = [socket(10), socket(12, WORKTREE, 2)];
    const backends = [backend("shop_dev_feature", 10), backend("shop", null)];

    expect(verdict(backends, [told, hidden]).state).toBe("unknown");
    expect(verdict(backends, [told]).state).toBe("ok");
  });

  it("nothing from this worktree is no answer", () => {
    expect(verdict([backend("shop", 10)], [socket(10, "/code/shop"), socket(12, null)]).state).toBe("none");
  });

  it("a worktree inside the primary checkout is its own checkout", () => {
    const main = tmpdir();
    const inner = join(main, ".claude", "worktrees", "a");

    expect(checkoutOf(join(inner, "src"), [main, inner])).toBe(inner);
    expect(checkoutOf("/elsewhere", [main, inner])).toBeNull();
  });

  it("reads lsof's field output", () => {
    expect(parseLsof("p12\ncnode\nf20\nn127.0.0.1:1->127.0.0.1:2\nf21\nnx\np13\ncpsql\nfcwd\nn/code\n")).toEqual([
      { command: "node", name: "127.0.0.1:1->127.0.0.1:2", pid: 12 },
      { command: "node", name: "x", pid: 12 },
      { command: "psql", name: "/code", pid: 13 },
    ]);
  });
});

describe("parseLsof", () => {
  it("reads a non-ASCII path back that lsof escaped for want of a UTF-8 locale", () => {
    expect(parseLsof("p7\ncnode\nfcwd\nn/code/wt-\\xc3\\xa9\n")).toEqual([{ command: "node", name: "/code/wt-é", pid: 7 }]);
  });
});

const table = (...rows: string[]): string =>
  ["  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode", ...rows].join("\n");

const row = (local: string, remote: string, state: string, inode: number): string =>
  `   0: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 20 4 30 10 -1`;

describe("parseProcNetTcp", () => {
  it("keeps the client's end of established connections to the server", () => {
    const tcp = table(
      row("0100007F:CF32", "0100007F:1538", "01", 11),
      row("0100007F:1538", "0100007F:CF32", "01", 12), // the server's own end
      row("0100007F:1538", "00000000:0000", "0A", 13), // listening
      row("0100007F:CF33", "0100007F:1538", "06", 0) // closed
    );

    expect([...parseProcNetTcp(tcp, 5432, true)]).toEqual([["socket:[11]", 53_042]]);
  });

  it("tells a server on this machine from one elsewhere with the same port", () => {
    const tcp = table(
      row("0500000A:0001", "0900000A:1538", "01", 21), // 10.0.0.9
      row("00000000000000000000000001000000:0002", "00000000000000000000000001000000:1538", "01", 22), // ::1
      row("0000000000000000FFFF00000100007F:0003", "0000000000000000FFFF00000100007F:1538", "01", 23) // ::ffff:127.0.0.1
    );

    expect([...parseProcNetTcp(tcp, 5432, true).keys()]).toEqual(["socket:[22]", "socket:[23]"]);
    expect([...parseProcNetTcp(tcp, 5432, false).keys()]).toEqual(["socket:[21]", "socket:[22]", "socket:[23]"]);
  });
});

describe("listClientSockets", () => {
  it("sees a process whose name the kernel cuts inside a bracket, as Next.js 16's", async () => {
    const server = createServer().listen(0, "127.0.0.1");

    await once(server, "listening");
    const { port } = server.address() as AddressInfo;

    const app = spawn(
      process.execPath,
      ["-e", `process.title = "next-server (v16.5.3)"; require("node:net").connect(${port}, "127.0.0.1")`],
      { cwd: tmpdir() }
    );

    try {
      const [connection] = await once(server, "connection");

      expect(await listClientSockets(port, true)).toMatchObject([
        { cwd: realpathSync(tmpdir()), pid: app.pid, port: connection.remotePort },
      ]);
    } finally {
      app.kill();
      server.close();
    }
  });

  describe("on either system", () => {
    let dir: string;
    let restore: () => void;

    beforeEach(() => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "branchkit-connections-")));
    });

    afterEach(() => {
      restore?.();
      vi.unstubAllEnvs();
      rmSync(dir, { force: true, recursive: true });
    });

    it("asks lsof on a Mac: connections to this server only, each with the folder it runs in", async () => {
      restore = pretendPlatform("darwin");
      const calls = join(dir, "calls");

      // As lsof on macOS wrote it, with the server's own end, another server and this process among them.
      const connections = [
        "p501\ncpostgres\nf9\nn127.0.0.1:5432->127.0.0.1:53042",
        "p502\ncnode\nf20\nn127.0.0.1:53042->127.0.0.1:5432\nf21\nn[::1]:53043->[::1]:5432\nf22\nn10.0.0.5:53044->10.0.0.9:5432",
        "p503\ncpsql\nf3\nn127.0.0.1:53045->127.0.0.1:5432",
        `p${process.pid}\ncnode\nf4\nn127.0.0.1:53046->127.0.0.1:5432`,
      ].join("\n");

      writeFileSync(join(dir, "connections"), `${connections}\n`);
      // 503 ended in the meantime: lsof leaves it out, and exits 1 for that.
      const lsof = `echo "$*" >> "${calls}"\ncase "$*" in *cwd*) printf 'p502\\nfcwd\\nn/code/shop\\n'; exit 1;; *) cat "${dir}/connections";; esac`;

      vi.stubEnv("PATH", `${programsIn(join(dir, "bin"), { lsof })}:/usr/bin:/bin`);

      const shop = { command: "node", cwd: "/code/shop", pid: 502 };
      const psql = { command: "psql", cwd: null, pid: 503, port: 53_045 };

      expect(await listClientSockets(5432, true)).toEqual([{ ...shop, port: 53_042 }, { ...shop, port: 53_043 }, psql]);

      expect(await listClientSockets(5432, false)).toEqual([
        { ...shop, port: 53_042 },
        { ...shop, port: 53_043 },
        { ...shop, port: 53_044 },
        psql,
      ]);

      const [first, second] = readFileSync(calls, "utf8").split("\n");

      expect(first).toBe("-nP -w -b -iTCP:5432 -sTCP:ESTABLISHED -Fpcn");
      expect(second).toBe("-nP -w -a -p 502,503 -d cwd -Fpn");

      writeFileSync(join(dir, "connections"), "");
      expect(await listClientSockets(5432, true)).toEqual([]);
    });

    it("needs lsof on a Mac, and says so; Linux does without", async () => {
      vi.stubEnv("PATH", programsIn(join(dir, "bin"), {}));
      restore = pretendPlatform("darwin");

      await expect(listClientSockets(1, true)).rejects.toMatchObject({
        code: "NO_PROGRAM",
        message: expect.stringContaining("`check` needs `lsof` to see which process holds a connection"),
      });

      restore();
      restore = pretendPlatform("linux");
      expect(await listClientSockets(1, true)).toEqual([]);
    });

    it("reads /proc on Linux, also of a process that ends or that is another user's", () => {
      const file = (path: string, text: string): void => {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        writeFileSync(join(dir, path), text);
      };

      const link = (path: string, target: string): void => {
        mkdirSync(join(dir, path, ".."), { recursive: true });
        symlinkSync(target, join(dir, path));
      };

      // No tcp6: a kernel without IPv6.
      const rows = [11, 12, 13, 14, 15, 16].map((inode) => row(`0100007F:CF${inode + 21}`, "0100007F:1538", "01", inode));

      file("net/tcp", table(...rows));
      file("502/comm", "next-server (v1\n");
      link("502/cwd", "/code/shop");
      link("502/fd/0", "/dev/null");
      link("502/fd/20", "socket:[11]");
      link("502/fd/21", "socket:[12]");
      link("503/fd/3", "socket:[13]"); // it ended after its links were read

      for (const [pid, inode] of [
        [505, 15],
        [506, 16],
      ]) {
        file(`${pid}/comm`, "MainThread\n");
        link(`${pid}/fd/3`, `socket:[${inode}]`);
      }

      link("505/exe", "/usr/local/bin/node");
      link(`${process.pid}/fd/4`, "socket:[14]");
      mkdirSync(join(dir, "504")); // another user's: no `fd` to read
      link("self", String(process.pid));

      expect(linuxClientSockets(5432, true, dir)).toEqual([
        { command: "next-server", cwd: "/code/shop", pid: 502, port: 0xcf_32 },
        { command: "next-server", cwd: "/code/shop", pid: 502, port: 0xcf_33 },
        { command: "", cwd: null, pid: 503, port: 0xcf_34 },
        { command: "node", cwd: null, pid: 505, port: 0xcf_36 },
        { command: "MainThread", cwd: null, pid: 506, port: 0xcf_37 },
      ]);

      expect(linuxClientSockets(5433, true, dir)).toEqual([]);
    });
  });
});

it("listBackends: a unix socket has no port, however the server says so", async () => {
  const psql = { application: "psql", database: "shop" };

  const connector = {
    withClient: (_database: string, run: (client: unknown) => unknown) =>
      Promise.resolve(
        run({
          query: () =>
            Promise.resolve({
              rows: [
                { ...psql, port: 53_042 },
                { ...psql, port: -1 },
                { ...psql, port: null },
              ],
            }),
        })
      ),
  };

  expect((await listBackends(connector as Parameters<typeof listBackends>[0])).map(({ port }) => port)).toEqual([53_042, null, null]);
});
