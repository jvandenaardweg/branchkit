import { describe, expect, it } from "vitest";

import { connectionTargets, isLocalTargets } from "./context";

/** What buildContext accepts without --allow-remote: one server, and it is this machine. */
const accepted = (url: string, env: Record<string, string | undefined> = {}): boolean => {
  const targets = connectionTargets(url, env);
  return targets !== null && targets.sameServer && isLocalTargets(targets);
};

describe("the local-only guard", () => {
  it.each([
    "postgres://localhost/app",
    "postgres://user:pw@LOCALHOST:5432/app",
    "postgres://127.0.0.1:5433/app",
    "postgres://[::1]:5432/app",
    "postgres://%2Fvar%2Frun%2Fpostgresql/app",
    "postgres:///app",
  ])("accepts %s", (url) => {
    expect(accepted(url)).toBe(true);
  });

  it.each([
    "postgres://db.example.com/app",
    "postgres://db.example.com,localhost/app",
    "postgres://localhost,db.example.com/app",
    "postgres://localhost/app?hostaddr=10.0.0.9",
    "not a url",
  ])("refuses %s", (url) => {
    expect(accepted(url)).toBe(false);
  });

  // The driver dials the host/port PARAMETER, the pg tools the URL's own authority.
  it.each([
    ["SQL to the parameter's remote host", "postgres://localhost/app?host=db.example.com"],
    ["dump/restore to the URL's remote host", "postgres://db.example.com/app?host=localhost"],
    ["two local servers on different ports", "postgres://localhost:5432/app?port=6000"],
    ["a socket for SQL but TCP for the tools", "postgres:///app?host=/var/run/postgresql"],
  ])("refuses a string its two consumers read differently: %s", (_case, url) => {
    expect(connectionTargets(url, {})?.sameServer).toBe(false);
    expect(accepted(url)).toBe(false);
  });

  it("refuses when $PGHOST or $PGPORT would redirect only the driver", () => {
    expect(accepted("postgres:///app", { PGHOST: "db.example.com" })).toBe(false);
    expect(accepted("postgres://localhost/app", { PGPORT: "6000" })).toBe(false);
    expect(accepted("postgres://localhost:6000/app", { PGPORT: "6000" })).toBe(true);
  });

  it("still reports every reachable host when the caller allows remote ones", () => {
    expect(connectionTargets("postgres://db:5432/app", {})).toEqual({ hosts: ["db", "db"], sameServer: true });
  });
});
