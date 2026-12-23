import { spawn } from "node:child_process";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { type Backend, checkoutOf, type ClientSocket, judge, listClientSockets, parseLsof, parseProcNetTcp, runTag } from "./connections";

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

  it("with ports hidden, decides only when the whole list leaves one answer", () => {
    expect(verdict([backend("shop_dev_feature", 90)], [socket(10)]).state).toBe("ok");
    expect(verdict([backend("shop", 90)], [socket(10)])).toMatchObject({ state: "wrong", wrong: ["shop"] });
    expect(verdict([backend("shop", 90), backend("shop_dev_feature", 91)], [socket(10)]).state).toBe("unknown");
    expect(verdict([backend("shop", 90), backend("shop_test", 91)], [socket(10)]).state).toBe("unknown");
    expect(verdict([], [socket(10)]).state).toBe("none");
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

describe("parseProcNetTcp", () => {
  const table = (...rows: string[]): string =>
    ["  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode", ...rows].join("\n");
  const row = (local: string, remote: string, state: string, inode: number): string =>
    `   0: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 20 4 30 10 -1`;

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
});
